param(
    [Parameter(Mandatory)][int]$WindowProcessId,
    [Parameter(Mandatory)][string]$EvidenceDirectory,
    [string]$AlternateRoot,
    [switch]$GitScope,
    [switch]$GitRepositoryRoot,
    [switch]$GitMetadataRoot,
    [switch]$QuotedMatch,
    [switch]$Remote,
    [string]$SwitchToSpace,
    [string]$DelayControlDirectory,
    [string]$RelayObserverMachine,
    [switch]$ContentSearch,
    [switch]$ContentLargeOutput,
    [switch]$ContentFilters,
    [switch]$ContentKeys,
    [switch]$ContentFocus,
    [switch]$ContentScope,
    [switch]$ContentSpaceRestore,
    [switch]$ContentDeep,
    [switch]$ContentSsh,
    [switch]$ContentSshLargeOutput,
    [switch]$ContentSshClickPreview,
    [switch]$ContentSshDelay,
    [switch]$ContentSshSuperseded,
    [switch]$SshDiagnostics,
    [ValidateSet('inspect', 'enable', 'disable')][string]$SshDiagnosticsAction = 'inspect',
    [ValidateSet('cleanup', 'concurrency')][string]$SshBridgeRegression,
    [string]$SshBridgeMachine,
    [string]$AlternateContentPane,
    [string]$OtherContentSpaceTerminal,
    [switch]$Measure
)

$ErrorActionPreference = 'Stop'
$app = (Get-Command herdr-app).Source
$window = Get-Process -Id $WindowProcessId
if ($window.ProcessName -ne 'herdr-app' -or !$window.MainWindowHandle) {
    throw 'Select the Herdr window in the isolated verification profile.'
}
if (!$env:HERDR_APP_HOME -or (!$env:HC_SESSION -and !$ContentSshClickPreview)) {
    throw 'Set the isolated profile and core session before running the test.'
}

function Get-HerdrStatus {
    $result = & $app status | Out-String
    if ($LASTEXITCODE -ne 0) { throw "Herdr status failed: $result" }
    $result | ConvertFrom-Json
}

function Send-HerdrKeys([string[]]$Keys, [switch]$Timestamp) {
    @'
import ctypes as c
from ctypes import wintypes
import sys
import time

u = c.windll.user32
u.SetProcessDPIAware()
window = int(sys.argv[1])
measuring = sys.argv[2] == "True"
u.SetForegroundWindow(window)
time.sleep(0.2)
if u.GetForegroundWindow() != window:
    u.keybd_event(0x12, 0, 0, 0)
    u.SetForegroundWindow(window)
    u.keybd_event(0x12, 0, 2, 0)
    time.sleep(0.2)
if u.GetForegroundWindow() != window:
    raise SystemExit("The isolated Herdr window did not gain focus")
started = c.c_longlong()
c.windll.kernel32.QueryPerformanceCounter(c.byref(started))
for chord in sys.argv[3:]:
    if chord.startswith(("click=", "click-right=")):
        action, coordinates = chord.split("=")
        x, y = map(int, coordinates.split(","))
        if action == "click-right":
            rect = wintypes.RECT()
            u.GetClientRect(window, c.byref(rect))
            scale = u.GetDpiForWindow(window) / 96
            x, y = rect.right - round(x * scale), round(y * scale)
        point = wintypes.POINT(x, y)
        u.ClientToScreen(window, c.byref(point))
        u.SetCursorPos(point.x, point.y)
        u.mouse_event(2, 0, 0, 0, 0)
        u.mouse_event(4, 0, 0, 0, 0)
        continue
    keys = [int(key, 16) for key in chord.split("+")]
    for key in keys:
        u.keybd_event(key, 0, 0, 0)
    for key in reversed(keys):
        u.keybd_event(key, 0, 2, 0)
    time.sleep(0.015 if measuring else 0.06)
if measuring:
    print(started.value)
'@ | uv run --isolated --python 3.13 python - $window.MainWindowHandle.ToInt64() $Timestamp.IsPresent.ToString() @Keys
    if ($LASTEXITCODE -ne 0) { throw 'Native keyboard input failed.' }
}

function Save-HerdrShot([string]$Name) {
    $path = Join-Path (Resolve-Path -LiteralPath $EvidenceDirectory).Path "$Name.png"
    $capture = Start-Process -FilePath $app -ArgumentList 'shot', ('"{0}"' -f $path) -WindowStyle Hidden -Wait -PassThru
    if ($capture.ExitCode -ne 0 -or !(Test-Path -LiteralPath $path)) {
        throw "Herdr did not write $path."
    }
    return $path
}

function Assert-HerdrText([string]$Name, [int[]]$Crop, [string[]]$Labels, [string[]]$Excluded = @(), [switch]$Timestamp, [int]$Scale = 1, [switch]$ReturnText) {
    $ocr = Join-Path $PSScriptRoot 'assert_herdr_panel.py'
    $excludeArgs = foreach ($label in $Excluded) { '--exclude'; $label }
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    do {
        $path = Save-HerdrShot $Name
        $observed = [Diagnostics.Stopwatch]::GetTimestamp()
        $result = uv run --isolated --python 3.13 --with pillow --with winrt-Windows.Media.Ocr --with winrt-Windows.Graphics.Imaging --with winrt-Windows.Storage --with winrt-Windows.Storage.Streams python $ocr $path @Labels --crop @Crop --scale $Scale @excludeArgs 2>&1
        if ($LASTEXITCODE -eq 0) {
            Write-Host "PASS $Name at $path"
            if ($Timestamp) { return $observed }
            if ($ReturnText) { return ($result -join [Environment]::NewLine) }
            return
        }
    } while ($deadline.Elapsed.TotalSeconds -lt $(if ($Measure) {45} else {8}))
    throw "$Name failed at ${path}: $result"
}

