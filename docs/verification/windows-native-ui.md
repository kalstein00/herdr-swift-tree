# Windows Herdr UI 검증

실행 중인 Windows Herdr에서 `herdr-app shot`으로 화면을 캡처하고 `status`와 `ls`로 앱 상태를 확인한다. `herdr-app do`에 같은 동작이 있으면 검증 창의 레이아웃, space, pane, 패널을 CLI에서 조작한다. SwiftTree의 실제 클릭, 스크롤, 키 바인딩, 폴더 선택은 검증 창에 한정한 Windows 네이티브 입력으로 확인한다. 별도 확대 창과 첫 화면 표시 시각은 Windows Graphics Capture로 캡처한다. [Herdr CLI 조사와 Windows 재현](../research/herdr-screen-inspection.md)

UI TDD에서는 위 경로로 실제 창의 검증 가능 여부를 먼저 확인한다. 회귀 E2E는 같은 동작과 화면 단언으로 수정 전 RED와 수정 후 GREEN을 확인한다. 최종 후보에서도 사용자 경로를 다시 실행하고 캡처한 PNG를 열어 결과를 확인한다.

## 격리된 검증 창 준비

재현용 창을 준비하려면 저장소 루트에서 PowerShell로 다음을 실행한다. Herdr가 다른 위치에 설치되어 있으면 `$app`을 설치된 실행 파일 경로로 지정한다. 이후 명령에도 새 프로필과 코어 설정이 적용되도록 같은 PowerShell 세션을 사용한다. 기존 창이나 프로필 상태가 검증 대상이면 해당 창의 앱 홈과 코어 세션을 지정한다.

```powershell
$app = Join-Path $env:LOCALAPPDATA 'Programs\herdr-app\herdr-app.exe'
$runId = [guid]::NewGuid().ToString('N').Substring(0, 8)
$scratch = Join-Path ([System.IO.Path]::GetTempPath()) "st-ui-$runId"
$tree = Join-Path $scratch 'synthetic-tree'
$branch = Join-Path $tree 'alpha\branch'
New-Item -ItemType Directory -Path $branch -Force | Out-Null
Set-Content -LiteralPath (Join-Path $tree 'Proof.txt') -Value 'SwiftTree capture fixture'
foreach ($row in 1..75) {
    $name = 'row-{0:D3}.txt' -f $row
    Set-Content -LiteralPath (Join-Path $branch $name) -Value 'SwiftTree synthetic UI fixture'
}

$env:HERDR_APP_HOME = Join-Path $scratch 'app'
$env:HC_SESSION = "st-ui-$runId"
$env:XDG_CONFIG_HOME = Join-Path $scratch 'config'
$env:XDG_STATE_HOME = Join-Path $scratch 'state'
$env:HC_SOCKET = $null

& $app --version | Out-Host
$windowProcess = Start-Process -FilePath $app -WorkingDirectory $tree -WindowStyle Normal -PassThru
$windowProcess.Id
```

