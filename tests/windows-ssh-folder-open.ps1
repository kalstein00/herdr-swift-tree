param(
    [Parameter(Mandatory)] [string]$FixtureRoot,
    [Parameter(Mandatory)] [int]$WindowPid,
    [string]$Machine = 'fixture-ssh',
    [string]$HerdrApp = (Join-Path $env:LOCALAPPDATA 'Programs/herdr-app/herdr-app.exe'),
    [string]$HerdrCore = (Join-Path $env:LOCALAPPDATA 'Programs/herdr-core/hc.exe'),
    [int[]]$FolderPoint = @(1080, 167),
    [int[]]$PanelCrop = @(1020, 80, 550, 255)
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
    uv --system-certs run --isolated --python 3.13 --with pillow --with winrt-Windows.Media.Ocr --with winrt-Windows.Graphics.Imaging --with winrt-Windows.Storage --with winrt-Windows.Storage.Streams python $assertPanel $Shot SwiftTree @Labels --crop @PanelCrop @excludeArgs | Out-Host
    return $LASTEXITCODE -eq 0
}

$status = & $HerdrApp status | ConvertFrom-Json
if ($status.layout -ne 'swifttree' -or $status.errors.Count -or $status.overlays.Count) {
    throw 'The isolated window must show an error-free SwiftTree layout.'
}
if (!(Test-Panel (Save-Frame 'before') @('Race', 'Seed.txt') @('Alpha.txt', 'Loading folder'))) {
    throw 'The SSH fixture root must be displayed with Race collapsed.'
}
if ((Invoke-Fixture 'test -f ~/fixture/Race/Alpha.txt && test -d ~/gates && test ! -e ~/gates/first-started && test ! -e ~/gates/second-started && test ! -e ~/gates/watch-sampled && test ! -e ~/gates/release-first && test ! -e ~/gates/release-second && test ! -e ~/fixture/Race/Beta.txt') -ne 0) {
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
u.SetCursorPos(*point)
u.mouse_event(2, 0, 0, 0, 0)
u.mouse_event(4, 0, 0, 0, 0)
'@

try {
    $window = (Get-Process -Id $WindowPid -ErrorAction Stop).MainWindowHandle.ToInt64()
    python -c $click $WindowPid $window @FolderPoint
    if ($LASTEXITCODE -ne 0) { throw 'Could not click the fixture folder.' }
    Wait-Fixture 'test -d ~/gates/first-started && test -e ~/gates/watch-sampled'
    Start-Sleep -Milliseconds 700
    if ((Invoke-Fixture 'touch ~/gates/release-first') -ne 0) { throw 'Could not release the first listing.' }
    Wait-Fixture 'test -d ~/gates/second-started'
    Start-Sleep -Milliseconds 350
    $held = Save-Frame 'second-held'
    $visible = Test-Panel $held @('Alpha.txt') @('Beta.txt', 'Loading folder')
    if (!$visible -and !(Test-Panel $held @('Loading folder') @('Alpha.txt'))) {
        throw "Could not classify the held-recheck frame: $held"
    }
    if ((Invoke-Fixture 'touch ~/fixture/Race/Beta.txt ~/gates/release-second') -ne 0) {
        throw 'Could not release the second listing.'
    }
    Start-Sleep -Milliseconds 700
    $settled = Save-Frame 'second-released'
    if (!(Test-Panel $settled @('Alpha.txt', 'Beta.txt'))) {
        throw "The final listing did not reflect the added entry: $settled"
    }
    if (!$visible) { throw "The first listing was hidden while the second was held: $held" }
    Write-Output "The first listing was visible while the second was held: $held"
    Write-Output "The recheck showed the added entry: $settled"
} finally {
    Invoke-Fixture 'touch ~/gates/release-first ~/gates/release-second' | Out-Null
}