$before = Get-HerdrStatus
if ($before.layout -ne 'swifttree' -or !$before.focused_pane -or
    $before.overlays.Count -or $before.errors.Count) {
    throw 'Start in SwiftTree with an active terminal and no overlays or errors.'
}
$listing = & $app ls | Out-String | ConvertFrom-Json
$activeSpace = $listing.spaces | Where-Object active
$activeTab = $activeSpace.tabs | Where-Object active

if ($SshDiagnostics) {
    Add-Type -AssemblyName System.Drawing
    $frame = [Drawing.Image]::FromFile((Save-HerdrShot 'ssh-diagnostics-geometry'))
    try {
        $width = $frame.Width
        $height = $frame.Height
    } finally { $frame.Dispose() }
    $header = @(($width - 570), 53, 570, 84)
    $dialog = @([int]($width * 0.22), [int]($height * 0.24), [int]($width * 0.56), [int]($height * 0.56))
    Assert-HerdrText 'ssh-diagnostics-entry' $header @('SwiftTree') -Excluded @('SSH Diagnostics') -Scale 2
    $diagnosticsButton = 'click-right=28,72'
    Send-HerdrKeys @($diagnosticsButton)
    Assert-HerdrText 'ssh-diagnostics-dialog' $dialog @('SSH Diagnostics', 'swifttree-ssh-diagnostics.jsonl') -Scale 2
    if ($SshDiagnosticsAction -eq 'enable') {
        Assert-HerdrText 'ssh-diagnostics-off' $dialog @('Recording off')
        Send-HerdrKeys @('click=2044,903')
        Assert-HerdrText 'ssh-diagnostics-enabled' $dialog @('Recording on')
    }
    if ($SshDiagnosticsAction -eq 'disable') {
        Assert-HerdrText 'ssh-diagnostics-restored' $dialog @('Recording on')
        $previousClipboard = Get-Clipboard -Raw
        try {
            Send-HerdrKeys @('click=2044,1060')
            Assert-HerdrText 'ssh-diagnostics-copied' $dialog @('Log copied')
            $copied = Get-Clipboard -Raw
            $records = @($copied.Trim() -split '\r?\n' | ConvertFrom-Json)
            if (!($records | Where-Object { $_.stage -eq 'core_connect' -and $_.outcome -eq 'ready' })) {
                throw 'Clipboard is missing the recorded Core connection.'
            }
        } finally {
            if ($null -ne $previousClipboard) { Set-Clipboard -Value $previousClipboard }
        }
        Send-HerdrKeys @('1b')
        Send-HerdrKeys @($diagnosticsButton)
        Send-HerdrKeys @('click=2044,903')
        Assert-HerdrText 'ssh-diagnostics-disabled' $dialog @('Recording off')
    }
    Send-HerdrKeys @('1b')
    return
}

