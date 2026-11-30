param(
    [Parameter(Mandatory)] [string]$FixtureRoot,
    [Parameter(Mandatory)] [int]$WindowPid,
    [string]$Machine = 'fixture-ssh',
    [string]$HerdrApp = (Join-Path $env:LOCALAPPDATA 'Programs/herdr-app/herdr-app.exe'),
    [string]$HerdrCore = (Join-Path $env:LOCALAPPDATA 'Programs/herdr-core/hc.exe'),
    [int[]]$FolderPoint = @(1080, 167),
    [int[]]$StablePoint = @(1080, 210),
    [int[]]$TargetPoint = @(1080, 378),
    [int[]]$LinkPoint = @(1110, 420),
    [int[]]$PanelCrop = @(1020, 80, 550, 460)
)

$ErrorActionPreference = 'Stop'
$fixture = (Resolve-Path -LiteralPath $FixtureRoot).Path
$env:HERDR_APP_HOME = Join-Path $fixture 'app'
$env:HC_SESSION = Split-Path -Leaf $fixture
$env:XDG_CONFIG_HOME = Join-Path $fixture 'config'
$env:XDG_STATE_HOME = Join-Path $fixture 'state'
$env:HC_SOCKET = $null
$assertPanel = Join-Path $PSScriptRoot 'assert_herdr_panel.py'
$run = Join-Path $fixture ('ssh-folder-open-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $run | Out-Null

function Invoke-Fixture([string]$Command) {
    & $HerdrCore exec --on $Machine -- sh -c $Command | Out-Host
    return $LASTEXITCODE
}

function Wait-Fixture([string]$Condition) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ((Invoke-Fixture $Condition) -eq 0) { return }
        Start-Sleep -Milliseconds 60
    } while ($timer.Elapsed.TotalSeconds -lt 6)
    throw "Fixture condition was not reached: $Condition"
}

function Save-Frame([string]$Name) {
    $shot = Join-Path $run "$Name.png"
    $process = Start-Process -FilePath $HerdrApp -ArgumentList 'shot', ('"{0}"' -f $shot) -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0 -or !(Test-Path -LiteralPath $shot)) { throw 'Herdr capture failed.' }
    return $shot
}

function Test-Panel([string]$Shot, [string[]]$Labels, [string[]]$Excluded = @()) {
    $excludeArgs = foreach ($label in $Excluded) { '--exclude'; $label }
    uv --system-certs run --isolated --python 3.13 --with pillow --with winrt-Windows.Media.Ocr --with winrt-Windows.Graphics.Imaging --with winrt-Windows.Storage --with winrt-Windows.Storage.Streams python $assertPanel $Shot SwiftTree @Labels --crop @PanelCrop --scale 2 @excludeArgs | Out-Host
    return $LASTEXITCODE -eq 0
}

$status = & $HerdrApp status | ConvertFrom-Json
if ($status.layout -ne 'swifttree' -or $status.errors.Count -or $status.overlays.Count) {
    throw 'The isolated window must show an error-free SwiftTree layout.'
}
if (!(Test-Panel (Save-Frame 'before') @('Race', 'Stable', 'Target', 'Seed.txt') @('Alpha.txt', 'Keep.txt', 'External', 'Loading folder'))) {
    throw 'The SSH fixture root must be displayed with Race, Stable and Target collapsed.'
}
if ((Invoke-Fixture 'test -f ~/fixture/Race/Alpha.txt && test -f ~/fixture/Stable/Keep.txt && test -L ~/fixture/Target/External && test ! -e ~/fixture/Target/External && test -d ~/gates && test -z "$(ls -A ~/gates)" && test ! -e ~/fixture/Race/Beta.txt') -ne 0) {
    throw 'Prepare an unused remote fixture before running the test.'
}