새 창의 **Welcome to Herdr** 화면은 우측 상단의 **×**로 한 번 건너뛴다. Herdr 0.1.18에서는 이 버튼이 환영 화면을 건너뛴 상태를 저장한다. `overlay.close` 명령으로 닫으면 다음 렌더링에 화면이 다시 열릴 수 있다. [Herdr 환영 화면 구현](https://github.com/herdrdev/herdr-app/blob/v0.1.18/defaults/frame/welcome/main.js#L496-L524)

PowerShell에서 Herdr의 JSON 응답을 파이프로 읽으면 명령이 끝난 뒤 종료 코드를 확인할 수 있다. 다음 명령으로 합성 폴더를 space에 연결하고 생성한 space와 활성 폴더를 확인한다. 레이아웃을 사용할 수 없다는 메시지가 나오면 로컬 코어 연결을 확인한 뒤 `space.new`를 다시 시도한다.

```powershell
function Invoke-HerdrJson([string[]]$HerdrArgs) {
    $response = & $app @HerdrArgs | Out-String
    if ($LASTEXITCODE -ne 0) {
        throw "Herdr $($HerdrArgs -join ' ') failed (exit $LASTEXITCODE). $response"
    }
    $response | ConvertFrom-Json -ErrorAction Stop
}

$initialStatus = Invoke-HerdrJson @('status')
if ($initialStatus.overlays -contains 'frame-welcome') {
    throw 'Dismiss Welcome to Herdr from the fixture window before continuing.'
}
$created = Invoke-HerdrJson @('do', 'space.new', '--name', 'SwiftTree UI fixture', '--folder', $tree)
$active = (Invoke-HerdrJson @('ls')).spaces | Where-Object active
if (!$created.space -or $active.id -ne $created.space -or $active.folder -ne $tree) {
    throw 'The fixture space is not active.'
}
```

## CLI로 화면 검증

SwiftTree를 검증할 때는 같은 앱 홈에 현재 체크아웃의 후보를 설치한다. 기본 Files 동작을 검증할 때는 기본 레이아웃으로 진행한다. 아래 예제는 설치한 모듈을 확인하고 패널을 연 다음, 활성 레이아웃과 오류 상태를 확인해 캡처한다.

```powershell
& .\scripts\install-swifttree.ps1 -HerdrApp $app -AppHome $env:HERDR_APP_HOME
$installed = Join-Path $env:HERDR_APP_HOME 'mods/swifttree/main.js'
if ((Get-FileHash -LiteralPath $installed -ErrorAction Stop).Hash -ne
    (Get-FileHash -LiteralPath 'mods/swifttree/main.js' -ErrorAction Stop).Hash) {
    throw 'The installed SwiftTree module does not match the checkout.'
}

$shown = Invoke-HerdrJson @('do', 'layout.show', '--id', 'panel')
if (!$shown.ok) { throw 'Herdr did not show the panel.' }
$selected = Invoke-HerdrJson @('do', 'layout.select', '--stack', 'panel-body', '--child', 'files')
if (!$selected.ok) { throw 'Herdr did not select Files.' }

$status = Invoke-HerdrJson @('status')
if ($status.layout -ne 'swifttree' -or $status.space -ne $created.space -or
    $status.errors.Count -gt 0 -or $status.overlays.Count -gt 0) {
    $status | ConvertTo-Json -Depth 8 | Write-Host
    throw 'The fixture is not showing an error-free SwiftTree layout.'
}

function Save-HerdrFrame {
    $path = Join-Path $scratch ('files-{0}.png' -f [guid]::NewGuid())
    $capture = Start-Process -FilePath $app -ArgumentList 'shot', ('"{0}"' -f $path) -WindowStyle Hidden -Wait -PassThru
    if ($capture.ExitCode -ne 0 -or !(Test-Path -LiteralPath $path -PathType Leaf)) {
        throw "Herdr capture failed (exit $($capture.ExitCode))."
    }
    $path
}
$shot = Save-HerdrFrame
Get-Item -LiteralPath $shot
```

PNG를 열어 **SwiftTree** 제목과 합성 파일 **Proof.txt**가 같은 패널에 표시되는지 확인한다. 목록이 로딩 중이면 제한 시간 안에서 `$shot = Save-HerdrFrame`을 다시 실행해 기대 상태를 확인한다. 텍스트를 자동 확인할 때는 아래의 OCR 검사에 패널 또는 행 영역을 넘긴다. 터미널 경로 동기화 검증에는 `hc get <terminal> --json`의 `foreground.cwd` 또는 `hc read`로 확인한 현재 프롬프트를 사용한다. 같은 프레임의 패널 제목과 해당 경로에만 있는 파일을 대조한다. `hc get`의 최상위 `cwd`는 터미널 시작 경로다.

검증 기록에는 저장소 후보, Herdr App과 core 버전, OS 빌드, 창 크기, 명령이나 조작 순서, 기대 결과와 관측 결과, 이미지 보관 위치를 남긴다.

Windows 빌드 26300의 새 프로필에서 Herdr App 0.1.18, core 0.1.22로 위 절차를 실행했다. `layout.show`와 `layout.select`가 차례로 성공했고 `status`에서 `swifttree` 레이아웃과 오류·오버레이 0건을 확인했다. 1600×1025 캡처를 열어 `SwiftTree`와 `Proof.txt`를 확인했고 OCR 검사도 통과했다.

## #2 기본 Herdr 네이티브 입력 재현

Computer Use에서 격리된 창을 선택한다. 기존 Herdr 창도 열려 있으면 검증 프로세스의 `MainWindowHandle`을 확인하고 목록에 반환된 창 ID와 대조한다. 클릭 위치와 포커스는 각 동작 직전의 화면으로 확인한다. 아래 경로는 [검증 경로 확인 #2](https://github.com/kalstein00/herdr-swift-tree/issues/2)에서 기본 Files와 명령 팔레트의 입력을 확인할 때 사용했다. SwiftTree의 입력은 해당 후보에서 검증한다.

| 동작 | 화면에서 확인할 결과 |
| --- | --- |
| 상단 `Files` 버튼을 클릭한다. | 합성 루트와 접힌 `alpha`가 표시된다. |
| `alpha`를 펼쳐 `branch`를 클릭한다. | 두 폴더가 펼쳐지고 `row-001.txt`부터 파일이 표시된다. |
| Files 목록 안에서 아래로 스크롤한다. | 보이는 목록 범위가 바뀌고 끝에서 `row-075.txt`가 나타난다. |
| `Ctrl+Shift+P`로 명령 팔레트를 열고 `↓`를 누른다. | 팔레트 선택이 `New tab`에서 `Go to space or tab...`으로 이동한다. |

접힌 목록, 펼친 목록, 마지막 행, 팔레트 선택을 캡처하고 각각 직접 열어 행 이름, 펼침 상태, 포커스와 배치를 검사한다. 기본 Files 행 위의 하이라이트는 포인터 호버 상태로 기록한다.

## #2 결과

Windows 11 Pro 빌드 26300에서 Herdr App 0.1.18, core 0.1.22, 기본 레이아웃과 Files를 사용했다. 네이티브 프레임 크기는 1600×1025였다. 위 네 동작을 같은 창에서 수행했고, 접힌 목록부터 마지막 행과 팔레트 선택까지 네 화면을 열어 확인했다. 캡처는 작업의 로컬 아티팩트에 보관했다.

Agent Browser 0.45.0의 `connect`는 실제 Herdr를 대상으로 쓸 수 없었다. 실행 중인 Herdr 프로세스에는 TCP 수신 포트가 없었고, 설치본은 `--remote-debugging-port`를 알 수 없는 인자로 처리했다. 비어 있는 로컬 포트로 실행한 연결 시도는 CDP와 BiDi 탐색에 실패해 종료 코드 1을 반환했다. [Agent Browser 연결 방식](https://agent-browser.dev/cdp-mode)

Herdr App 0.1.18의 기본 Files는 포인터 클릭으로 행을 열며, 방향키로 이동하는 행 선택 상태를 제공하지 않는다. SwiftTree 트리의 방향키 이동, 원격 탐색과 성능은 해당 기능이 설치된 후보에서 확인한다. [기본 Files 행과 스크롤 영역 구현](https://github.com/herdrdev/herdr-app/blob/9a9ae13d998e6ed74c76e8eb13bdeb2e1420f50c/defaults/mods/files/main.js#L252-L280)

## SwiftTree의 Windows 로컬 탐색 검증

Herdr App 0.1.18의 격리된 레이아웃에서 `scripts/install-swifttree.ps1`의 `-AppHome`에 대상 프로필을 지정한다. 홈 아래와 홈 밖 NTFS 폴더를 각각 space의 시작 폴더로 지정한다. 합성 폴더에는 숫자가 붙은 폴더·파일 이름, 파일이 든 하위 폴더, 빈 폴더, 테스트 계정의 열거 권한을 거부한 폴더, 읽기 중 삭제할 폴더를 둔다. 각 위치의 파일을 독립적으로 열거해 기대 목록을 기록한다.

1. 상단 Files 버튼으로 SwiftTree를 열고 처음 보이는 행과 파일·폴더 순서를 비교한다. 폴더를 펼친 뒤 `↓`로 자식 행을 선택한다. 이름에 곡선형 아포스트로피가 있는 폴더도 펼쳐 자식 파일을 확인한다.
2. 한 터미널에서 `cd`를 실행한 뒤 다른 폴더에서 시작한 pane으로 포커스를 옮긴다. 각 단계에서 활성 터미널의 현재 경로와 SwiftTree 제목 및 고유 파일 행이 일치하는지 확인한다. 아래 CLI 회귀 테스트는 각 화면을 캡처하고 OCR로 파일 행을 확인한다.
3. 빈 폴더, 읽기 권한이 없는 폴더, 목록을 요청한 뒤 삭제된 폴더를 열어 각각의 문구를 확인한다.
4. `Ctrl+Shift+P`에서 `layout`을 검색하고 `Layout: Herdr`로 전환한다. Files 버튼으로 기본 패널을 닫았다가 다시 연다.

실제 창에서 저장한 PNG의 패널 영역에서 제목과 행 순서를 확인할 수 있다. 아래 좌표는 1600×1025 네이티브 프레임의 오른쪽 패널 예다. 창 크기가 다르면 해당 패널에 맞춰 좌표를 지정한다. OCR은 텍스트 순서를 확인하며 포커스와 선택 상태는 이미지를 직접 열어 검사한다.

```powershell
uv run --isolated --python 3.13 --with pillow --with winrt-Windows.Media.Ocr --with winrt-Windows.Graphics.Imaging --with winrt-Windows.Storage --with winrt-Windows.Storage.Streams python tests/assert_herdr_panel.py <capture.png> SwiftTree Folder02 alpha.txt --crop 1130 50 455 620
node --test tests/windows-directory.test.mjs
./tests/windows-terminal-root.ps1 -FixtureRoot $scratch -HerdrApp $app
```

코어도 다른 위치에 설치했다면 `-HerdrCore`에 `hc.exe` 경로를 지정한다. 테스트는 만든 space를 닫고 PNG 경로를 출력한다.

## SwiftTree의 SSH Linux 탐색 검증

같은 Windows Herdr 창에 NTFS space와 연결된 Linux SSH space를 준비한다. 두 탐색 루트의 마지막 이름은 같게 만들고 서로 다른 파일을 둔다. Linux에는 숫자 순서가 다른 폴더와 파일, 각각 고유한 자식이 있는 폴더를 두 개 이상 만든다.

1. SSH space에서 Files를 열고 Linux에 직접 접속해 읽은 기준 목록과 화면의 이름·종류·순서를 비교한다. 폴더를 펼쳐 원격에서만 존재하는 자식을 선택한 뒤 화면을 캡처한다.
2. 테스트 게스트의 네트워크에 지연을 준다. 원격 폴더 두 개를 연속으로 펼치고 로딩 표시가 남아 있는 동안 NTFS space로 전환한다. 원격 응답이 도착한 뒤에도 로컬 전용 파일이 보이는지 확인하고 화면을 캡처한다. 지연을 적용하기 전 설정은 검증 뒤 복구한다.
3. 원격 트리에서 이미 표시된 하위 폴더의 상위 디렉터리에서 검색 권한을 제거한다. 하위 폴더를 펼쳐 `Access denied`를 확인한다. 이미 표시된 다른 폴더를 삭제한 후 펼치면 `Folder no longer exists`가 표시되어야 한다.

로컬 캡처에서 원격 파일이 섞이지 않았는지 검사할 때 `tests/assert_herdr_panel.py`의 `--exclude <파일명>`을 사용한다. `node --test tests/linux-directory.test.mjs`는 원격으로 전달할 머신과 경로, Linux 목록 디코딩, Windows 정렬 및 불완전한 응답 처리를 검사한다.

Agent 레이아웃도 별도로 검증한다. 격리 창에서 `swifttree` 레이아웃을 복제하고 중앙 블록의 내용을 `{ "agent": "focused" }`로 바꾼다. 로컬 space를 활성 상태로 둔 채 `hc run --on <machine> --bg --cwd <remote-folder>`로 별도 pane이 없는 SSH 터미널을 열고, `herdr-app do agent.focus --terminal <address>`로 표시한다. `hc get <address> --json`의 `foreground.cwd`와 SwiftTree 제목을 대조하고 원격 고유 파일을 캡처에서 확인한다. 같은 SSH 터미널에서 `cd`를 실행하고 새 경로와 고유 파일 행을 다시 확인한다.

#### 첫 목록과 변경 감시가 겹치는 경우

시험 전용 Debian 게스트의 SSH 계정에 `~/fixture/Race`, `~/fixture/Stable`, `~/fixture/Target`, `~/gates`, `~/fixture/Seed.txt`, `~/fixture/Race/Alpha.txt`, `~/fixture/Stable/Keep.txt`를 만든다. `ln -s "$HOME/external-dir" ~/fixture/Target/External`을 실행한다. `~/external-dir`는 테스트에서 생성한다. [검증용 스크립트](../../tests/ssh-folder-open-fixture.sh)를 게스트의 `find`와 `stat`으로 설치한다. 예를 들어 두 이름으로 `/usr/local/bin/`에 설치하고, Herdr core가 실행하는 원격 셸에서 `command -v find`와 `command -v stat`으로 경로를 확인한다. 두 도구는 `/usr/bin/`의 실제 명령을 실행하며 검증 폴더의 열거와 감시 표본을 기록한다. 시험 후 두 도구를 복구하거나 게스트를 종료한다.

격리 Windows 프로필의 SSH space를 `~/fixture`로 열고 SwiftTree Files 패널을 표시한다. `Race`, `Stable`, `Target`이 접혀 있어야 한다. 아래 명령에는 격리 프로필을 만든 상위 폴더와 창의 프로세스 ID를 전달한다. 창 크기가 다르면 `-FolderPoint`, `-StablePoint`, `-TargetPoint`, `-LinkPoint`, `-PanelCrop`에 실제 좌표를 지정한다.

```powershell
./tests/windows-ssh-folder-open.ps1 -FixtureRoot $scratch -WindowPid $windowProcess.Id -Machine fixture-ssh
```

테스트는 `Stable`을 펼치고 변경 감시가 활성 상태일 때 디렉터리 열거가 한 번만 일어나는지 확인한다. 이어 `Race`를 펼치고 첫 열거가 완료된 직후, 첫 응답을 받기 전에 `Beta.txt`를 만든다. 두 번째 응답을 보류한 상태에서 `Alpha.txt`가 보이고, 두 번째 요청을 풀어 주면 `Beta.txt`도 보여야 한다. 마지막으로 `Target`의 첫 응답을 보류한 상태에서 외부 대상과 `LinkChild.txt`를 만든다. 응답을 풀어 주고 `External`을 펼치면 `LinkChild.txt`가 표시되어야 한다. 재실행할 때는 세 폴더를 접고 `~/gates`를 비운 뒤, 테스트에서 만든 `Beta.txt`와 `~/external-dir`를 지운다.

비교에 사용한 VS Code는 미해결 폴더의 자식을 읽을 때 `readdir`를 사용하고, 워크스페이스 루트의 재귀 감시에서 파일 변경 이벤트를 받는다. SwiftTree에서는 첫 열거 직전의 폴더 메타데이터를 첫 감시 표본과 비교한다. 두 값이 일치하고 목록에 심볼릭 링크가 없으면 첫 목록을 감시의 기준으로 사용한다. 심볼릭 링크가 들어 있는 목록은 대상 종류를 확인하기 위해 감시를 시작할 때 다시 읽는다. [VS Code Explorer](https://github.com/microsoft/vscode/blob/69047191fc427f2f92828279aae1d90d8eeda7ab/src/vs/workbench/contrib/files/common/explorerModel.ts#L342-L374) · [워크스페이스 감시](https://github.com/microsoft/vscode/blob/69047191fc427f2f92828279aae1d90d8eeda7ab/src/vs/workbench/contrib/files/browser/workspaceWatcher.ts)

## 폴더 선택과 재시작 복원 검증

격리된 프로필에서 폴더가 지정되지 않은 로컬 space와 SSH space를 준비한다. Files를 볼 때는 터미널이 없는 모드 탭을 선택해 각 space의 패널에 **Open folder**가 표시되는지 확인한다. 상단 **+ → Terminal**로 연 터미널의 실제 시작 경로를 각각 기록하고, 폴더 선택과 복원 확인은 모드 탭에서 진행한다.

1. 로컬 패널에서 **Open folder**를 눌러 Windows 폴더 선택 창으로 표시할 합성 폴더를 고른다. SSH 패널에서는 연결된 머신의 절대 경로를 입력해 **Open**을 누른다. 두 루트에 한쪽에서만 보이는 파일을 두고 화면에서 구별한다.
2. 다른 space로 이동했다 돌아오고 각 탐색 루트를 확인한다. 격리된 Windows Herdr 창을 닫고 앱 프로세스가 종료됐는지 확인한 뒤 같은 프로필로 다시 실행한다. 로컬과 SSH 패널을 각각 열어 저장한 루트가 복원되는지 확인하고 캡처한다.
3. 두 space에서 다시 **+ → Terminal**을 실행한다. 터미널 프롬프트와 `hc get <terminal> --json`의 `cwd`를 기록하고 이전 시작 경로와 비교한다. `herdr-app ls`에서도 두 space의 지정 폴더가 여전히 비어 있는지 확인한다.

## 읽기 전용 미리보기 검증

NTFS와 SSH마다 내용이 다른 파일 A·B와 스크롤할 수 있는 합성 트리를 준비한다. 파일 본문 접근을 관측하면서 폴더를 펼치고 마지막 자식까지 스크롤한다. 이 구간의 데이터 열기·읽기 이벤트 수를 기록한다. 목록·디렉터리 메타데이터 조회는 본문 읽기에서 제외한다.

1. 실제 Windows Herdr의 트리에 A와 B가 보이는 상태에서 A 읽기만 잠시 지연시킨다. A를 열고 로딩이 표시되는 동안 바로 옆 B를 연다.
2. B의 행 선택과 본문을 같은 프레임에서 확인한다. A가 풀리고 읽기가 끝난 뒤에도 B의 이름·본문이 유지되는지 확인한다. 미리보기에서 수정 입력이 적용되지 않는지 확인한다.
3. NTFS에서는 합성 파일의 oplock 알림으로 데이터 열기를 관측하고, Linux에서는 합성 폴더의 inotify 파일 접근과 A의 파일 lease를 기록한다. A와 B를 열었을 때 감지가 작동하는지 양성 대조로 확인한다. Windows와 Linux의 원시 시각은 각각의 시간축에서 비교한다. [Windows oplock 중단](https://learn.microsoft.com/en-us/windows-hardware/drivers/ifs/breaking-oplocks) · [Linux 파일 lease](https://www.man7.org/linux/man-pages/man2/F_SETLEASE.2const.html)

패널에서 본문 글자가 작아 OCR이 어긋나면 본문을 좁게 잘라 `--scale 3`으로 검사한다. 파일 선택과 읽기 전용 표시가 함께 보이는 화면은 별도로 직접 연다.

### 파일 미리보기 닫기 검증

NTFS와 SSH에 `alpha.js`, `binary.bin`, `bravo.txt`, `empty.txt`, `missing.txt`가 보이는 합성 루트를 만든다. `alpha.js`는 `const previewLine001 = "ALPHA 001";`부터 줄 번호가 서로 다른 160줄로 만들고 `bravo.txt`에는 `BRAVO PROOF`를 쓴다. `binary.bin`에는 NUL을 포함한다. `missing.txt`는 트리에 보이는 상태에서 본문 읽기만 실패하도록 설정한다.

1. 격리된 실제 창에서 첫 행 `alpha.js`를 클릭한 뒤 포인터를 미리보기 제목 줄 오른쪽으로 옮기고 `herdr-app shot`으로 `opened.png`를 저장한다. 그 위치의 **×**를 클릭하고 `closed.png`를 저장한다. 수정 전 후보에서도 같은 위치를 클릭한다. 기본 1600×1025 프레임의 닫기 위치는 `(1563, 574)`다. 다른 크기에서는 화면에서 위치를 다시 확인한다.
2. 기본 1600×1025 프레임에서는 아래 명령으로 미리보기가 닫혔고 첫 행에 선택이 남았는지 확인한다. `Enter`로 다시 열고, 닫은 뒤 클릭으로도 다시 연다. 긴 본문을 휠로 스크롤하고 **×**로 닫아 본다. 방향키로 `bravo.txt`를 선택한 직후에는 `alpha.js`가 보이고 `Enter`를 누른 뒤에만 본문이 바뀌어야 한다.
3. 빈 파일, 읽기 실패, 표시할 수 없는 파일에서도 각각 **×**로 닫는다. 위의 방법으로 `alpha.js` 읽기를 지연시켜 로딩 중에 닫는다. 지연을 풀고 본문 읽기 완료를 관측한 뒤에도 미리보기가 닫혀 있어야 한다. 다시 지연시켜 닫고 `bravo.txt`를 연 뒤, `alpha.js` 읽기가 완료돼도 `bravo.txt`의 제목, 본문과 선택이 유지되는지 확인한다.

```powershell
uv run --isolated --python 3.13 --with pillow --with winrt-Windows.Media.Ocr --with winrt-Windows.Graphics.Imaging --with winrt-Windows.Storage --with winrt-Windows.Storage.Streams python -B tests/assert_herdr_preview_close.py opened.png closed.png
```

### 파일 미리보기 높이 조절 검증

격리 Windows Herdr의 Files 패널에 `Alpha.txt`와 `Bravo.txt`를 준비한다. 네이티브 스케일과 Herdr 확대 배율을 100%로 두고, 1280×820 프레임의 기본 오른쪽 패널을 사용한다. 캡처에서 두 파일이 첫 두 행에 표시되는지 확인한다.

```powershell
$window = Get-Process -Id $windowProcess.Id
$handle = $window.MainWindowHandle.ToInt64()
uv run --isolated --python 3.13 --with pillow python tests/windows-preview-resize.py --app $app --window $handle --evidence (Join-Path $scratch 'preview-resize')
```

테스트는 파일 행을 클릭한 뒤 포인터를 누른 상태에서 경계가 드래그 방향으로 움직이는지 캡처로 비교한다. 파일을 바꾸고 미리보기를 닫았다 다시 연 뒤에도 경계가 같은 위치에 있어야 한다. 경계의 양 끝까지 끌어 트리 행과 미리보기 본문 및 닫기 버튼이 보이는지 확인한다. 긴 경로에서 파일 내용 검색 결과를 열고 구분선을 위 끝까지 끌었을 때도 결과를 클릭할 수 있는지 확인한다. 창을 줄여 배치가 제한된 뒤 다시 키웠을 때 조절한 비율로 돌아와야 한다. 같은 프로필의 다른 로컬 작업 공간과 SSH 작업 공간, 파일 이름 검색과 파일 내용 검색에서 파일을 열어 비율을 확인한다. 구분선을 놓자마자 Herdr를 종료한 뒤 같은 프로필로 재시작하여 처음 연 파일에도 새 비율이 적용되는지 확인한다. 드래그 전후, 작은 창, 재시작 후 캡처를 직접 열어 확인한다.

### 하단 미리보기 점진 읽기 검증

Windows와 SSH 루트에 4 KiB보다 크고 64 KiB보다 작은 줄 번호가 든 텍스트 파일을 만든다. Files에서 파일을 선택하면 첫 줄과 **Showing the start of the file**이 표시돼야 한다. 기존 후보는 처음부터 파일 전체를 읽어 이 안내가 표시되지 않는다. 본문 끝까지 내려 첫 4 KiB의 마지막 줄을 확인하고, 아래로 한 번 더 스크롤해 다음 부분을 표시한다. 첫 페이지 경계가 UTF-8 문자나 CRLF 중간에 있는 경우에도 텍스트와 줄이 이어져야 한다. **Expand**에서 끝으로 이동해 나머지 내용이 표시되는지 확인한다.

VS Code Explorer는 파일을 편집기에서 연다. SwiftTree 하단의 제한된 읽기 전용 패널은 스크롤에 따라 더 읽고, **Expand**가 전체 원문을 연다. [VS Code Explorer 구현](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/files/browser/views/explorerView.ts)

### 확대 미리보기 검증

같은 NTFS와 SSH 합성 루트에 언어를 식별할 수 없는 확장자의 텍스트 파일을 추가한다. 기존 `alpha.js`는 구문 강조와 줄 번호를 확인하는 데 사용한다. `example.ts`, `.ts`, `.bashrc`, `example.js.erb`로 파일명·복합 확장자도 확인한다.

1. `alpha.js`를 열고 방향키로 `bravo.txt`를 선택한 뒤 아래쪽 본문을 휠로 스크롤한다. `inline.png`를 저장하고 제목 줄의 **Expand**를 누른다. 기본 1600×1025 프레임에서 클릭 위치는 `(1500, 574)`다. `expanded.png`에 `alpha.js`의 제목과 1번 줄이 나오며 키워드와 문자열에 구문 강조가 적용돼야 한다. 파일 읽기를 관측할 수 있으면 같은 파일을 다시 열 때의 양성 대조와 비교한다.
2. 확대 화면에서 첫 줄을 선택해 복사하고 클립보드의 전체 문장을 비교한다. 타이핑과 붙여넣기를 한 뒤 같은 문장을 다시 복사하고 원본 파일도 비교한다. 알 수 없는 확장자의 파일을 같은 방법으로 열어 일반 텍스트가 줄 번호와 함께 표시되는지 확인한다.
3. 확대 화면에서 스크롤한 뒤 `Esc`로 닫고 `returned.png`를 찍는다. 아래쪽에서 보던 줄과 트리 선택이 유지됐는지 확인한다. 다시 확대하면 1번 줄에서 시작해야 한다. 다시 스크롤한 뒤 중앙의 **×**로 닫아서 같은 확인을 반복한다. 이어서 아래쪽 **×**가 아래 미리보기만 닫는지 확인한다.
4. 로딩, 빈 파일, 읽기 실패, 표시 불가 상태에는 아래쪽 **×**만 보여야 한다. Files 패널을 좁힌 상태에서 두 버튼이 겹치거나 잘리지 않는지 보고 각각 눌러 확인한다.

Windows NTFS와 SSH Linux 모두 Windows Graphics Capture로 확대 창을 캡처하고 `herdr-app shot`으로 아래쪽 상태를 캡처한다. 두 닫기 방식에서 캡처한 아래쪽 본문과 선택 행을 비교한다.

더블클릭 검증은 트리에 서로 다른 첫 줄 표식이 있는 두 파일을 두고 실행한다. 아래 예제의 좌표와 파일명은 격리 창의 캡처에서 확인한다. SSH 첫 응답을 보류하려면 지연 릴레이를 경유하는 space에서 `--delay-control <릴레이 제어 폴더>`를 추가한다. 보류 중 하단 로딩과 확대 전 상태를 확인하고, 응답을 풀었을 때 같은 파일의 1번 줄이 보이는지와 `Esc` 한 번으로 선택 및 하단 본문이 복원되는지 확인한다.

```powershell
uv run --isolated --python 3.13 --with pillow --with windows-capture --with winrt-Windows.Media.Ocr --with winrt-Windows.Graphics.Imaging --with winrt-Windows.Storage --with winrt-Windows.Storage.Streams python tests/windows-preview-double-click.py --app $app --window $handle --evidence (Join-Path $scratch 'preview-double-click') --row 1204 138 --file Alpha.txt --marker 'ALPHA FIRST LINE'
```

미리보기 연결 전환을 검증할 때는 원격 문서를 확대해 둔 채 검증용 새 클라이언트를 연결하고 다른 파일의 원문 읽기를 요청한다. 새 연결을 유지하는 동안 이전 확대 창이 닫히고, Herdr가 입력을 다시 받으며 아래쪽 선택이 유지되는지 확인한다. 이어서 다른 결과를 확대하고 닫아 해당 원문과 포커스 복원을 확인한다.

원문 줄 이동은 7,000줄의 `Lines.txt`에서 확인한다. 첫 줄은 화면 폭보다 길게 만들고, 3500번 줄에 `MIDDLE TARGET PROOF`, 7000번 줄에 `FINAL TARGET PROOF`를 넣는다. 파일 끝에는 추가 줄바꿈을 넣지 않는다. 아래 예제에서 `--row`에 실제 파일 행 좌표를 지정한다. SSH에서 뒤쪽 읽기를 보류하는 실행은 `--delay-control <릴레이 제어 폴더> --trace <SWIFTTREE_PREVIEW_TRACE 경로>`를 추가하고, 응답을 풀 때까지 읽기가 끝나지 않도록 파일 중간에 충분한 분량을 둔다. 저장된 캡처에서 줄 번호, 같은 줄의 본문, 취소 위치, 유효 범위, 두 검색 일치를 대조한다.

```powershell
uv run --isolated --python 3.13 --with pillow --with windows-capture --with winrt-Windows.Media.Ocr --with winrt-Windows.Graphics.Imaging --with winrt-Windows.Storage --with winrt-Windows.Storage.Streams python tests/windows-preview-go-to-line.py --app $app --window $handle --evidence (Join-Path $scratch 'preview-go-to-line') --row 1204 245
```

Document에서 줄 이동을 확인하려면 여러 화면 분량의 `Journey.html`과 `Journey.md`를 준비한다. 첫 제목은 `DOCUMENT START PROOF`, 중간 스크롤 구간의 문단은 `SCROLL POSITION PROOF`로 시작하고, 120번 줄에는 `SOURCE TARGET PROOF`를 둔다. Markdown의 두 번째 제목은 `OUTLINE DESTINATION PROOF`로 지정한다. 아래 명령을 두 형식과 NTFS·SSH에서 실행한다. 파일 행 좌표는 각 트리에 맞춘다. 테스트는 본문을 클릭한 뒤 스크롤하고, `Ctrl+G`를 `Esc`로 취소한 전후의 본문 텍스트와 위치를 캡처에서 대조한다. 다시 확정하면 Source의 120번 줄을 확인하며, Markdown에서는 제목 목차도 조작한다.

```powershell
uv run --isolated --python 3.13 --with pillow --with windows-capture --with winrt-Windows.Media.Ocr --with winrt-Windows.Graphics.Imaging --with winrt-Windows.Storage --with winrt-Windows.Storage.Streams python tests/windows-preview-document-line.py --app $app --window $handle --evidence (Join-Path $scratch 'preview-document-line') --row 1204 245 --file Journey.html
```

함수 개요는 JavaScript의 이름 붙은 화살표 함수, 이름 없는 콜백, 두 클래스의 동명 메서드와 Python의 중첩 함수 및 동명 메서드로 확인한다. 선언 사이에 여러 화면 분량의 줄을 두고 대상 선언의 줄 번호와 본문을 각자 기록한다. `tests/windows-preview-function-outline.py`에 파일 행 좌표, `--labels`로 원문 순서의 개요 항목, 선택할 항목마다 `--entry <개요의 클릭 Y좌표> <줄 번호> <선언 본문>`을 전달한다. 좌표는 해당 창의 캡처에서 확인한다. 같은 창에서 함수가 없는 파일을 열고 `--plain-marker`로 지정한 첫 줄 표식이 왼쪽에 표시되는지 확인한다.

같은 검증 경로로 C·C++ 소스와 헤더를 연다. C 헤더에는 본문 없는 함수 선언과 비교용 함수 포인터 변수를 둔다. C++ 헤더에는 생성자, 소멸자, 클래스가 다른 동명 메서드와 매개변수가 다른 오버로드를 준비한다. `--row-labels`로 클릭할 각 행의 이름을 확인하며, 구문 강조 때문에 OCR로 본문을 읽기 어려우면 `--entry`의 본문에 `-`를 지정해 줄 번호를 확인하고 본문을 캡처에서 직접 확인한다. 각 오버로드를 따로 선택해 같은 헤더의 서로 다른 원문 줄로 이동하는지 확인한다.

#### 확대 미리보기 로딩 테마

VS Code는 파일 모델을 불러오는 동안에도 워크벤치 테마의 에디터 배경을 사용한다. SwiftTree는 Windows 확대 창의 로딩 영역과 WebView2 초기 배경에 같은 원칙을 적용한다. [VS Code 에디터 배경](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/browser/parts/editor/editorPart.ts#L1114-L1119) · [파일 모델 준비](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/files/browser/editors/textFileEditor.ts#L96-L121)

서로 다른 배경색과 글자색이 지정된 밝은 테마와 어두운 테마를 준비한다. 각 테마에서 파일을 선택해 하단에 본문을 표시한 뒤 다음 검사를 실행한다. `--expand`는 하단 **Expand** 버튼의 실제 좌표이며, 색은 Files 패널에서 확인한 6자리 RGB 값이다. Herdr 창이 기본 캡처 모니터에 없으면 `--monitor`로 해당 모니터 번호를 전달한다.

```powershell
uv run --isolated --python 3.13 --with pillow --with opencv-python --with windows-capture --with winrt-Windows.Media.Ocr --with winrt-Windows.Graphics.Imaging --with winrt-Windows.Storage --with winrt-Windows.Storage.Streams python -B tests/windows-preview-theme.py --app $app --window $handle --evidence (Join-Path $scratch 'preview-theme') --expand 1500 585 --background f3ead9 --foreground 1b1b1e --marker 'LOCAL THEME PROOF' --trace $env:SWIFTTREE_PREVIEW_TRACE
```

첫 로딩 캡처와 본문 표식을 확인한다. Esc로 닫고 테마를 바꾼 뒤 같은 프로필에서 반복하여 HWND와 추적의 호스트 PID가 같은지 확인한다. 호스트 추적의 `theme/` 이벤트는 창 표시 전에 WebView2에 설정한 배경색과 상태 레이블 글자색을 기록한다. SSH에서는 지연 릴레이를 사용하고 `--delay-control`로 읽기 응답을 보류해 첫 로딩 프레임을 캡처한다. 로컬의 본문 전환만 확인할 때는 `--allow-fast-open`을 사용한다. Windows 파일 읽기 오류는 하단 본문이 열린 뒤 합성 파일을 배타적으로 잠가 재현한다. `--error --marker 'Preview unavailable'`으로 오류 메시지와 배경 및 글자색을 확인한다.

#### Markdown 확대 미리보기

헤딩, 목록, 표, 코드 펜스, Mermaid, 인라인·블록 수식과 문서 하단 헤딩을 가리키는 참조 링크가 들어 있는 `.md`를 준비한다. 다른 제목을 가진 `.markdown`과 일반 `.txt`도 같은 루트에 둔다.

1. Files에서 `.md`를 선택하고 아래쪽 원문을 스크롤한다. **Expand**가 첫 화면에 **Document**를 열면 표 셀, 코드와 다이어그램, 두 종류 수식을 확대 창에서 캡처해 확인한다. 문서 내 참조 링크를 클릭해 하단 제목으로 이동한다.
2. **Source**을 누르고 같은 파일명과 줄 번호, Markdown 기호가 보이는지 확인한다. 원문을 선택해 복사한 텍스트를 파일과 비교한다. **Document**로 돌아가 하단 제목이 보이는 상태에서 `Esc`로 닫는다.
3. 같은 파일을 다시 열어 처음부터 **Document**로 시작하는지 확인한다. **Source**에서 중앙의 **×**로 닫는다. 두 번 닫은 뒤 Herdr 창이 포커스를 되찾고 아래쪽 선택과 스크롤 위치가 같은지 캡처를 비교한다.
4. `.markdown`과 `.txt`를 차례로 확대한다. 각각 새 파일이 표시되고 `.txt`에는 보기 전환 버튼이 표시되지 않아야 한다. 오프라인 설치본의 로컬 자산이 같은 동작을 제공하는지 확인한다.

목차 탐색은 첫 제목 `# Outline proof` 아래에 `## Repeated`와 `### Repeated`를 둔 문서로 확인한다. 각 제목 바로 다음에 `FIRST SECTION PROOF`, `SECOND SECTION PROOF`를 넣고, 두 구간 사이를 여러 화면 높이의 문단으로 채운다. Files에서 이 문서를 선택하고 **Expand**를 눌러 확대 창을 캡처한다. 왼쪽 영역을 잘라 `tests/assert_herdr_panel.py <capture.png> Repeated Repeated --crop <x> <y> <width> <height>`로 두 항목의 문서 순서를 확인하고 들여쓰기를 화면에서 비교한다. 각 항목을 눌러 해당 표식이 오른쪽에 보이는지 캡처를 비교한다. **Source**를 누르거나 제목 없는 Markdown을 열면 왼쪽 공간까지 내용이 표시되는지 확인한다.

강조 동작은 목차와 본문에 모두 스크롤이 생기는 긴 문서로 검증한다. 번호가 붙은 제목과 본문 표식을 만들고 본문 위에서 휠을 아래로 움직였다 위로 돌린다. 각 캡처에서 본문 상단 구간과 같은 번호의 목차 항목이 강조되고, 이미 표시된 항목 사이를 지나갈 때 목차의 첫 항목이 같은 위치에 남는지 비교한다. 본문을 더 멀리 스크롤하면 화면 밖에 있던 항목이 목차 가장자리에 보일 만큼만 움직여야 한다.

목차만 스크롤해 현재 제목을 화면 밖으로 옮긴 뒤 본문을 같은 제목 구간 안에서 조금 스크롤한다. 제목이 바뀌지 않아도 현재 항목이 다시 목차 화면 가장자리에 나타나야 한다.

넓은 확대 창에서 세로 구분선을 드래그하고 전후 너비를 캡처해 비교한다. **Source**를 열었다가 **Document**로 돌아오고, 다른 Markdown을 확대해 같은 너비를 확인한다. 확대 창의 오른쪽 테두리를 단계적으로 안쪽으로 끌어 목차 폭이 먼저 줄고, 더 좁아지면 목차와 구분선이 사라져 본문이 전체 폭을 쓰는지 확인한다. 창을 다시 넓히면 드래그한 너비로 돌아와야 한다. 목차가 숨겨진 상태에서 확대 창과 Herdr를 닫고 같은 프로필로 다시 시작한다. 확대 창을 다시 좁혔다 넓혀도 저장한 너비가 돌아오는지 비교한다. 구분선에 포커스를 두고 방향키를 눌러도 폭이 조절되는지 확인한다.

#### HTML 확대 미리보기

격리 창에 제목 `HTML BROWSER PROOF`가 있는 `AProof.html`을 둔다. 상대 경로 `assets/proof.css`는 제목 뒤에 `CSS READY`를 붙이고, `assets/proof.svg`는 그림 안에 `IMAGE READY`를 그리며, `assets/proof.js`는 본문에 `JAVASCRIPT READY`를 추가한다. 대문자 확장자 `CProof.HTM`과 일반 텍스트 파일도 둔다.

1. Files에서 `AProof.html`을 선택하고 **Expand**를 누른 뒤 확대 창을 Windows Graphics Capture로 캡처한다. `tests/assert_herdr_panel.py`에 캡처의 본문 영역과 `"HTML BROWSER PROOF" "CSS READY" "IMAGE READY" "JAVASCRIPT READY"`를 넘긴다. 정적 미리보기에서는 `CSS READY` 단언이 실패해야 한다. 브라우저 미리보기에서는 모두 통과해야 한다.
2. **Source**를 눌러 줄 번호와 상대 경로가 포함된 HTML 원문을 확인한다. **Document**로 돌아가 같은 페이지가 표시되는지 확인하고 `Esc`로 닫는다. 아래 Files 미리보기에는 원문이 표시돼야 한다.
3. `CProof.HTM`에서 인라인 스크립트의 결과를 확인한다. 일반 텍스트에는 보기 전환 버튼이 없어야 한다. SSH에서도 같은 HTML과 리소스를 열어 같은 결과를 확인한다.
4. HTML을 하위 폴더에 두고 리소스 경로를 `../assets/...`로 바꾼다. 탐색 루트 안의 상위 폴더에 있는 리소스도 표시되는지 확인한다.

VS Code Explorer는 **Open in Integrated Browser**로 HTML을 연다. SwiftTree는 기존 **Expand** 안에서 브라우저 화면과 원문을 전환하며 현재 탐색 또는 검색 루트 안의 리소스를 제공한다. [VS Code HTML 미리보기 구현](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/browserView/electron-browser/features/browserTabManagementFeatures.ts)

#### Windows 로컬과 SSH Linux의 대용량 파일

1. 1 MiB에서 1바이트 모자란 파일, 정확히 1 MiB인 파일, 1바이트 초과한 파일, 8 MiB 파일, 32 MiB 파일을 만든다. 파일명에 0을 채운 8자리 바이트 수를 쓴다(예 `01048577.txt`). 첫 줄에는 `TOP SIZE PROOF`와 바이트 크기를, 마지막 줄에는 `END SIZE PROOF`와 바이트 크기를 넣는다. 64 KiB 경계를 UTF-8 한글 문자 중간에 둔 파일도 준비한다.
2. 격리 Herdr에서 Files를 열고 각 파일을 클릭한다. 아래쪽의 파일명과 **Showing the start of the file**을 확인하고 `inline.png`로 저장한다. **Expand**를 눌러 중앙 뷰어의 첫 줄을 캡처한다. `Ctrl+End`로 끝에 가서 마지막 줄도 캡처한다. 아래 명령에서 `1048577`을 검증 파일의 바이트 크기로 바꾼다.
3. 32 MiB 파일의 끝 문구와 UTF-8 경계 문구를 `Ctrl+F`로 찾는다. 본문 선택과 클립보드 내용을 비교하고 타이핑이나 붙여넣기 뒤에도 같은 본문을 복사할 수 있는지 확인한다. 시작 전과 종료 후 원본 파일의 SHA-256도 비교한다.
4. 격리 프로필을 시작할 때 `SWIFTTREE_PREVIEW_TRACE`에 작업용 절대 경로를 지정한다. Files를 열기 전에 `prewarm/ready`를 확인한다. 창을 숨겼다가 열 때의 창 핸들, 호스트 PID, 브라우저 PID를 확인한다. 열기 전후에 Herdr의 네이티브 포커스를 확인하고, 격리 Herdr가 종료된 뒤 해당 호스트가 종료되는지 확인한다.

```powershell
uv run --isolated --python 3.13 --with pillow --with winrt-Windows.Media.Ocr --with winrt-Windows.Graphics.Imaging --with winrt-Windows.Storage --with winrt-Windows.Storage.Streams python -B tests/assert_herdr_large_preview.py 1048577 inline.png --expanded first.png --end last.png
```

SSH에서는 같은 크기의 자료를 격리된 원격 탐색 루트에 복사한 뒤 위 순서를 반복한다. 별도 SSH 연결에서 파일 lease로 A의 열기를 늦추고 아래쪽 **×**를 누른 뒤 B를 연다. 원격 연결이 끊겼을 때 오류를 캡처하고 다시 연결한 뒤 같은 경로를 열어 최신 내용을 확인한다. 이미 받은 첫 부분이 표시되는 동안 32 MiB 파일을 교체하거나 메타데이터가 그대로인 매핑 쓰기를 수행하고 파일 변경 안내를 캡처한다. 범위 사이에서 SSH 연결이 교체되면 기존 요청이 중단 상태로 끝나는지 확인한다.

#### 장문 첫 화면 시간

`scripts/preview_benchmark_fixture.py <folder> NTFS`와 `scripts/preview_benchmark_fixture.py <folder> SSH`로 8 MiB 원문과 280개 섹션의 Markdown을 각각 두 개씩 만든다. SSH 쪽 자료는 격리한 원격 디렉터리에 복사한다. Windows 밝은 테마와 디스플레이 배율 100%에서 격리 Herdr의 클라이언트 크기를 1600×1025로 맞춘다. Files에 검증 폴더만 열고 네 파일이 번호 순서로 표시되는지 확인한다.

각 파일을 한 번 열어 첫 본문, Markdown의 첫 다이어그램과 수식이 표시된 1290×804 확대 창을 Windows Graphics Capture로 저장한다. 캡처 이름은 `source-A.png`, `source-B.png`, `design-A.png`, `design-B.png`로 저장한다. 프로젝트의 `scripts/capture_baseline.py`에 확대 창 HWND와 `--seconds 1 --crop 0 0 1290 804`를 주면 기준 프레임을 캡처할 수 있다. 격리 Herdr를 시작하기 전에 네이티브 추적 경로 `SWIFTTREE_PREVIEW_TRACE`를 지정한다.

```powershell
uv run --isolated --python 3.13 --with opencv-python --with numpy --with windows-capture python -B scripts/preview_benchmark.py <Herdr-HWND> <output> <references> --profile <isolated-app-home> --trace <trace-file> --shape design --mode different --count 20
```

`--shape source`와 `--shape design` 각각에 대해 `--mode cold`, `different`, `reopen`을 실행한다. 원격 공간에서는 `--ssh`를 추가한다. 콜드 표본은 클릭 전에 격리 프로필의 확대 프로세스를 종료하고, 같은 WebView2 사용자 데이터로 프로세스를 다시 시작한다. 다른 파일은 두 파일을 교대로 열고, 다시 열기는 같은 파일을 반복한다. 스크립트는 시작한 프로세스 또는 준비된 프로세스가 실제로 사용됐는지 네이티브 추적으로 확인한다.

첫 본문은 파일마다 다른 본문 표식이 처음 보인 Windows Graphics Capture 프레임으로 판정한다. Markdown은 첫 다이어그램과 첫 블록 수식의 프레임도 따로 기록한다. `samples.json`에 실제 클릭 시각, 프레임 시각, 원시 표본과 p50·p95를 보관하고, SSH의 테스트 연결 RTT를 함께 기록한다. 첫 프레임의 파일명과 본문을 직접 연다. 문서 내 링크로 마지막 섹션으로 이동하고 필요한 만큼 스크롤해 마지막 다이어그램과 수식 및 원문 끝까지 확인한다.

## Windows 외부 변경 감시 검증

격리된 NTFS 합성 루트를 Git 저장소로 초기화하고 `Left`, `Right`, `Burst`를 만든다. 격리된 Herdr 프로세스를 시작하기 전에 쓰기 가능한 별도 절대 경로를 환경 변수 `SWIFTTREE_WINDOWS_TRACE`에 넣는다. 기록에서 `watch/ready`를 확인하고 실제 Files의 `Left`와 `Right`를 펼친다.

1. 앱 외부에서 생성, 삭제, 이름 변경을 각각 25회 실행한다. 성공 직후의 Windows 고해상도 카운터 값과 화면 변화가 처음 나타난 Windows Graphics Capture 프레임의 같은 시간축 값을 대조한다. 각 종류에서 95번째 백분위수는 순위법으로 계산하고 500ms 이내인지 확인한다. 이름 변경과 삭제에서는 이전 이름이 화면에서 사라진 것도 확인한다.
2. 열린 두 폴더를 65초 동안 그대로 두고 `list` 기록이 추가되거나 감시 연결이 다시 열리지 않는지 확인한다. Git 저장소에서도 감시·목록 갱신 경로에는 상태 배지 요청을 보내는 호출이 없는지 확인한다.
3. 한 열린 폴더의 파일을 다른 열린 폴더로 이동한다. 실제 패널에서 원래 행이 사라지고 대상 폴더에 행이 한 번만 나타나는지 확인한다.
4. 격리된 해당 감시 프로세스가 이벤트를 처리하지 못하는 짧은 구간에 닫힌 `Burst`로 긴 이름의 합성 파일을 대량 이동한다. 같은 구간에 열린 양쪽 폴더의 내용도 바꾼다. 감시를 재개한 후 `watch/overflow`와 함께 루트 및 펼친 폴더의 `list/recovery`를 확인한다. 패널이 그대로 펼쳐진 상태에서 독립적으로 열거한 목록과 표시 순서를 대조한다.

원시 프레임, 변경 성공 시각, 목록 기록, 설치 후보를 함께 보관한다. 목록 기록은 SwiftTree가 실행한 목록 작업을 세는 자료다. 화면이나 다른 프로세스의 파일 시스템 호출은 포함하지 않는다.

## SSH 외부 변경 감시 검증

격리된 Windows Herdr에 제품 후보를 설치하고 netem 20ms의 QEMU Linux를 연결한다. 합성 루트와 자식 `Left`, `Right`를 열어 처음 목록이 나온 것을 확인한다. 다른 SSH 연결을 써서 파일을 바꾸고 기준 목록을 읽는다.

1. 루트와 열린 두 폴더의 디렉터리 읽기를 Linux inotify로 관측한다. 각 경로를 한 번 열거해 관측 도구가 읽기를 감지하는지 확인한다. 안정된 상태로 30초 동안 목록 읽기 0회를 확인한다. 주기적 메타데이터 확인과 SSH 연결 유지 트래픽은 목록 열거와 구분한다.
2. 같은 창과 열린 폴더를 유지한 채 생성·삭제·이름 변경을 각 25회 수행한다. Windows에서 원격 작업의 요청 전과 성공 응답 후 QPC 시각을 기록해 작업 성공 범위를 얻는다. 결과가 처음 나타난 네이티브 프레임으로 각 p95의 상한을 구하고 1초 이하인지 확인한다. 이름 변경에는 이전 이름 소멸과 새 이름 출현이 모두 필요하다. [측정 방식](remote-watch-feasibility.md#같은-구성에서-유휴와-단일-변경-측정)
3. 외부에서 파일을 열린 폴더 사이로 이동한다. 기존 위치에서 사라지고 대상에 한 번만 표시되는지 확인한다.
4. 격리된 게스트에서 해당 합성 루트에 대한 SwiftTree의 원격 메타데이터 요청을 중단한 직후 열린 두 폴더를 변경한다. **Live updates unavailable**이 표시되는 프레임과 감시 복귀 후 프레임을 캡처한다. 별도로 읽은 게스트 목록과 복귀한 화면의 열린 폴더를 대조한다.

## Windows 파일 이름 검색 검증

1600×1025 격리 창에서 로컬 NTFS 탐색 루트의 Alpha와 Bravo 폴더에 각각 tree-rows.js를 둔다. 본문은 각각 ALPHA PREVIEW PROOF와 BRAVO PREVIEW PROOF다. 같은 루트의 build에는 ScopeBuild.txt를, .git에는 ScopeGit.txt를 둔다. 루트 밖 ScopeLink.txt(본문 EXTERNAL SCOPE LINK PROOF)가 든 폴더를 junction으로 연결한다. 두 번째 루트에는 ScopeAlternate.txt를 둔다.

SwiftTree를 설치한 뒤 원래 루트의 터미널을 포커스하고, PowerShell 7에서 검증 창 PID와 캡처 폴더를 windows-file-search.ps1에 넘긴다. AlternateRoot는 두 번째 루트의 절대 경로다. 테스트는 Win32 키·마우스 입력으로 Ctrl+P, 파일명 입력, 선택과 취소를 수행하고 Herdr 캡처와 터미널 출력으로 결과를 확인한다.

Git 검증은 -GitScope를 사용한다. 합성 Git 저장소의 sub/nested에 PolicyKeep.txt(본문 GIT KEEP PREVIEW PROOF), PolicyIgnored.txt, PolicyNested.txt를 둔다. 루트와 nested의 .gitignore로 각각 무시 대상을 지정한다. 루트에는 PolicyOutside.txt를 둔다. 저장소 루트에서 -GitScope -GitRepositoryRoot, sub에서는 -GitScope를 실행해 상대 범위와 미리보기 본문을 확인한다.

## Windows 파일 내용 검색 검증

1600×1025 격리 창에서 Windows가 `rg`를 실행할 수 있는 상태로 시작한다. 탐색 루트에 `Alpha/same.txt`(2행 `CONTENT[PROOF] ALPHA`, 1행 `alpha first line`)와 `Bravo/same.txt`(1행 `bravo start`, 3행 `CONTENT[PROOF] BRAVO`, 36행 `CONTENT[PROOF] DELTA`)를 둔다. `Anchor.txt`의 120행에는 `x=ANCHORPROOF;`를 둔다. 터미널을 포커스한 뒤 기존 검색 검증 스크립트에 검증 창 PID와 캡처 폴더를 넘기고 `-ContentSearch`와 `-ContentFocus`를 각각 실행한다. 클릭과 키보드로 서로 다른 파일·줄을 열고, Ctrl+P를 Esc로 취소한 뒤 파일 내용 입력에 타이핑이 계속되는지 확인한다.

`-ContentFilters`와 `-ContentKeys`에는 별도의 Git 탐색 루트를 사용한다. `Visible.txt`, `.MatchHidden.txt`, `.MatchHiddenIgnored.txt`, `GitIgnored.txt`, `Ignored.txt`, `RgIgnored.txt`, `.git/MatchGit.txt`에 `filterproof`를 둔다. 이름에 맞춰 `.gitignore`, `.ignore`, `.rgignore`에서 제외하며 숨김 무시 파일은 `.ignore`에 추가한다. 같은 본문이 들어 있는 루트 밖 `Outside.txt`를 디렉터리 junction으로 연결한다. `Binary.txt`에는 일치 줄을 먼저 두고 충분한 텍스트 뒤에 NUL을 넣어, ripgrep이 나중에 바이너리로 판정하는 경우까지 확인한다. 검색 옵션의 전후와 Ctrl+Shift+G·Ctrl+P의 입력 경로를 비교한다.

설치 후보에서 기본 키와 충돌 프로필을 각각 확인한다. 빈 검색, 결과 없음, 검색 중, 로컬 `rg` 미설치 상태는 다른 화면으로 확인한다. 검증 프로필의 PATH에서만 `rg`를 제거해 미설치 상태를 재현할 수 있다.

검색 루트와 복원은 같은 space에 두 다른 폴더의 터미널을 열고 별도 space에 필터 검증용 루트를 연 상태에서 `-ContentScope`로 검증한다. 첫 터미널의 `fixture` 폴더에 `Scope01.txt`부터 `Scope34.txt`와 `ScopeOriginal.txt`를 둔다. 모두 `scopeproof`를 포함하며 마지막 파일의 표식은 `originalfile`이다. 다른 pane의 시작 폴더는 두 번째 루트를 사용한다. `-AlternateRoot`의 `ScopeCd`는 그 pane에서 이동할 세 번째 폴더이고, `ScopeCdMatch.txt`에 `scopeproof cdfile`을 둔다. `-AlternateContentPane`과 `-OtherContentSpaceTerminal`에는 실제 터미널 주소를 넘긴다. 결과 끝으로 이동한 후 트리 전환, Files 다시 열기, space 전환을 각각 확인한다. 복귀한 캡처에서 선택과 주변 행을 검사하고, 다른 pane에서 원래 결과 열기, `cd`, **Search Current Folder** 순서로 원문·검색 루트·결과의 변화를 대조한다.

`-ContentSpaceRestore`는 space 복원만 확인한다. 첫 터미널은 `Anchor.txt`가 있는 루트, `-OtherContentSpaceTerminal`은 `Visible.txt`가 있는 필터 검증용 루트로 설정한다. 두 결과를 차례로 보고 첫 space로 돌아왔을 때 `Anchor.txt`가 복원되는지 기준 후보와 설치 후보에서 같은 동작으로 검사한다.

`-ContentDeep`은 별도 탐색 루트의 `ADeep.txt`와 `BDeep.md`를 사용한다. `ADeep.txt`는 첫 줄과 2,400개의 채움 줄로 처음 64 KiB를 지나도록 만든다. 마지막 채움 줄은 2,100,000개의 `q`를 넣어 긴 인접 줄을 검증한다. 그 아래에 `deep before`, 200자의 일반 텍스트가 앞에 붙은 `deepmatch TXTPROOF`, `deep after`를 세 줄에 둔다. `BDeep.md`에는 제목 `# Markdown source`, 앞뒤 문맥, `**deepmatch** MDPROOF`를 둔다. 표준 폭에서 결과를 빨리 교대로 열어 마지막 선택의 원문이 남는지 확인한 뒤 Files 패널을 최소 폭으로 줄인다. 원문 미리보기와 결과 목록의 캡처를 열어 줄 번호, Markdown 기호, 좁은 폭에서 잘려도 보이는 일치 구절을 확인한다.

`-ContentLargeOutput`은 별도 로컬 탐색 루트에서 실행한다. 20개 텍스트 파일에 각각 `bulkproof`와 약 4,000자의 채움을 포함한 200줄을 둔다. 같은 루트의 다른 텍스트 파일 20개에 각각 `manyproof`라는 짧은 줄을 400개 둔다. 첫 검색은 Herdr의 출력 바이트 한도를, 둘째 검색은 SwiftTree의 레코드 처리 한도를 넘긴다. 두 화면에 일부 결과 안내와 일치 결과가 함께 보이는지 확인한다.

단일 파일 검증에는 별도 `Solo.txt`에 `soloproof`와 약 2,200자의 채움을 포함한 4,200줄을 둔다. Windows와 SSH에서 일부 결과 안내 아래에 `Solo.txt`와 일치 줄이 표시되는지 확인한다.

## SSH Linux 파일 내용 검색 검증

`-ContentSshClickPreview`는 1970×1147 창에서 실행한다. 검증용 SSH 탐색 루트에 `ClickProof.txt`를 만들고 `before clicked match`, `remoteclickproof`, `after clicked match`를 차례로 한 줄씩 넣는다. 검색 결과 행을 클릭한 뒤 하단 원문에 앞뒤 줄과 일치 줄이 표시되는지 확인한다. 기본 프로필을 직접 검증할 때는 해당 프로필의 `HERDR_APP_HOME`과 창 PID를 명시하고, 테스트 전용 SSH space를 사용한다.

`-ContentSshLargeOutput`은 SSH 머신의 별도 탐색 루트에서 실행한다. 20개 텍스트 파일(`Bulk-`로 시작하는 이름)에 각각 `sshbulkproof`와 약 4,000자의 채움을 포함한 200줄을 두고 위의 `Solo.txt`도 준비한다. 두 검색에서 결과와 일부 결과 안내가 함께 보이고, 이어서 `zzz`를 검색하면 결과 없음이 표시되는지 확인한다.

실제 SSH Linux 머신에 `rg`를 설치하고 아래 자료를 세 개의 테스트 폴더에 준비한다. SSH space를 만들고 해당 터미널을 포커스한 채 `-ContentSsh`를 실행한다. `-OtherContentSpaceTerminal`에는 로컬의 `-ContentDeep` 자료를 연 터미널을, `-AlternateRoot`에는 원격의 합성 `alt` 폴더를 지정한다.

- 원격 `main` 폴더는 `/tmp/.herdr-swifttree-content-35-XXXXXX/main` 아래에 둔다. `Same.txt`에는 `remote same file`과 `scopeproof`가 있는 줄을 둔다. 로컬과 이름이 같은 `ADeep.txt`에는 64 KiB 이후에 `remote deep before`, `deepmatch REMOTETXT`, `remote deep after`를, `BDeep.md`에는 `# Remote Markdown`, `**deepmatch** REMOTEMD` 및 `remote after`를 둔다.
- `Visible.txt`, `.Hidden.txt`, `.HiddenIgnored.txt`, `GitIgnored.txt`, `Ignored.txt`, `RgIgnored.txt`, `.git/Secret.txt`에는 `filterproof`를 둔다. Git 초기화 후 이름에 맞춘 무시 규칙, NUL이 있는 바이너리, 루트 밖 `Outside.txt`를 가리키는 디렉터리 심볼릭 링크도 준비한다. 다른 검색 루트 `alt`의 `Alternate.txt`에는 `scopeproof`와 `alternate`를 넣는다.
- 지연 검증은 아래 파일 이름 검색 절차와 같은 호스트 키를 검증한 루프백 릴레이를 사용한다. 원격 `main/OldDelay.txt`와 로컬 `NewLocal.txt`에 각기 `delayproof`를 두고 릴레이 머신의 space에서 `-ContentSshDelay`를 실행한다. `-DelayControlDirectory`와 `-OtherContentSpaceTerminal`을 넘긴다. 원격 대기, 새 로컬 결과, 보류된 응답 전달 뒤 로컬 결과 유지, 원격 space 복귀를 확인한다.
- 같은 원격 space 안에서 최신 검색이 유지되는지는 `-ContentSshSuperseded`로 확인한다. 격리 SSH 테스트 계정의 `rg` 앞에 테스트용 실행기를 두어, `main`의 `delayproof` 실행에만 `waiting`을 쓰고 `release`가 생길 때까지 보류한다. 보류가 풀리면 실제 `rg`를 같은 인자로 실행하고 종료 직전에 `finished`를 쓴다. 표식 세 개가 있는 원격 테스트 루트를 `-AlternateRoot`로 넘긴다. 스크립트는 앞선 표식을 지우고 새 `scopeproof` 결과가 열린 뒤 기존 요청을 풀어 준다. 실행 후 테스트용 실행기를 제거한다.

격리된 원격 머신에서 `rg`를 실행할 수 없는 경우와 SSH 릴레이 연결이 끊긴 경우를 재현하고, 원격 일치 0건과 구별되는 머신명 및 원인 안내를 캡처한다. 테스트 중에 변경한 원격 실행 환경은 복원한다.

## SSH Linux 파일 이름 검색 검증

`Controller.ts`, `ControllerService.ts`, `Team-Controller.ts`, `icon.ts`가 있는 합성 루트에서 `con`을 입력한다. 시작 부분이 맞는 파일 두 개가 먼저 나타나고, 이어서 단어의 시작이 맞는 `Team-Controller.ts`와 `icon.ts`가 표시돼야 한다. `server/con`으로 상대 경로를 검색하고 동명 파일 중 서버 파일의 미리보기가 열리는지 확인한다. `abcdefg`가 `xabcdefg.ts`를 `X-a-bcdefg.ts`보다 먼저 표시하고, `bui`가 `xBuild-é.txt`를 `xbuild.txt`보다 먼저 표시하는지 확인한다. VS Code의 파일명 일치 우선순위와 단어 경계 보너스를 기준으로 적용한다. SwiftTree는 현재 탐색 루트의 파일명과 상대 경로로 정렬하고, 동일한 일치 유형 안에서 단어 경계 점수를 적용한다. [VS Code 일치 점수](https://github.com/microsoft/vscode/blob/main/src/vs/base/common/fuzzyScorer.ts#L157-L215) · [파일명 우선순위](https://github.com/microsoft/vscode/blob/main/src/vs/base/common/fuzzyScorer.ts#L467-L512)

대량의 합성 파일에서 SSH 목록을 받은 뒤 넓은 검색어를 입력한다. 검색 계산 중 더 구체적인 검색어로 바꿔 가장 최근 입력의 결과가 표시되는지 확인한다. 같은 자료에서 입력 처리 시간과 입력 완료부터 마지막 결과를 렌더링할 때까지의 시간을 구분해 기록한다.

VS Code Remote SSH는 원격 검색 엔진에서 `rg --files`를 실행하고 새 검색 캐시가 준비될 때까지 이전 캐시를 사용한다. SwiftTree도 서버에서 `rg --files`로 열거하고 같은 SSH 탐색 루트의 마지막 목록으로 먼저 검색한다. Herdr 상주 연결의 응답 크기 한도에 맞춰 NUL로 구분한 경로를 페이지로 전송한다. 기본 결과를 먼저 표시한 뒤, 같은 상주 연결에서 디렉터리 링크를 따라가지 않고 일반 파일 링크와 Git이 추적 중인 무시 항목을 확인한다. 서버의 ripgrep이 필요한 옵션을 지원하지 않으면 기존 GNU `find` 열거로 전환한다. [VS Code 원격 검색](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/api/node/extHostSearch.ts#L86-L103) · [VS Code 파일 열거와 링크 설정](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/services/search/node/ripgrepFileSearch.ts#L27-L78) · [VS Code 캐시 교체](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/search/common/cacheState.ts#L16-L81)

SSH Git 루트에 `ATarget/BatchNeedleProof.txt`와 `ZScope0001`부터 `ZScope0600`까지 하위 폴더를 둔다. `Ctrl+P`에 `batchneedleproof`를 입력해 첫 결과를 확인한다. 검색을 닫고 파일 이름을 바꾼 뒤, 다음 열거의 `split` 응답을 보류하고 같은 검색을 연다. 보류 중에는 이전 파일명이 표시되고, 보류를 풀면 새 파일명만 표시되어야 한다. 다른 탐색 루트로 바꿔 이전 결과가 섞이지 않는지 확인한다. 실행한 `rg --files` 횟수, `folder_read` 이벤트와 Windows 작업자의 Core 자식 프로세스 시작 이벤트를 함께 기록한다.

일반 파일, 파일 링크, Git이 추적하는 무시 파일에 공통 검색어를 넣는다. 파일 링크를 찾는 GNU `find -xtype f` 호출만 보류한 상태에서 `Ctrl+P`로 검색한다. 일반 파일은 보류 중에 나타나고 파일 링크와 추적 파일은 보류를 풀었을 때 추가돼야 한다. 진단 로그에서 `filename_scan/ok`와 `filename_supplement/started` 순서를 확인하고, 로그에 합성 경로나 검색어가 포함되지 않는지 확인한다.

캐시를 한 번 채운 뒤 보완 검색만 보류하고 같은 루트에서 파일 링크를 다시 검색한다. 보류 중에도 기존 링크가 보이고 `Esc`로 닫았다 다시 열었을 때도 링크가 보여야 한다. 보류를 풀어 해당 임시 목록이 정리되는지 확인한다. 별도 실행에서는 기본 목록의 정리만 보류하고 보완 결과와 `filename_search/ok`가 먼저 도착하는지 확인한다. 읽을 수 없는 하위 폴더만 있는 탐색 루트에서는 목록 읽기 실패 안내와 `filename_search/search-failed`를 확인한다.

권한 없는 하위 폴더와 읽을 수 있는 형제 파일, Git 인덱스에 추가한 뒤 무시 규칙을 적용한 파일, 일반 파일 링크와 디렉터리 링크를 둔다. 검색 결과에서 읽을 수 있는 파일과 추적 파일 및 일반 파일 링크를 확인하고 각 결과의 미리보기 본문을 대조한다. 디렉터리 링크 아래의 결과와 무시된 미추적 파일은 제외돼야 한다. 잘못된 UTF-8 바이트가 있는 이름과 실제 U+FFFD 문자가 들어 있는 이름을 같은 폴더에 두고, 올바른 이름만 검색에 나타나 해당 본문을 여는지 확인한다.

NTFS 검증과 같은 Alpha 및 Bravo 동명 파일 구조를 SSH Linux에 만든다. 본문 표식은 REMOTE FIRST PREVIEW PROOF와 REMOTE SECOND PREVIEW PROOF다. Git 저장소에 ScopeRemote.txt, .git 내부의 ScopeGit.txt, .gitignore가 무시하는 ScopeIgnored.txt, 외부 디렉터리 심볼릭 링크 아래의 ScopeLink.txt(본문 EXTERNAL SCOPE LINK PROOF)를 둔다. 연결된 Linux space에서 터미널을 포커스하고 windows-file-search.ps1을 -Remote로 실행한다.

지연 검증에는 루프백으로 내보낸 SSH 포트와 별도 Herdr 머신을 사용한다. ssh-delay-relay.py에 빈 제어 폴더와 SSH 포트를 넘긴다. 생성된 port 파일의 루프백 포트를 별도 머신의 SSH 접속 포트로 사용하고, 기존 게스트의 호스트 키를 검증한다. 지연용 SSH space가 활성화된 상태에서 windows-file-search.ps1에 -SwitchToSpace로 NTFS space ID, -DelayControlDirectory로 제어 폴더, -RelayObserverMachine으로 같은 게스트에 직접 연결한 관측용 Herdr 머신 이름을 넘긴다. NTFS 루트에는 본문이 LOCAL SCOPE PROOF인 build/ScopeBuild.txt가 있어야 한다. 테스트는 수신 패킷 보류, 원격 검색 중 표시, 같은 검색창에서 NTFS로 전환, 원격 목록 작성 확인, 패킷 재개와 목록 정리, NTFS 본문 확인을 순서대로 수행한다. 제어 표식을 매번 초기화하고 테스트가 실패해도 hold를 제거한다.

NTFS와 SSH Git 트리의 각 루트에 MeasureNeedleA.txt와 RefreshProof.txt를 두고, 64개 직계 폴더마다 160개 파일을 넣는다. 각 트리의 일반 파일은 총 10,242개다. 각 space에서 -Measure로 1600×1025 참조 캡처를 만든 뒤 scripts/file_search_benchmark.py에 창 HWND, 참조 폴더, 출력 폴더를 넘긴다. 이 스크립트는 기존 Windows Graphics Capture 경로로 세 번 반복해 Ctrl+P·검색어 입력부터 첫 일치 프레임까지와 열거 완료 후 검색어 수정부터 갱신 프레임까지의 QPC 수치를 기록한다. 입력 시퀀스 전송 시간이 포함되며 목표 지연으로 사용하지 않는다. 실제 측정은 samples.json과 판정한 프레임을 남긴다.

파일 이름 검색의 큰따옴표 검증은 합성 루트에 MainRS.txt(본문 EXACT QUOTE PROOF)와 RogueSkip.txt를 놓고 windows-file-search.ps1을 -QuotedMatch로 실행한다. rs에 두 파일이 나타나며 MainRS.txt가 먼저 와야 한다. "rs"에는 MainRS.txt만 나타나야 하고 Enter로 본문을 확인한다.

### 첫 폴더 조회와 상주 연결 재사용

`~/bridge-proof`에서 SSH 터미널을 열고 진단 기록을 켠다. Windows 프로세스 시작 이벤트 수집을 시작한 뒤 같은 격리 프로필로 Herdr를 다시 연다. 첫 폴더 목록과 하위 폴더를 확인하고, 외부 SSH에서 파일을 만들고 지워 트리가 갱신되는지 확인한다. 이어서 Ctrl+P 파일명 검색과 Ctrl+Shift+F 내용 검색으로 같은 합성 파일을 찾는다.

명령줄과 부모 PID를 대조해 SwiftTree의 `hc server status --json`은 0회, 작업자의 `hc connect`는 1회인지 확인한다. 이후 폴더 조회·감시·검색 동안 작업자가 새 `hc.exe`, `herdr-core.exe`, `ssh.exe`를 시작하지 않아야 한다. 진단 JSONL의 `core_connect.pid`는 상주 연결 프로세스의 PID와 대조한다. 작업자가 직접 실행한 자식의 부모 PID가 작업자와 일치해야 한다. `.cmd` 래퍼를 쓰면 작업자의 자식인 `cmd.exe`가 진단 PID이고, 실제 `hc connect`는 그 아래에 있다.

같은 격리 프로필의 `settings.json`에서 `core`에 인자를 전달하는 `.cmd` 래퍼의 절대 경로를 지정하고 다시 검사한다. 첫 조회·감시·두 검색을 확인한 뒤 작업자 아래의 `hc connect`만 종료한다. Herdr 창과 작업자 PID가 유지되고 새 상주 연결이 한 번 준비되어야 한다. 외부 SSH에서 만든 새 파일이 트리에 나타나고 파일명 및 내용 검색에서 반환되는지 확인한다. Windows 로컬 터미널로 바꾸고 Ctrl+Shift+F로 합성 파일의 본문을 찾는다.

첫 시작 지연을 검증할 때는 격리 프로필에 설치한 후보의 `connectWindowsService`에서 `start-directory`를 실행하기 직전에만 보류를 주입한다. SSH 터미널을 포커스하고 `herdr-app do layout.show --id panel`과 `herdr-app do layout.select --stack panel-body --child files`를 실행한다. 10초 이상 보류 중에는 **Loading folder…**가 표시되고, 보류를 풀면 목록이 열려야 한다. 별도 실행에서 같은 지점에 실패를 주입해 **Could not read folder**와 **Live updates unavailable**가 표시되고, 실패 조건을 풀면 조회와 감시가 복구되는지 확인한다. VS Code Explorer는 초기 트리 입력이 끝날 때까지 진행 상태를 유지하며, Remote 파일시스템 공급자는 원격 환경이 준비될 때까지 활성화를 기다린다. SwiftTree는 Herdr의 별도 Windows 작업자 준비도 첫 폴더 조회에 포함한다. [VS Code Explorer](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/files/browser/views/explorerView.ts#L825-L862) · [VS Code 원격 파일시스템](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/services/remote/common/remoteFileSystemProviderClient.ts#L17-L43)

이전 실행에서 남은 시작 기록은 격리 프로필의 `shared.json`에 만료되지 않은 `swifttree-directory-endpoint`의 `launchId`와 `until`을 넣어 재현한다. `swifttree-preview-warmup` 블록이 없는 복제 레이아웃에서 기록 만료 전에 자체 작업자로 첫 목록이 열려야 한다. 작업자 교체를 검증할 때는 warmup 블록이 있는 두 레이아웃을 준비한다. 첫 작업자를 보류한 상태에서 SSH 터미널의 Ctrl+P 검색창을 열고, 검색어를 입력한 채 `herdr-app do layout.switch --name <복제 레이아웃>`으로 전환한다. 새 작업자의 보류를 풀고 같은 검색창에서 결과를 확인한다. 이어서 SSH 파일명과 `rg` 내용 검색을 실행하고, 진단 이벤트의 연결 PID를 Windows 프로세스 시작 이벤트와 대조한다. 검증이 끝나면 보류와 합성 레이아웃을 제거하고 격리 프로필을 복원한다.

### 상주 SSH 연결의 검색 취소 및 감시 경합

격리 SSH 계정에 Git으로 초기화한 `~/bridge-proof`를 준비한다. `Alpha/BridgeWatchProof.txt`와 본문이 `LatestBridgeProof`인 `LatestProof.txt`를 둔다. 원격 터미널을 연 뒤 2378×1526 네이티브 캡처에서 오른쪽 Files 패널을 표시한다. 각 실행 전 `~/bridge-gates`의 표식과 `Alpha/PressureWatchProof.txt`를 초기화한다.

- `-SshBridgeRegression cleanup -SshBridgeMachine <머신>`에는 격리 계정의 `split` 실행기를 사용한다. 실행기는 실제 GNU split이 `/tmp/.herdr-swifttree-list-*/chunk-*`를 생성한 뒤 그 디렉터리의 절대 경로를 `~/bridge-gates/split-ready`에 기록하고 `release-split`을 기다린다. Ctrl+P를 Esc로 닫고 보류를 풀면 해당 디렉터리 전체가 사라져야 한다.
- `-SshBridgeRegression concurrency -SshBridgeMachine <머신>`에는 `holdneedle1`, `holdneedle2`, `holdneedle3` 인자가 들어온 `rg` 호출에만 적용되는 실행기를 사용한다. `~/bridge-gates/<검색어>`에 실행기의 PID를 쓰고 `release-rg`를 기다린 뒤 실제 `rg`에 인자를 전달한다. 세 검색이 실제로 시작된 뒤에도 열린 폴더에 만든 `PressureWatchProof.txt`가 나타나고, 세 번째 검색을 풀기 전에 입력한 `latestbridgeproof`가 결과를 표시해야 한다. 대체된 세 실행기의 PID도 모두 종료됐는지 확인한다.

Windows 프로세스 시작 이벤트를 수집할 때는 이미 상주 연결이 준비된 뒤 두 시나리오의 시작과 끝을 기록한다. 격리 Herdr 창 또는 SwiftTree 작업자에서 시작한 `hc.exe`, `herdr-core.exe`, `ssh.exe`를 확인한다. Herdr 기본 사이드바의 머신 목록 조회와 Herdr의 Git 브랜치 조회는 명령줄과 부모 PID로 식별한다. 검증 후 격리 계정의 실행기를 제거한다.

## SSH 진단 설정 검증

VS Code는 **Remote-SSH: Show Log**로 원격 연결 로그 채널을 연다. SwiftTree는 Files의 별도 설정창에서 기록을 켜고 지정된 진단 필드만 저장하거나 복사할 수 있게 한다. [VS Code Remote–SSH 진단](https://code.visualstudio.com/docs/remote/troubleshooting#reporting-issues)

3561×1825 격리 Windows Herdr 창에서 SSH 탐색 루트와 오른쪽 Files 패널을 표시한다. 새 프로필에서 일반 폴더 조회와 감시가 이뤄진 뒤 `swifttree-ssh-diagnostics.jsonl`이 아직 없는지 확인한다. Files 헤더 오른쪽 끝의 디버그 아이콘에 마우스를 올리면 **SSH Diagnostics** 툴팁이 표시돼야 한다. `-SshDiagnostics -SshDiagnosticsAction enable`로 아이콘을 눌러 **SSH Diagnostics**을 열고 기본 꺼짐 상태와 켜기 동작을 확인한다.

같은 프로필로 Herdr를 다시 연다. 격리 Debian 게스트의 합성 폴더에서 `find` 열거와 감시 셸의 `stat` 호출에 각각 실패를 주입한다. 두 오류가 표시되면 주입을 끝내고 새 파일을 만들어 목록과 감시가 복구되는지 확인한다. 같은 JSONL에서 `directory_worker`, `core_connect`, `folder_read`, `watch_sample`, `watch_state`가 시간순으로 기록되는지 확인한다. 합성 경로·머신 이름·파일 내용·오류 메시지에 넣은 표식이 로그에 남지 않아야 한다.

`-SshDiagnostics -SshDiagnosticsAction disable`로 다시 연 설정창의 켜짐 상태, 로그 복사, 기록 끄기를 확인한다. 이후 SSH에서 목록 조회와 감시가 실행돼도 로그 파일의 SHA-256이 유지되는지 확인한다.

로그 쓰기 중 끄기를 검증할 때는 이미 요청된 로컬 쓰기를 보류한다. **Stopping recording…**이 표시되고 새 이벤트가 차단되는지 확인한다. 쓰기를 풀면 **Recording off**이 표시되고, 이후 로그 파일이 바뀌지 않아야 한다. 연결 시각을 검증할 때는 새 Herdr 세션에서 첫 SSH 조회와 감시 응답을 보류한다. 응답을 푼 뒤 `core_connect`의 시각이 보류를 확인한 시각보다 늦지 않은지 확인하고, 같은 연결을 파일 이름 검색에서 사용해도 같은 준비 이벤트가 추가되지 않는지 확인한다.