if ($SshBridgeRegression) {
    if (!$SshBridgeMachine -or $activeSpace.machine -ne $SshBridgeMachine) {
        throw 'Start in the regression fixture SSH space and supply its machine.'
    }
    function Invoke-BridgeFixture([string]$Program) {
        hc exec --json --on $SshBridgeMachine -- sh -c $Program | ConvertFrom-Json
    }
    function Wait-BridgeFixture([string]$Condition) {
        $clock = [Diagnostics.Stopwatch]::StartNew()
        do {
            if ((Invoke-BridgeFixture $Condition).code -eq 0) { return }
            Start-Sleep -Milliseconds 100
        } while ($clock.Elapsed.TotalSeconds -lt 7)
        throw "Fixture condition did not occur: $Condition"
    }
    function Enter-BridgeQuery([string]$Query) {
        $keys = $Query.ToUpperInvariant().ToCharArray() | ForEach-Object { '{0:X}' -f [int]$_ }
        Send-HerdrKeys (@('11+41') + $keys)
    }
    $panel = @(1810, 65, 560, 440)
    if ($SshBridgeRegression -eq 'cleanup') {
        try {
            Send-HerdrKeys @('11+50')
            Wait-BridgeFixture 'test -s ~/bridge-gates/split-ready'
            $searchOverlay = (Get-HerdrStatus).overlays
            if (!$searchOverlay.Count) { throw 'The gated Ctrl+P overlay is not open.' }
            Send-HerdrKeys @('1b')
            $remaining = (Get-HerdrStatus).overlays
            if ($searchOverlay | Where-Object { $_ -in $remaining }) { throw 'Esc did not close Ctrl+P.' }
            Wait-BridgeFixture 'touch ~/bridge-gates/release-split'
            Wait-BridgeFixture 'd=$(cat ~/bridge-gates/split-ready); test ! -e "$d"'
            Save-HerdrShot 'git-scope-cleaned' | Out-Host
        } finally {
            Invoke-BridgeFixture 'touch ~/bridge-gates/release-split' | Out-Null
        }
        return
    }

    Send-HerdrKeys @('click=1967,106')
    $tree = Assert-HerdrText 'pressure-tree-ready' $panel @('Alpha', 'Beta') -Scale 2 -ReturnText
    if ($tree -notmatch 'BridgeWatchProof\.txt') { Send-HerdrKeys @('click=1880,210') }
    Assert-HerdrText 'pressure-folder-open' $panel @('BridgeWatchProof.txt') -Scale 2
    try {
        Send-HerdrKeys @('11+10+46')
        foreach ($index in 1..3) {
            $query = "holdneedle$index"
            Enter-BridgeQuery $query
            Wait-BridgeFixture ('test -f ~/bridge-gates/' + $query)
        }
        $failures = @()
        Send-HerdrKeys @('click=1967,106')
        Wait-BridgeFixture 'touch ~/bridge-proof/Alpha/PressureWatchProof.txt'
        try { Assert-HerdrText 'pressure-watch' $panel @('PressureWatchProof.txt') -Scale 2 }
        catch { $failures += $_.Exception.Message }
        Wait-BridgeFixture 'kill -0 "$(cat ~/bridge-gates/holdneedle3)"'
        Send-HerdrKeys @('11+10+46')
        Enter-BridgeQuery 'latestbridgeproof'
        try { Assert-HerdrText 'pressure-latest' $panel @('LatestProof.txt', 'LatestBridgeProof') -Scale 2 }
        catch { $failures += $_.Exception.Message }
        Wait-BridgeFixture 'test ! -e ~/bridge-gates/release-rg'
        if ($failures.Count) { throw ($failures -join [Environment]::NewLine) }
        Wait-BridgeFixture 'for i in 1 2 3; do p=$(cat ~/bridge-gates/holdneedle$i); if kill -0 "$p" 2>/dev/null; then exit 1; fi; done'
    } finally {
        Invoke-BridgeFixture 'touch ~/bridge-gates/release-rg' | Out-Null
    }
    return
}
$terminalAddress = ($activeTab.terminals | Where-Object pane -eq $before.focused_pane).terminal
if (!$terminalAddress) { throw 'No terminal is associated with the focused pane.' }
& $app do layout.hide --id panel | Out-String | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not hide the Files panel.' }
$bracketQuery = @('11+10+46', '11+41', '43','4f','4e','54','45','4e','54','db','50','52','4f','4f','46','dd')
if ($ContentLargeOutput) {
    Send-HerdrKeys @('11+10+46', '11+41', '42','55','4c','4b','50','52','4f','4f','46','0d')
    Assert-HerdrText 'content-large-output' @(1130, 52, 460, 580) @('partial results', 'Bulk-') @('search failed') -Scale 2
    Send-HerdrKeys @('11+41', '4d','41','4e','59','50','52','4f','4f','46','0d')
    Assert-HerdrText 'content-many-records' @(1130, 52, 460, 580) @('partial results', 'Many-') @('search failed') -Scale 2
    Send-HerdrKeys @('11+41','53','4f','4c','4f','50','52','4f','4f','46','0d')
    Assert-HerdrText 'content-single-large-file' @(1130, 52, 460, 580) @('partial results', 'Solo.txt', '1') @('search failed') -Scale 2
    return
}
if ($ContentSearch) {
    Send-HerdrKeys $bracketQuery
    Assert-HerdrText 'content-search-results' @(1130, 52, 460, 580) @('SwiftTree', 'Alpha', 'same.txt', 'Bravo', 'same.txt')
    Send-HerdrKeys @('28', '0d')
    Assert-HerdrText 'content-search-preview' @(1130, 550, 295, 220) @('same.txt', 'alpha first line', '2', 'ALPHA')
    Send-HerdrKeys @('click=1300,421')
    Assert-HerdrText 'content-search-click-preview' @(1130, 550, 295, 220) @('same.txt', 'bravo start', 'BRAVO')
    Send-HerdrKeys @('11+50', '53','41','4d','45')
    Assert-HerdrText 'content-search-list-filename-overlay' @(410, 55, 780, 200) @('same.txt')
    Send-HerdrKeys @('1b')
    Start-Sleep -Milliseconds 200
    Send-HerdrKeys @('28', '0d')
    Assert-HerdrText 'content-search-next-match' @(1130, 550, 295, 420) @('same.txt', 'context line 35', 'bravo end')
    return
}
if ($ContentFilters) {
    $crop = @(1130, 52, 460, 580)
    $excluded = @('MatchHiddenIgnored.txt', 'GitIgnored.txt', 'Ignored.txt', 'RgIgnored.txt',
        'MatchGit.txt', 'Binary.txt')
    Send-HerdrKeys @('11+10+46', '11+41', '46', '49', '4c', '54', '45', '52', '50', '52', '4f', '4f', '46', '0d')
    Assert-HerdrText 'content-search-default-filters' $crop @('Visible.txt', 'MatchHidden.txt', 'Outside.txt') $excluded
    Send-HerdrKeys @('click=1370,280')
    Assert-HerdrText 'content-search-hidden-filters' $crop @('Visible.txt', 'Outside.txt') ($excluded + 'MatchHidden.txt')
    return
}
if ($ContentKeys) {
    Send-HerdrKeys @('11+10+47', '11+41', '54', '45', '52', '4d', '50', '52', '4f', '4f', '46')
    Assert-HerdrText 'content-search-terminal-key' @(1000, 100, 590, 100) @('termproof')
    Send-HerdrKeys @('1b', '11+50', '56', '49', '53', '49', '42', '4c', '45')
    Assert-HerdrText 'content-search-filename-key' @(410, 55, 780, 200) @('Visible.txt')
    Send-HerdrKeys @('1b')
    return
}
if ($ContentFocus) {
    Send-HerdrKeys $bracketQuery
    $filesCrop = @(1130, 52, 460, 390)
    Assert-HerdrText 'content-focus-start' $filesCrop @('Alpha', 'same.txt', 'Bravo', 'same.txt')
    Send-HerdrKeys @('11+50', '53','41','4d','45')
    Assert-HerdrText 'content-filename-overlay' @(410, 55, 780, 200) @('same.txt')
    Send-HerdrKeys @('1b')
    Start-Sleep -Milliseconds 200
    Send-HerdrKeys @('11+41', '41','4e','43','48','4f','52','50','52','4f','4f','46')
    Assert-HerdrText 'content-filename-cancel-focus' $filesCrop @('Anchor.txt', '120') @('same.txt')
    return
}
if ($ContentSpaceRestore) {
    if (!$OtherContentSpaceTerminal) { throw 'Specify the isolated terminal in another space.' }
    $panel = @(1130, 52, 460, 480)
    Send-HerdrKeys @('11+10+46','11+41','41','4e','43','48','4f','52','50','52','4f','4f','46')
    Assert-HerdrText 'content-space-initial' $panel @('Anchor.txt') @('Visible.txt')
    & $app do pane.focus --terminal $OtherContentSpaceTerminal | Out-Null
    if ($LASTEXITCODE) { throw 'Could not focus the other space.' }
    Send-HerdrKeys @('11+10+46','11+41','46','49','4c','54','45','52','50','52','4f','4f','46')
    Assert-HerdrText 'content-space-second' $panel @('Visible.txt') @('Anchor.txt')
    & $app do pane.focus --terminal $terminalAddress | Out-Null
    if ($LASTEXITCODE) { throw 'Could not return to the initial space.' }
    Send-HerdrKeys @('11+10+46')
    Assert-HerdrText 'content-space-restored' $panel @('Anchor.txt') @('Visible.txt')
    return
}
if ($ContentDeep) {
    $preview = @(1130, 556, 460, 420)
    Send-HerdrKeys @('11+10+46','11+41','44','45','45','50','4d','41','54','43','48')
    Assert-HerdrText 'content-deep-results' @(1130, 52, 460, 460) @('ADeep.txt', 'BDeep.md')
    Send-HerdrKeys @('28','0d')
    Assert-HerdrText 'content-deep-preview' $preview @('deep before', 'deep after')
    Assert-HerdrText 'content-deep-highlight' @(1468, 804, 112, 31) @('deepmatch') -Scale 3
    Send-HerdrKeys @('click=1320,421')
    Assert-HerdrText 'content-deep-markdown-source' $preview @('Markdown source', 'deepmatch', 'MDPROOF', 'markdown after') @('TXTPROOF')
    Send-HerdrKeys @('26','0d','28','0d','26','0d')
    Start-Sleep -Milliseconds 600
    Assert-HerdrText 'content-deep-latest' $preview @('deep before', 'deep after') @('MDPROOF')
    try {
        & $app do layout.resize --id panel --px 228 | Out-Null
        if ($LASTEXITCODE) { throw 'Could not narrow Files.' }
        Send-HerdrKeys @('11+10+46','11+41','44','45','45','50','4d','41','54','43','48')
        Assert-HerdrText 'content-deep-narrow-results' @(1240, 52, 350, 480) @('ADeep.txt', 'deepmatch')
        Send-HerdrKeys @('28','0d')
        Assert-HerdrText 'content-deep-narrow-preview' @(1240, 556, 350, 420) @('deep before', 'deep after')
        Assert-HerdrText 'content-deep-narrow-highlight' @(1468, 804, 112, 31) @('deepmatch') -Scale 3
    } finally {
        & $app do layout.resize --id panel --px 368 | Out-Null
    }
    return
}
if ($ContentSshClickPreview) {
    if ($terminalAddress -notmatch '/') { throw 'Focus the SSH click-preview fixture terminal.' }
    Send-HerdrKeys @('11+10+46','11+41','52','45','4d','4f','54','45','43','4c','49','43','4b','50','52','4f','4f','46','0d')
    Assert-HerdrText 'content-ssh-click-result' @(1495,60,465,510) @('ClickProof.txt') -Scale 2
    Send-HerdrKeys @('click=1580,329')
    Assert-HerdrText 'content-ssh-click-preview' @(1495,615,465,450) @('ClickProof.txt', 'before clicked match', 'remoteclickproof', 'after clicked match') @('Preview unavailable') -Scale 2
    return
}
if ($ContentSshLargeOutput) {
    if ($terminalAddress -notmatch '/') { throw 'Focus the SSH large-output fixture terminal.' }
    $panel = @(1130, 52, 460, 580)
    $machine = $terminalAddress.Split('/')[0]
    Send-HerdrKeys @('11+10+46','11+41','53','53','48','42','55','4c','4b','50','52','4f','4f','46','0d')
    Assert-HerdrText 'content-ssh-large-output' $panel @($machine, 'partial results', 'Bulk-') @('search failed') -Scale 2
    Send-HerdrKeys @('11+41','53','4f','4c','4f','50','52','4f','4f','46','0d')
    Assert-HerdrText 'content-ssh-single-large-file' $panel @($machine, 'partial results', 'Solo.txt', '1') @('search failed') -Scale 2
    Send-HerdrKeys @('11+41','5a','5a','5a','0d')
    Assert-HerdrText 'content-ssh-large-output-empty' $panel @('No matches found') @('search failed', 'partial results') -Scale 2
    return
}
if ($ContentSsh) {
    if (!$OtherContentSpaceTerminal -or !$AlternateRoot -or $terminalAddress -notmatch '/') {
        throw 'Specify the local fixture terminal and the alternate remote folder from the SSH fixture.'
    }
    $panel = @(1130, 52, 460, 480)
    $preview = @(1130, 556, 460, 420)
    $machine = $terminalAddress.Split('/')[0]
    Send-HerdrKeys @('11+10+46','11+41','44','45','45','50','4d','41','54','43','48')
    $mainRoot = $AlternateRoot -replace '/alt$', '/main'
    Assert-HerdrText 'content-ssh-results' $panel @($machine, $mainRoot, 'ADeep.txt', '2403', 'REMOTETXT', 'BDeep.md', 'REMOTEMD')
    Send-HerdrKeys @('28','0d')
    Assert-HerdrText 'content-ssh-deep' $preview @('remote deep before', 'REMOTETXT', 'remote deep after') @('TXTPROOF')
    Send-HerdrKeys @('click=1320,398')
    Assert-HerdrText 'content-ssh-markdown' $preview @('Markdown', 'REMOTEMD', 'remote after')

    Send-HerdrKeys @('11+10+46','11+41','46','49','4c','54','45','52','50','52','4f','4f','46')
    $excluded = @('HiddenIgnored.txt','GitIgnored.txt','Ignored.txt','RgIgnored.txt','Secret.txt','Binary.txt')
    Assert-HerdrText 'content-ssh-filters' $panel @('Visible.txt','.Hidden.txt','Outside.txt') $excluded
    Send-HerdrKeys @('click=1360,257')
    Assert-HerdrText 'content-ssh-hidden' $panel @('Visible.txt','Outside.txt') ($excluded + '.Hidden.txt')

    Send-HerdrKeys @('11+10+46','11+41','53','43','4f','50','45','50','52','4f','4f','46')
    Assert-HerdrText 'content-ssh-original' $panel @('Same.txt')
    Send-HerdrKeys @('28','0d')
    Assert-HerdrText 'content-ssh-original-preview' $preview @('remote same file')
    & $app do pane.focus --terminal $OtherContentSpaceTerminal | Out-Null
    if ($LASTEXITCODE) { throw 'Could not focus local fixture.' }
    Send-HerdrKeys @('11+10+46','11+41','44','45','45','50','4d','41','54','43','48')
    Assert-HerdrText 'content-ssh-local-peer' $panel @('ADeep.txt','BDeep.md') @('REMOTETXT','REMOTEMD')
    Send-HerdrKeys @('click=1320,421')
    Assert-HerdrText 'content-ssh-local-peer-source' $preview @('Markdown source','markdown after') @('REMOTEMD')
    & $app do pane.focus --terminal $terminalAddress | Out-Null
    if ($LASTEXITCODE) { throw 'Could not restore SSH fixture.' }
    Send-HerdrKeys @('11+10+46')
    Assert-HerdrText 'content-ssh-restored' $panel @($machine,'Same.txt') @('ADeep.txt')
    if ($AlternateRoot -notmatch '^/tmp/.herdr-swifttree-content-35-[A-Za-z0-9]+/alt$') { throw 'Use the dedicated remote fixture path.' }
    & hc send $terminalAddress "cd -- '$AlternateRoot'" | Out-Null
    if ($LASTEXITCODE) { throw 'Could not change SSH fixture folder.' }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        $cwd = (& hc get $terminalAddress --json | Out-String | ConvertFrom-Json).foreground.cwd
        if ($cwd -eq $AlternateRoot) { break }
        Start-Sleep -Milliseconds 150
    } while ($clock.Elapsed.TotalSeconds -lt 8)
    if ($cwd -ne $AlternateRoot) { throw "SSH fixture terminal stayed at $cwd." }
    & $app do pane.focus --terminal $terminalAddress | Out-Null
    Send-HerdrKeys @('11+10+46')
    Assert-HerdrText 'content-ssh-pinned-after-cd' $panel @('Same.txt') @('Alternate.txt')
    Send-HerdrKeys @('click=1300,330')
    Assert-HerdrText 'content-ssh-preview-after-cd' $preview @('remote same file')
    Send-HerdrKeys @('click=1350,218')
    Assert-HerdrText 'content-ssh-repinned' $panel @('Alternate.txt', 'alternate') @('Same.txt')
    Send-HerdrKeys @('click=1300,330')
    Assert-HerdrText 'content-ssh-repinned-preview' $preview @('Alternate.txt','alternate') @('remote same file')
    return
}
if ($ContentSshDelay) {
    if (!$DelayControlDirectory -or !$OtherContentSpaceTerminal -or $terminalAddress -notmatch '/') {
        throw 'Specify the dedicated SSH relay control directory and the local fixture terminal.'
    }
    $control = (Resolve-Path -LiteralPath $DelayControlDirectory).Path
    $hold = Join-Path $control 'hold'
    $held = Join-Path $control 'held'
    $forwarded = Join-Path $control 'forwarded'
    $panel = @(1130, 52, 460, 480)
    $delayQuery = @('11+10+46','11+41','44','45','4c','41','59','50','52','4f','4f','46','0d')
    Send-HerdrKeys @('11+10+46','11+41','53','43','4f','50','45','50','52','4f','4f','46')
    Assert-HerdrText 'content-ssh-relay-ready' $panel @('Same.txt')
    try {
        Remove-Item -LiteralPath $held,$forwarded -ErrorAction SilentlyContinue
        New-Item -ItemType File -Path $hold -Force | Out-Null
        Send-HerdrKeys $delayQuery
        $clock = [Diagnostics.Stopwatch]::StartNew()
        while (!(Test-Path -LiteralPath $held) -and $clock.Elapsed.TotalSeconds -lt 5) { Start-Sleep -Milliseconds 100 }
        if (!(Test-Path -LiteralPath $held)) { throw 'SSH relay did not report a held response.' }
        Assert-HerdrText 'content-ssh-relay-pending' $panel @('delayproof','Searching file contents') @('OldDelay.txt')
        & $app do pane.focus --terminal $OtherContentSpaceTerminal | Out-Null
        if ($LASTEXITCODE) { throw 'Could not focus local fixture.' }
        Send-HerdrKeys $delayQuery
        Assert-HerdrText 'content-ssh-relay-local-new' $panel @('NewLocal.txt') @('OldDelay.txt')
    } finally {
        Remove-Item -LiteralPath $hold -ErrorAction SilentlyContinue
    }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while (!(Test-Path -LiteralPath $forwarded) -and $clock.Elapsed.TotalSeconds -lt 5) { Start-Sleep -Milliseconds 100 }
    if (!(Test-Path -LiteralPath $forwarded)) { throw 'SSH relay did not forward the held response.' }
    Assert-HerdrText 'content-ssh-relay-local-after-release' $panel @('NewLocal.txt') @('OldDelay.txt')
    & $app do pane.focus --terminal $terminalAddress | Out-Null
    if ($LASTEXITCODE) { throw 'Could not return to relay fixture.' }
    Send-HerdrKeys @('11+10+46')
    Assert-HerdrText 'content-ssh-relay-original-after-release' $panel @('OldDelay.txt') @('NewLocal.txt')
    return
}
if ($ContentSshSuperseded) {
    if ($terminalAddress -notmatch '/' -or $AlternateRoot -notmatch '^/tmp/.herdr-swifttree-content-35-[A-Za-z0-9]+$') {
        throw 'Specify the isolated SSH fixture and the remote delay control root.'
    }
    $machine = $terminalAddress.Split('/')[0]
    $waiting = "$AlternateRoot/waiting"
    $release = "$AlternateRoot/release"
    $finished = "$AlternateRoot/finished"
    $panel = @(1130, 52, 460, 480)
    & hc exec --on $machine rm -f -- $waiting $release $finished | Out-Null
    if ($LASTEXITCODE) { throw 'Could not reset the remote delay fixture.' }
    try {
        Send-HerdrKeys @('11+10+46','11+41','44','45','4c','41','59','50','52','4f','4f','46','0d')
        $clock = [Diagnostics.Stopwatch]::StartNew()
        do {
            & hc exec --on $machine test -f $waiting | Out-Null
            if (!$LASTEXITCODE) { break }
            Start-Sleep -Milliseconds 100
        } while ($clock.Elapsed.TotalSeconds -lt 5)
        if ($LASTEXITCODE) { throw 'Older remote search did not reach the fixture delay.' }
        Assert-HerdrText 'content-ssh-superseded-pending' $panel @('delayproof','Searching file contents') @('OldDelay.txt')
        Send-HerdrKeys @('11+41','53','43','4f','50','45','50','52','4f','4f','46','0d')
        Assert-HerdrText 'content-ssh-superseded-new' $panel @('Same.txt') @('OldDelay.txt')
    } finally {
        & hc exec --on $machine touch -- $release | Out-Null
    }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        & hc exec --on $machine test -f $finished | Out-Null
        if (!$LASTEXITCODE) { break }
        Start-Sleep -Milliseconds 100
    } while ($clock.Elapsed.TotalSeconds -lt 5)
    if ($LASTEXITCODE) { throw 'Older remote search did not finish after release.' }
    Start-Sleep -Milliseconds 350
    Assert-HerdrText 'content-ssh-superseded-after-release' $panel @('Same.txt') @('OldDelay.txt')
    return
}
if ($ContentScope) {
    if (!$AlternateContentPane -or !$OtherContentSpaceTerminal -or !$AlternateRoot) {
        throw 'Specify both isolated fixture terminals and the cd target.'
    }
    $panel = @(1130, 52, 460, 920)
    $original = @('scopeproof', 'fixture', 'Scope34.txt', 'originalfile')
    Send-HerdrKeys @('11+10+46', '11+41', '53','43','4f','50','45','50','52','4f','4f','46')
    Assert-HerdrText 'content-scope-initial' $panel @('scopeproof', 'fixture', 'Scope01.txt')
    Send-HerdrKeys @('26')
    Assert-HerdrText 'content-scope-scrolled' $panel $original @('Scope01.txt')
    Send-HerdrKeys @('click=1259,86')
    Assert-HerdrText 'content-scope-tree-visible' $panel @('Alpha', 'Bravo') @('scopeproof')
    Send-HerdrKeys @('click=1330,86')
    Assert-HerdrText 'content-scope-after-tree' $panel $original @('Scope01.txt')
    & $app do layout.hide --id panel | Out-Null
    if ($LASTEXITCODE) { throw 'Could not hide Files.' }
    Assert-HerdrText 'content-scope-files-hidden' @(1130, 0, 460, 450) @('Files') @('scopeproof')
    Send-HerdrKeys @('11+10+46')
    Assert-HerdrText 'content-scope-after-reopen' $panel $original @('Scope01.txt')
    & $app do pane.focus --terminal $OtherContentSpaceTerminal | Out-Null
    if ($LASTEXITCODE) { throw 'Could not focus the other space.' }
    Send-HerdrKeys @('11+10+46', '11+41', '46','49','4c','54','45','52','50','52','4f','4f','46')
    Assert-HerdrText 'content-scope-other-space' $panel @('Visible.txt') @('originalfile')
    & $app do pane.focus --terminal $AlternateContentPane | Out-Null
    if ($LASTEXITCODE) { throw 'Could not focus the alternate pane.' }
    Send-HerdrKeys @('11+10+46')
    Assert-HerdrText 'content-scope-restored' $panel $original @('Scope01.txt', 'Visible.txt')
    Send-HerdrKeys @('click=1313,951')
    Assert-HerdrText 'content-scope-preview-original' @(1130, 556, 460, 214) @('originalfile')
    $escaped = (Resolve-Path -LiteralPath $AlternateRoot).Path.Replace("'", "''")
    & hc send $AlternateContentPane "Set-Location -LiteralPath '$escaped'" | Out-Null
    if ($LASTEXITCODE) { throw 'Could not change fixture terminal folder.' }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        $cwd = (& hc get $AlternateContentPane --json | Out-String | ConvertFrom-Json).foreground.cwd
        if ($cwd -eq $AlternateRoot) { break }
        Start-Sleep -Milliseconds 150
    } while ($clock.Elapsed.TotalSeconds -lt 6)
    if ($cwd -ne $AlternateRoot) { throw "Fixture terminal stayed at $cwd." }
    & $app do pane.focus --terminal $AlternateContentPane | Out-Null
    if ($LASTEXITCODE) { throw 'Could not return to the alternate pane.' }
    Send-HerdrKeys @('11+10+46')
    Assert-HerdrText 'content-scope-after-cd' $panel @('scopeproof', 'fixture') @('ScopeCdMatch.txt')
    Send-HerdrKeys @('click=1313,951')
    Assert-HerdrText 'content-scope-preview-after-cd' @(1130, 556, 460, 214) @('originalfile')
    Send-HerdrKeys @('click=1360,243')
    Assert-HerdrText 'content-scope-repinned' $panel @('scopeproof', 'ScopeCd', 'ScopeCdMatch.txt', 'cdfile') @('originalfile')
    return
}
if ($Measure) {
    function Convert-Keys([string]$Text) {
        $Text.ToUpperInvariant().ToCharArray() | ForEach-Object { '{0:x2}' -f [int]$_ }
    }
    $crop = @(410, 80, 780, 150)
    $sample = foreach ($index in 1..3) {
        $first = Send-HerdrKeys (@('11+50') + (Convert-Keys 'measureneedlea')) -Timestamp
        $firstFrame = Assert-HerdrText "measure-first-$index" $crop @('measureneedlea', 'MeasureNeedleA.txt') -Timestamp
        Send-HerdrKeys (@('11+41') + (Convert-Keys 'zznoentry'))
        Assert-HerdrText "measure-ready-$index" $crop @('zznoentry', 'No matching files')
        $warm = Send-HerdrKeys (@('11+41') + (Convert-Keys 'refreshproof')) -Timestamp
        $warmFrame = Assert-HerdrText "measure-warm-$index" $crop @('refreshproof', 'RefreshProof.txt') @('MeasureNeedleA.txt') -Timestamp
        Send-HerdrKeys @('1b')
        $frequency = [Diagnostics.Stopwatch]::Frequency
        [pscustomobject]@{
            Sample = $index
            FirstFrameMs = [Math]::Round(1000 * ($firstFrame - [long]$first) / $frequency)
            WarmFrameMs = [Math]::Round(1000 * ($warmFrame - [long]$warm) / $frequency)
        }
    }
    $sample | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $EvidenceDirectory 'measure-samples.json') -Encoding utf8
    $sample
    return
}
function Open-HerdrSearch {
    Send-HerdrKeys @('11+50')
    $capturePath = Save-HerdrShot 'ctrl-p'
    $after = Get-HerdrStatus
    if ($after.errors.Count -or $after.space -ne $before.space) {
        throw 'The verification space changed or Herdr reported an error.'
    }
    if ($after.overlays -notcontains 'swifttree') {
        throw "Ctrl+P did not open the file search overlay. Capture: $capturePath"
    }
}