$click = @'
import ctypes as c, sys, time
u = c.windll.user32
u.SetProcessDPIAware()
pid, window, x, y = map(int, sys.argv[1:])
actual_pid = c.c_ulong()
u.GetWindowThreadProcessId(window, c.byref(actual_pid))
assert actual_pid.value == pid and u.IsWindowVisible(window)
u.SetForegroundWindow(window)
time.sleep(.15)
assert u.GetForegroundWindow() == window
point = (c.c_long * 2)(x, y)
assert u.ClientToScreen(window, c.byref(point))
assert u.SetCursorPos(*point)
time.sleep(.06)
u.mouse_event(2, 0, 0, 0, 0)
time.sleep(.04)
u.mouse_event(4, 0, 0, 0, 0)
'@

try {
    $window = (Get-Process -Id $WindowPid -ErrorAction Stop).MainWindowHandle.ToInt64()
    python -c $click $WindowPid $window @StablePoint
    if ($LASTEXITCODE -ne 0) { throw 'Could not click Stable.' }
    Wait-Fixture 'test -s ~/gates/stable-reads && test -e ~/gates/stable-sampled'
    python -c $click $WindowPid $window @FolderPoint
    if ($LASTEXITCODE -ne 0) { throw 'Could not click the fixture folder.' }
    Wait-Fixture 'test -e ~/gates/first-read && test -e ~/gates/watch-sampled'
    if ((Invoke-Fixture 'touch ~/fixture/Race/Beta.txt ~/gates/release-first') -ne 0) {
        throw 'Could not create the file between the first listing and watch reconciliation.'
    }
    Wait-Fixture 'test -d ~/gates/second-started'
    Start-Sleep -Milliseconds 350
    $held = Save-Frame 'second-held'
    $visible = Test-Panel $held @('Alpha.txt') @('Beta.txt', 'Loading folder')
    if (!$visible -and !(Test-Panel $held @('Loading folder') @('Alpha.txt'))) {
        throw "Could not classify the held-recheck frame: $held"
    }
    if ((Invoke-Fixture 'touch ~/gates/release-second') -ne 0) {
        throw 'Could not release the second listing.'
    }
    Start-Sleep -Milliseconds 700
    $settled = Save-Frame 'second-released'
    if (!(Test-Panel $settled @('Alpha.txt', 'Beta.txt', 'Keep.txt'))) {
        throw "The final listing did not reflect the added entry: $settled"
    }
    if (!$visible) { throw "The first listing was hidden while the second was held: $held" }
    if ((Invoke-Fixture 'test "$(wc -l < ~/gates/stable-reads)" -eq 1') -ne 0) {
        throw "Opening Stable enumerated its unchanged contents more than once: $settled"
    }
    Write-Output 'Stable was listed once while change detection was active.'
    Write-Output "The first listing was visible while the second was held: $held"
    Write-Output "The recheck showed the added entry: $settled"

    python -c $click $WindowPid $window @TargetPoint
    if ($LASTEXITCODE -ne 0) { throw 'Could not click Target.' }
    Wait-Fixture 'test -e ~/gates/link/first-read && test -e ~/gates/link/watch-sampled'
    if ((Invoke-Fixture 'set -e; mkdir ~/external-dir; touch ~/external-dir/LinkChild.txt; touch ~/gates/link/release-first ~/gates/link/release-second') -ne 0) {
        throw 'Could not create the link target before releasing the first listing.'
    }
    Start-Sleep -Milliseconds 900
    $linkBeforeClick = Save-Frame 'link-before-click'
    if (!(Test-Panel $linkBeforeClick @('Target', 'External') @('Loading folder'))) {
        throw "The link row was not available to click: $linkBeforeClick"
    }
    python -c $click $WindowPid $window @LinkPoint
    if ($LASTEXITCODE -ne 0) { throw 'Could not click External.' }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $linkOpened = Save-Frame 'link-opened'
        $linkVisible = Test-Panel $linkOpened @('Target', 'External', 'LinkChild.txt')
    } while (!$linkVisible -and $timer.Elapsed.TotalSeconds -lt 4)
    if (!$linkVisible) { throw "The restored external directory link remained unexpandable: $linkOpened" }
    Write-Output "The restored external directory link was expandable: $linkOpened"
} finally {
    Invoke-Fixture 'touch ~/gates/release-first ~/gates/release-second; if [ -d ~/gates/link ]; then touch ~/gates/link/release-first ~/gates/link/release-second; fi' | Out-Null
}
