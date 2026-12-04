# herdr-swift-tree

[English](README.en.md)

SwiftTree는 Windows용 Herdr App에서 로컬 NTFS와 SSH Linux 폴더를 탐색하는 Files Mod입니다. 대형 폴더를 키보드로 탐색하고, 외부 파일 변경을 열린 목록에서 확인하고, 텍스트 파일을 읽기 전용으로 미리 볼 수 있습니다.

## 설치 및 업데이트

- **Windows**에서는 네이티브 Herdr App과 PowerShell이 필요합니다. Windows 11 x64, Herdr App 0.1.18, Herdr Core 0.1.22에서 검증했습니다. 설치 스크립트는 Windows의 .NET Framework C# 컴파일러를 사용해 도우미를 빌드하며, 도우미는 Windows의 ICU를 사용합니다. 확대 미리보기에는 Microsoft Edge WebView2 Runtime이 필요합니다. [Herdr App 다운로드](https://herdr.dev/download/) · [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)
- **SSH Linux**를 탐색하려면 먼저 Herdr에 원격 머신을 연결합니다. 원격 탐색에는 `sh`, GNU `find`, `stat`, `sleep`이 필요합니다. SSH 파일 미리보기는 GNU `dd`, `sha256sum`, procps의 `ps`와 Linux `/proc`을 사용합니다. SwiftTree 설치는 Windows에서 한 번 수행하면 됩니다. [Herdr 가이드](https://herdr.dev/guide/)

1. 최신 릴리즈에서 `SwiftTree-windows.zip`을 내려받고 압축을 풉니다. `Get-FileHash .\SwiftTree-windows.zip`의 SHA-256을 릴리즈 노트와 비교할 수 있습니다. [최신 릴리즈](https://github.com/kalstein00/herdr-swift-tree/releases/latest)
2. Herdr App을 열어 둔 상태에서, `scripts` 폴더가 보이는 위치에서 PowerShell로 아래 명령을 실행합니다.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\install-swifttree.ps1
```

설치 스크립트는 기본 레이아웃을 복제해 **Swifttree** 레이아웃을 만들고 선택합니다. 업데이트할 때는 새 ZIP을 풀고 같은 명령을 실행합니다. Herdr 실행 파일이나 프로필이 기본 경로 밖에 있으면 각각 `-HerdrApp`과 `-AppHome`으로 지정할 수 있습니다. 다운로드한 스크립트 실행이 차단되면 ZIP의 SHA-256을 확인하고, ZIP 속성에서 **차단 해제**를 선택한 뒤 다시 압축을 풉니다.

레이아웃 전환 중 Herdr의 응답이 늦어지면 설치 스크립트는 설치한 파일과 키 설정을 유지하고 활성 레이아웃을 다시 확인합니다. 전환을 확인할 수 없다는 경고가 나오면 Herdr 창이 응답할 때 `Ctrl+Shift+P`를 눌러 **Layout: Swifttree**를 선택합니다. 재설치할 필요는 없습니다.

### Linux 로컬 설치

Linux 데스크톱에서 Herdr App을 먼저 실행합니다. 저장소를 내려받거나 소스 ZIP을 푼 뒤 Git, ripgrep(`rg`), Python 3가 있는 환경에서 실행합니다.

```sh
python3 scripts/install-swifttree-linux.py
```

다른 실행 파일이나 프로필은 `--herdr-app`과 `--app-home`으로 지정합니다. **Swifttree** 레이아웃의 로컬 space에서 `Ctrl+P`로 파일을 이름으로 찾고 `Ctrl+Shift+F`로 내용 검색을 엽니다. 선택한 파일이나 일치 줄은 Files 패널 하단에 표시됩니다. 긴 파일의 시작 부분에서 아래로 스크롤하면 최대 64 KiB까지 이어서 읽을 수 있고, 내용 검색에서 선택한 일치는 파일 뒤쪽에 있어도 주변 줄을 표시합니다.

Linux용 Herdr에 SSH Linux 머신을 추가한 뒤 원격 space에서도 두 단축키를 사용할 수 있습니다. 원격 머신에는 Herdr Core와 `rg`가 필요합니다. 내용 검색을 시작한 뒤 터미널 폴더를 바꿔도 기존 결과는 처음 표시된 검색 루트에서 열립니다. 새 폴더를 대상으로 바꾸려면 **Search Current Folder**를 누릅니다.

### 설치 후 Files 버튼 확인

`SwiftTree is installed. Herdr reports that the Swifttree layout is active.`는 설치가 끝나고 Herdr가 **Swifttree** 레이아웃을 사용 중이라는 뜻입니다. 오른쪽 위 **Files** 버튼은 Herdr의 패널 설정을 따릅니다. 버튼이 보이지 않으면 재설치할 필요 없이 다음과 같이 켤 수 있습니다.

1. Herdr에서 `Ctrl+Shift+P`를 누르고 **Welcome**을 검색해 실행합니다.
2. **Next**로 **Choose your panels** 화면까지 이동합니다. 머신 추가를 건너뛰려면 **Not now**를 누릅니다.
3. **Files**를 켜고 **Next** → **Done**을 누릅니다. 아직 space가 없으면 마지막 화면에서 **Open a space**를 선택합니다.

오른쪽 위 **Files** 버튼을 누르면 SwiftTree 패널이 열리고, 다시 누르면 닫힙니다.

## 사용 방법

Windows 로컬 또는 SSH Linux의 space를 열고 상단의 **Files**를 누릅니다. SwiftTree는 활성 터미널의 현재 디렉터리를 표시합니다. 현재 디렉터리를 알 수 없으면 space에 지정된 폴더나 이전에 선택한 폴더를 사용합니다. 사용할 폴더가 없으면 **Open folder**에서 로컬 폴더를 선택하거나 SSH 머신의 절대 경로를 입력할 수 있습니다. 새 터미널은 Herdr의 기존 시작 경로를 따릅니다.

![Files 버튼 아래 펼쳐진 docs와 src 폴더](docs/screenshots/file-tree.png)

**Files**를 열고 폴더 이름을 클릭하면 하위 파일이 나타납니다.

- 폴더를 클릭하면 자식이 펼쳐집니다. 트리에 포커스가 있으면 `↑`와 `↓`로 행을 선택하고, `Home`과 `End`로 펼쳐진 트리의 첫 항목과 마지막 항목을 선택합니다. `→` 또는 `Enter`로 닫힌 폴더를 펼치고, `←`로 열린 폴더를 접거나 부모 행으로 이동합니다.
- 목록은 폴더 우선이며 같은 종류 안에서는 숫자를 고려한 이름순으로 표시됩니다. 터미널에서 `cd`를 실행하거나 다른 터미널 pane에 포커스를 옮기면 탐색 루트가 해당 디렉터리로 바뀝니다.
- 로컬 Windows 폴더의 열린 목록은 파일이나 폴더가 생성·삭제·이동되거나 이름이 바뀌면 자동으로 갱신됩니다. Windows 변경 알림이 유실되면 SwiftTree가 열린 목록을 다시 읽습니다. 정상적으로 감시 중일 때는 유휴 상태에서 목록을 재조회하지 않습니다.
- `Empty folder`, `Access denied`, `Folder no longer exists`는 각각 빈 폴더, 읽기 권한이 없는 폴더, 조회할 때 경로가 사라진 폴더를 뜻합니다. 접었다가 다시 펼치면 해당 폴더를 다시 읽습니다.

SSH Linux 폴더의 UTF-8 이름도 로컬 폴더와 같은 순서로 정렬됩니다.

SSH Linux에서도 열린 폴더의 생성·삭제·이동·이름 변경을 자동으로 반영합니다. 폴더를 처음 펼칠 때 목록과 감시 기준값을 함께 가져옵니다. 기존 Herdr 연결에서 `sh`, GNU `stat`, `sleep`으로 열린 폴더의 메타데이터를 확인하고 값이 바뀌면 목록을 갱신합니다. 심볼릭 링크가 들어 있는 폴더는 감시를 시작할 때 링크 대상의 종류를 다시 확인합니다. 감시가 일시적으로 중단되면 **Live updates unavailable**이 표시됩니다. 다시 감시할 수 있게 되면 열린 목록을 재확인합니다.

Herdr를 열고 SSH 폴더를 처음 읽을 때는 Windows 작업자가 준비될 때까지 **Loading folder…**가 표시됩니다. SSH 연결이 끊기면 **Disconnected · Showing last known contents** 메시지가 표시됩니다. 이미 읽은 목록은 계속 스크롤할 수 있고 열어 둔 미리보기도 유지됩니다. 아직 읽지 않은 폴더를 펼치면 **Available after reconnecting** 메시지가 표시됩니다. 다시 연결되면 열린 폴더를 실제로 읽고, 아직 존재하는 항목의 선택과 스크롤 위치를 유지합니다. [SSH 복구 검증](docs/verification/ssh-recovery.md)

![SSH 연결이 끊긴 동안 펼쳐진 Alpha에 Keep.txt가 표시된 Files 패널](docs/screenshots/ssh-disconnected.png)

연결이 끊긴 동안에도 펼쳐 둔 **Alpha**에서 마지막으로 읽은 **Keep.txt**를 볼 수 있습니다.

![SSH 재연결 후 Alpha에 Fresh.txt와 Keep.txt가 표시된 Files 패널](docs/screenshots/ssh-reconnected.png)

연결이 돌아오면 같은 폴더에 새 파일 **Fresh.txt**가 나타납니다.

Git checkout이나 Perforce sync가 진행되는 동안에도 스크롤과 방향키 탐색을 계속할 수 있습니다. 파일 변경은 열린 폴더에 반영됩니다. [대량 파일 변경 검증](docs/verification/vcs-bulk.md)

루트 밖 디렉터리를 가리키는 Windows junction이나 Linux 심볼릭 링크를 펼치면 대상의 파일과 변경을 볼 수 있습니다. 같은 디렉터리를 가리키는 두 링크는 각각 펼칠 수 있습니다. 현재 가지에서 이미 거친 디렉터리로 돌아가는 링크에는 **Circular link**가 표시되고 그 아래로 펼쳐지지 않습니다. [외부 링크 검증](docs/verification/external-links.md)

파일을 클릭하거나 선택한 파일에서 `Enter`를 누르면 트리 아래에 읽기 전용 미리보기가 열립니다. 미리보기의 **×**를 누르면 트리의 선택을 유지한 채 미리보기만 닫힙니다. 같은 파일을 다시 클릭하거나 `Enter`를 누르면 다시 열립니다. 방향키는 트리의 선택만 옮깁니다. 아래쪽에 파일의 첫 부분만 표시되면 **Showing the start of the file**이 나타납니다.

Windows Herdr에서는 Files 트리의 파일 행을 더블클릭해 확대 미리보기를 바로 열 수 있습니다. 원격 파일을 읽는 중이면 읽기가 끝난 뒤 열립니다. 확대 미리보기를 닫으면 선택한 파일과 아래쪽 미리보기로 돌아갑니다.

![garden.js의 하단 읽기 전용 미리보기와 Expand 버튼](docs/screenshots/inline-preview.png)

파일을 열면 하단에서 원문을 읽을 수 있고, **Expand**로 확대할 수 있습니다.

파일 미리보기 위의 가로 구분선을 위로 끌면 미리보기가 커지고 아래로 끌면 작아집니다. 마지막으로 조절한 높이 비율은 같은 Herdr 프로필의 작업 공간과 검색 결과에 공통으로 적용되며, 창 크기를 바꾸거나 Herdr를 재시작한 뒤에도 유지됩니다.

파일을 선택하면 하단 미리보기는 처음 최대 4 KiB를 읽습니다. 본문 끝에서 아래로 스크롤하면 최대 64 KiB까지 이어서 읽습니다. **Expand**를 누르면 현재 파일을 Herdr 창 중앙에서 첫 줄부터 볼 수 있습니다. Windows 로컬과 SSH Linux의 파일은 1 MiB를 넘어도 끝까지 읽을 수 있습니다. 원문 화면에서는 줄 번호와 지원되는 언어의 구문 강조가 적용되며, 본문을 선택하고 복사할 수 있습니다. `Ctrl+F`로 검색하고 `Ctrl+End`로 원문 끝으로 이동합니다. `Esc`나 중앙 창의 **×**로 닫으면 아래쪽에서 보던 위치로 돌아옵니다. 원격 연결이 복구되거나 읽는 동안 파일이 바뀌면 Files에서 다시 열어 현재 내용을 불러옵니다.

Windows 확대 미리보기는 열 때마다 Herdr의 현재 **Theme**을 읽고 Files 패널의 배경색과 글자색을 로딩 화면과 파일 읽기 오류에 적용합니다.

![줄 번호와 구문 강조가 표시된 garden.js 확대 미리보기](docs/screenshots/expanded-source.png)

확대 창에서는 줄 번호와 구문 강조를 보면서 원문을 읽을 수 있습니다.

확대 창의 원문에서 `Ctrl+G`를 누르고 줄 번호를 입력한 뒤 `Enter`를 누르면 해당 줄로 이동합니다. 번호는 1부터 시작하며 화면의 자동 줄바꿈과 관계없이 원문 줄을 셉니다. 아직 읽는 중인 줄은 준비되면 자동으로 표시됩니다. 파일 끝을 넘는 번호는 입력창의 범위를 보고 수정할 수 있습니다. `Esc`로 입력창만 닫을 수 있으며, 검색의 다음 일치는 `F3`로 이동합니다.

Markdown과 HTML의 **Document**에서도 `Ctrl+G`를 사용할 수 있습니다. 유효한 줄 번호를 확정하면 **Source**의 해당 줄로 이동합니다. `Esc`로 취소하면 읽던 문서 위치가 유지됩니다.

JavaScript, Python, C, C++ 파일을 확대하면 왼쪽의 함수 개요에 함수와 메서드가 원문 순서로 표시됩니다. 이름을 선택하면 현재 파일의 선언 줄로 이동합니다. C·C++ 헤더에서는 본문 없는 선언도 찾을 수 있습니다. C++에서는 생성자와 소멸자가 표시되고, 클래스 이름과 매개변수로 동명 메서드와 오버로드를 구분할 수 있습니다. 표시할 함수가 없으면 원문이 전체 너비를 사용합니다.

`.html`과 `.htm`의 **Expand**는 WebView2로 페이지를 렌더링하는 **Document** 보기를 엽니다. 인라인 CSS와 JavaScript, 현재 탐색 또는 검색 루트 안의 상대 경로 이미지·CSS·스크립트를 사용할 수 있습니다. **Source**에서 구문 강조가 적용된 HTML 원문을 보고 **Document**로 돌아올 수 있습니다. 페이지는 독립된 브라우저 프레임에서 실행되며 외부 주소로의 이동과 파일 다운로드는 제한됩니다. SSH 파일의 개별 리소스는 최대 16 MiB까지 읽습니다.

![렌더링된 garden.html과 Document 및 Source 버튼](docs/screenshots/expanded-html.png)

**Document**에서 페이지를 보고 **Source**를 선택해 HTML 원문을 확인합니다.

`.md`와 `.markdown` 파일은 확대 창의 **Document**에서 제목, 목록, 표, 코드 블록, 문서 내 링크, Mermaid와 수식을 표시합니다. **Source** 버튼을 누르면 같은 파일을 읽기 전용으로 볼 수 있습니다. 아래쪽 미리보기는 원문을 표시합니다.

![왼쪽 목차와 렌더링된 본문이 표시된 Markdown 확대 미리보기](docs/screenshots/expanded-markdown.png)

Markdown의 **Document**에서 왼쪽 목차의 제목을 선택하면 해당 부분으로 이동합니다.

왼쪽 목차에서 제목을 누르면 본문의 해당 위치로 이동합니다. 제목이 없는 문서와 **Source**는 창 너비 전체를 사용합니다.

본문을 스크롤하면 본문 상단을 마지막으로 지난 제목이 목차에서 강조됩니다. 강조된 제목이 목차 화면 밖에 있으면 보이는 데 필요한 만큼 목차가 이동합니다.

목차와 본문 사이의 세로 구분선을 드래그해 너비를 조절할 수 있습니다. 구분선에 포커스를 둔 상태에서는 왼쪽·오른쪽 방향키로도 조절할 수 있습니다. 너비는 같은 Herdr 프로필에서 다른 Markdown 파일을 열거나 앱을 다시 시작해도 유지됩니다. 창을 좁히면 본문 공간을 확보하도록 목차 폭이 줄고, 더 좁아지면 목차가 숨겨집니다. 창을 다시 넓히면 저장한 너비가 돌아옵니다.

긴 문서는 전체 참조를 해석한 뒤 첫 섹션을 표시합니다. Mermaid와 수식은 스크롤하거나 링크를 따라 해당 위치에 도달하면 표시됩니다. 확대 창은 Herdr가 미리 준비한 WebView2를 다시 사용합니다. [Windows·SSH 첫 화면 성능 검증](docs/verification/preview-performance.md)

## 파일 이름 검색

Windows 로컬과 SSH Linux space의 SwiftTree 레이아웃에서 Ctrl+P를 눌러 현재 탐색 루트의 파일을 이름으로 검색합니다. Files 패널이 닫혀 있거나 터미널에 포커스가 있어도 검색창이 열립니다. 검색 결과에는 접힌 폴더의 파일도 표시됩니다. 파일명 전체가 맞는 결과, 시작 부분이 맞는 결과, 연속해서 맞는 결과, 글자 사이가 떨어져 있어도 순서가 맞는 결과 순으로 표시합니다. 하이픈·점·대소문자로 구분된 단어의 시작에 더 높은 점수를 줍니다. 예를 들어 trows로 tree-rows.js를 찾습니다. "rs"처럼 큰따옴표로 감싸면 연속된 rs가 들어 있는 파일명을 찾습니다. 검색에 대소문자는 구분하지 않습니다.

![Ctrl+P 검색창의 garden 검색어와 파일 이름 및 상대 경로](docs/screenshots/filename-search.png)

`Ctrl+P`에서 `garden`을 입력하면 일치하는 파일과 각 파일의 상대 경로가 보입니다.

같은 이름의 파일은 옆에 표시된 상대 경로로 구별합니다. `server/con`처럼 입력하면 상대 경로로 범위를 좁힐 수 있습니다. 일치도가 높은 결과를 최대 512개까지 표시합니다. 위·아래 방향키와 Enter 또는 클릭으로 미리보기를 엽니다. Esc는 검색창을 닫고 이전 포커스로 돌아갑니다.

Ctrl+P의 빈 입력에는 같은 머신과 탐색 루트에서 최근에 연 파일이 최신순으로 표시됩니다. 트리, 이름 검색, 내용 검색에서 미리보기를 열면 기록에 추가되고, 방향키로 선택만 옮기면 순서는 그대로 유지됩니다. 목록을 준비하는 중에도 일부 이름을 입력해 최근 파일을 열 수 있습니다. 목록 준비가 끝나면 입력과 일치하는 후보가 관련도순으로 표시됩니다. 같은 Herdr 프로필을 다시 열면 루트별 기록을 복원합니다.

검색할 머신에 ripgrep 13 이상이 있으면 이름 검색과 내용 검색 모두 기본적으로 숨김 파일을 포함하고 `.gitignore`, `.ignore`, `.rgignore`를 적용합니다. `.git` 항목은 제외합니다. 디렉터리 심볼릭 링크와 Windows junction 아래 파일은 탐색 루트의 링크 경로로 찾아 엽니다. 현재 가지의 상위 디렉터리로 되돌아가는 지점에서 탐색을 멈춥니다. 같은 폴더를 가리키는 두 링크는 각각의 경로에서 검색할 수 있습니다.

`rg`가 없으면 운영체제의 디렉터리 목록으로 이름을 검색합니다. 이 경우 디렉터리 링크를 건너뛰며 Git이 설치되어 있으면 Git 무시 규칙을 적용합니다. SSH 서버의 GNU `split`으로 나눈 목록은 기존 연결을 통해 전송합니다. 같은 SSH 탐색 루트에서 Ctrl+P를 다시 열면 마지막으로 완료된 목록을 바로 검색합니다. 새로 찾은 파일은 추가하고 삭제·이름 변경은 새 목록이 완성되면 반영합니다. 목록은 Herdr를 실행하는 동안 메모리에 보관합니다.

## 파일 내용 검색

Windows 로컬 또는 SSH Linux space의 SwiftTree 레이아웃에서 Ctrl+Shift+F를 누르면 Files 패널의 **Search** 화면을 엽니다. 검색하는 머신에서 Herdr가 실행할 수 있는 ripgrep(`rg`)이 필요합니다. 검색어를 잠시 멈추거나 Enter로 제출하면 대소문자 구분 없이 입력한 문자열을 탐색 루트 아래에서 찾습니다. 결과는 파일별로 상대 경로, 줄 번호, 일치 구절을 표시합니다.

![soil 검색의 파일별 일치 줄과 하단의 선택 결과 미리보기](docs/screenshots/content-search.png)

`Ctrl+Shift+F`에서 `soil`을 찾고 일치 줄을 선택하면 하단에 해당 줄이 열립니다.

같은 검색창의 검색어를 바꾸면 진행 중인 이전 검색이 취소됩니다. 내용 검색 중에도 열린 폴더의 변경 감시가 계속됩니다.

위·아래 방향키와 Enter로 결과를 열거나 마우스로 클릭하면 Files 하단에서 읽기 전용 원문과 일치 구절을 확인할 수 있습니다. **Tree**로 돌아가 이전 탐색을 이어 갈 수 있습니다. **Include Hidden Files**를 끄면 숨김 항목을 건너뜁니다. 무시 규칙은 두 상태에서 모두 적용됩니다. 터미널 화면과 스크롤백 검색의 기본 키는 Ctrl+Shift+G입니다. 사용자 지정 키와 충돌하는 경우 설치 스크립트가 안내합니다.

로컬 및 SSH 내용 검색 중에 텍스트로 확인된 파일의 일치 줄을 먼저 열 수 있습니다. 후속 결과가 추가돼도 선택한 줄은 유지됩니다. 검색 출력 한도에 도달하면 부분 결과로 표시합니다.

**Showing partial results** 메시지가 나오면 검색어를 구체화하거나 **Search Current Folder** 버튼으로 범위를 좁혀 다시 검색할 수 있습니다.

검색 상자 아래에 검색 루트의 머신과 폴더가 표시됩니다. 첫 검색은 현재 탐색 루트에서 시작하며 이후 검색은 같은 검색 루트를 사용합니다. 터미널을 바꾸거나 `cd`해도 이전 결과는 원래 파일을 엽니다. 현재 탐색 루트에서 같은 검색어를 실행하려면 **Search Current Folder** 버튼을 누릅니다. Herdr 창이 열려 있는 동안 space마다 검색어, 결과, 선택 및 스크롤 위치를 유지합니다.

큰 파일에서 일치가 파일 앞부분을 지나면 하단에 **Around the matching line**을 표시합니다. Markdown 검색 결과는 문법 기호가 포함된 원문으로 열립니다.

## SSH 진단 로그

Files 패널 상단 오른쪽 끝의 디버그 아이콘을 누르면 **SSH Diagnostics**이 열립니다. 아이콘에 마우스를 올리면 **SSH Diagnostics** 툴팁이 나타납니다. 기록은 기본적으로 꺼져 있습니다. 시작 문제를 확인할 때는 **Start Recording**를 누르고 Herdr를 다시 연 뒤, 문제가 난 SSH 폴더를 엽니다. 재현이 끝나면 **Stop Recording**를 누릅니다. 진행 중인 로그 쓰기가 완료되기 전에는 **Stopping recording…**이 표시됩니다. 켜짐과 꺼짐은 Herdr를 다시 열어도 유지됩니다.

![SSH Diagnostics 대화상자의 Start Recording 및 Copy Log 버튼](docs/screenshots/ssh-diagnostics.png)

**Start Recording**으로 기록을 시작하고 **Copy Log**로 로그를 복사합니다.

Windows 작업자와 상주 `hc connect` 준비, 폴더 조회·변경 감시 실패와 복구를 한 타임라인에 남깁니다. `core_connect`는 연결을 준비한 작업자의 시각을 사용합니다. 파일명 검색의 전체 결과는 `filename_search`에 기록합니다. 기본 열거(`filename_scan`), 보완(`filename_supplement`), 대체 열거(`filename_fallback`), 추가 페이지 수신(`filename_page`), 임시 목록 정리(`filename_cleanup`)의 시작과 결과도 남깁니다. 정리 중에도 검색 결과를 표시합니다. 검색창을 닫아 중단한 요청은 `cancelled`로 기록합니다. 로그의 최근 512개 이벤트는 Herdr 프로필의 `swifttree-ssh-diagnostics.jsonl`에 저장됩니다. 설정창의 **Copy Log** 버튼으로 내용을 복사할 수 있습니다. 검색어, 파일·폴더 경로, 머신 이름, 파일 내용, 인증 정보는 기록에서 제외합니다.

## 기본 Files로 돌아가기

`Ctrl+Shift+P`에서 `layout`을 검색하고 **Layout: Herdr**를 선택합니다. 상단 **Files** 버튼으로 기본 패널을 열 수 있습니다. 다시 SwiftTree를 사용하려면 **Layout: Swifttree**를 선택합니다.

## 검증 및 라이선스

- Windows NTFS와 QEMU의 SSH Linux/ext4에서 설치본을 검증했습니다. 설치·업데이트·복귀, 대형 폴더, 파일 변경 반영, SSH 재연결 결과를 확인할 수 있습니다. [릴리즈 검증 기록](docs/verification/release-candidate.md) · [Windows UI 검증 절차](docs/verification/windows-native-ui.md)
- SwiftTree는 MIT 라이선스로 배포합니다. [라이선스](LICENSE)