if ($SwitchToSpace) {
    if (!$DelayControlDirectory -or !$RelayObserverMachine) {
        throw 'Provide the relay control directory and a direct SSH observer for the same guest.'
    }
    function Get-RemoteScopeChunks {
        $probe = 'find /tmp -maxdepth 1 -type d -uid "$(id -u)" -name ".herdr-swifttree-list-*" -exec find {} -maxdepth 1 -type f -name chunk-00000000 -print \;'
        $reply = hc exec --json --on $RelayObserverMachine -- sh -c $probe | ConvertFrom-Json
        if ($reply.code -ne 0) { throw 'Could not inspect the isolated remote scope.' }
        $paths = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($reply.stdout))
        $paths -split '\n' | Where-Object { $_ -match '^/tmp/\.herdr-swifttree-list-\d{13}-[a-z0-9]+/chunk-00000000$' }
    }
    function Wait-RemoteLookupMarker([string]$Marker) {
        $deadline = [Diagnostics.Stopwatch]::StartNew()
        do {
            if (Test-Path -LiteralPath (Join-Path $DelayControlDirectory $Marker)) { return }
            Start-Sleep -Milliseconds 80
        } while ($deadline.Elapsed.TotalSeconds -lt 18)
        throw "Delayed remote search did not reach $Marker."
    }
    $hold = Join-Path $DelayControlDirectory 'hold'
    $oldChunks = @(Get-RemoteScopeChunks)
    foreach ($marker in 'held', 'forwarded') {
        $file = Join-Path $DelayControlDirectory $marker
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    try {
        New-Item -ItemType File -Path $hold -Force | Out-Null
        Open-HerdrSearch
        $scopeKeys = @('53', '43', '4f', '50', '45')
        Send-HerdrKeys $scopeKeys
        Wait-RemoteLookupMarker 'held'
        Assert-HerdrText 'search-delayed-pending' @(410, 80, 780, 150) @('scope', 'Searching filenames')
        $switched = & $app do space.select --id $SwitchToSpace | Out-String | ConvertFrom-Json
        if (!$switched.ok) { throw 'Could not switch from remote to local search fixture.' }
        $current = Get-HerdrStatus
        if ($current.space -ne $SwitchToSpace -or $current.overlays -notcontains 'swifttree') {
            throw 'Local space must be active with the same search still open.'
        }
        Assert-HerdrText 'search-changed-machine' @(410, 80, 780, 150) @('ScopeBuild.txt') @('ScopeRemote.txt')
        $newChunk = Get-RemoteScopeChunks | Where-Object { $_ -notin $oldChunks } | Select-Object -First 1
        if (!$newChunk) { throw 'No completed remote Git listing was held by the relay.' }
        Remove-Item -LiteralPath $hold
        Wait-RemoteLookupMarker 'forwarded'
        $deadline = [Diagnostics.Stopwatch]::StartNew()
        while ((Get-RemoteScopeChunks) -contains $newChunk) {
            if ($deadline.Elapsed.TotalSeconds -gt 8) { throw 'The remote lookup did not settle after release.' }
            Start-Sleep -Milliseconds 100
        }
        Assert-HerdrText 'search-late-remote-discarded' @(410, 80, 780, 150) @('ScopeBuild.txt') @('ScopeRemote.txt')
        Send-HerdrKeys @('0d')
        Assert-HerdrText 'search-local-after-remote' @(1130, 550, 450, 230) @('LOCAL SCOPE PROOF')
    } finally {
        if (Test-Path -LiteralPath $hold) { Remove-Item -LiteralPath $hold }
    }
    return
}

Open-HerdrSearch

if ($QuotedMatch) {
    $crop = @(410, 80, 780, 190)
    Send-HerdrKeys @('52', '53')
    Assert-HerdrText 'search-fuzzy-rs' $crop @('MainRS.txt', 'RogueSkip.txt')
    Send-HerdrKeys @('11+41', '10+de', '52', '53', '10+de')
    Assert-HerdrText 'search-quoted-rs' $crop @('MainRS.txt') @('RogueSkip.txt')
    Send-HerdrKeys @('0d')
    Assert-HerdrText 'search-quoted-preview' @(1130, 550, 450, 230) @('EXACT QUOTE PROOF')
    return
}

if ($GitMetadataRoot) {
    Send-HerdrKeys @('53', '43', '4f', '50', '45', '47', '49', '54')
    Assert-HerdrText 'search-metadata-root' @(410, 80, 780, 150) @('scopegit', 'No matching files')
    Send-HerdrKeys @('1b')
    return
}

if ($GitScope) {
    Send-HerdrKeys @('50', '4f', '4c', '49', '43', '59')
    $excluded = @('PolicyIgnored.txt', 'PolicyNested.txt')
    $visible = @('PolicyKeep.txt')
    $name = 'search-git-policy'
    if ($GitRepositoryRoot) {
        $visible += 'PolicyOutside.txt'
        $name = 'search-git-policy-root'
    } else {
        $excluded += 'PolicyOutside.txt'
    }
    Assert-HerdrText $name @(410, 80, 780, 250) $visible $excluded
    Send-HerdrKeys @('0d')
    Assert-HerdrText "$name-preview" @(1130, 550, 450, 230) @('GIT KEEP PREVIEW PROOF')
    return
}

Send-HerdrKeys @('5a', '5a', '5a')
Assert-HerdrText 'search-unmatched' @(410, 80, 780, 150) @('zzz', 'No matching files') @('Alpha', 'Bravo')
Send-HerdrKeys @('11+41', '54', '52', '4f', '57', '53')
Assert-HerdrText 'search-results' @(410, 80, 780, 155) @('trows', 'Alpha', 'Bravo')
Send-HerdrKeys @('28', '0d')
$firstBody = if ($Remote) { 'REMOTE FIRST PREVIEW PROOF' } else { 'ALPHA PREVIEW PROOF' }
$secondBody = if ($Remote) { 'REMOTE SECOND PREVIEW PROOF' } else { 'BRAVO PREVIEW PROOF' }
Assert-HerdrText 'search-preview' @(1130, 550, 450, 230) @($secondBody) @($firstBody)
if ((Get-HerdrStatus).overlays.Count) { throw 'Enter did not close the search overlay.' }
Send-HerdrKeys @('11+50', '1b')
if ((Get-HerdrStatus).overlays.Count) { throw 'Escape did not close the search overlay.' }
$focusProof = 'focus' + [guid]::NewGuid().ToString('N').Substring(0, 8)
$proofKeys = $focusProof.ToUpperInvariant().ToCharArray() | ForEach-Object { '{0:x2}' -f [int]$_ }
Send-HerdrKeys $proofKeys
$terminalText = hc read $terminalAddress | Out-String
if ($LASTEXITCODE -ne 0 -or $terminalText -notmatch $focusProof) {
    throw 'The terminal did not receive text after closing search.'
}
Save-HerdrShot 'search-cancelled' | Out-Null
Send-HerdrKeys @('11+43')
Send-HerdrKeys @('11+50', '54', '52', '4f', '57', '53')
Assert-HerdrText 'search-click-results' @(410, 80, 780, 155) @('Alpha', 'Bravo')
Send-HerdrKeys @('click=515,155')
Assert-HerdrText 'search-click-preview' @(1130, 550, 450, 230) @($firstBody) @($secondBody)
if ($Remote) {
    Send-HerdrKeys @('11+50', '53', '43', '4f', '50', '45')
    Assert-HerdrText 'search-scope' @(410, 80, 780, 240) @('ScopeRemote.txt', 'ScopeLink.txt') @('ScopeGit.txt', 'ScopeIgnored.txt')
    Send-HerdrKeys @('11+41', '53', '43', '4f', '50', '45', '4c', '49', '4e', '4b', '28', '0d')
    Assert-HerdrText 'search-scope-link-preview' @(1130, 550, 450, 230) @('EXTERNAL SCOPE LINK PROOF')
    Open-HerdrSearch
    foreach ($name in 'ScopeGit', 'ScopeIgnored') {
        $keys = $name.ToUpperInvariant().ToCharArray() | ForEach-Object { '{0:x2}' -f [int]$_ }
        Send-HerdrKeys (@('11+41') + $keys)
        Assert-HerdrText "search-$name" @(410, 80, 780, 150) @($name, 'No matching files')
    }
    Send-HerdrKeys @('1b')
}
if ($AlternateRoot) {
    Send-HerdrKeys @('11+50', '53', '43', '4f', '50', '45')
    Assert-HerdrText 'search-scope' @(410, 80, 780, 240) @('ScopeBuild.txt', 'ScopeLink.txt') @('ScopeGit.txt')
    Send-HerdrKeys @('47', '49', '54')
    Assert-HerdrText 'search-git-metadata' @(410, 80, 780, 150) @('scopegit', 'No matching files')
    Send-HerdrKeys @('11+41', '53', '43', '4f', '50', '45', '4c', '49', '4e', '4b')
    Assert-HerdrText 'search-junction' @(410, 80, 780, 150) @('scopelink', 'ScopeLink.txt')
    Send-HerdrKeys @('28', '0d')
    Assert-HerdrText 'search-junction-preview' @(1130, 550, 450, 230) @('EXTERNAL SCOPE LINK PROOF')
    $quotedRoot = (Resolve-Path -LiteralPath $AlternateRoot).Path.Replace("'", "''")
    hc send --force $terminalAddress "cd -LiteralPath '$quotedRoot'" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot change directory in the fixture terminal.' }
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    do {
        $state = hc get $terminalAddress --json | ConvertFrom-Json
        if ($state.foreground.cwd -eq (Resolve-Path -LiteralPath $AlternateRoot).Path) { break }
        Start-Sleep -Milliseconds 100
    } while ($deadline.Elapsed.TotalSeconds -lt 8)
    if ($state.foreground.cwd -ne (Resolve-Path -LiteralPath $AlternateRoot).Path) {
        throw 'The fixture terminal did not change directory.'
    }
    Send-HerdrKeys @('11+50', '53', '43', '4f', '50', '45')
    Assert-HerdrText 'search-changed-root' @(410, 80, 780, 240) @('ScopeAlternate.txt') @('ScopeBuild.txt')
    Send-HerdrKeys @('1b')
}
