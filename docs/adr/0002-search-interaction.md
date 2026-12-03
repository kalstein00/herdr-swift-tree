# Windows와 Linux에서 VS Code 검색 동작을 기준으로 삼는다

SwiftTree의 파일 검색은 검색어 입력부터 결과 열기까지 VS Code의 동작을 기준으로 설계한다. 파일 이름 검색에서는 최근 파일을 먼저 선택할 수 있고 작업 폴더의 후보는 일치도순으로 정렬해 표시한다. 파일 내용 검색에서는 검색이 진행되는 동안 파일별 결과를 받아 먼저 도착한 일치를 열 수 있다. 두 검색 모두 검색어를 바꾸거나 키보드로 결과를 선택할 수 있으며, 결과를 열면 SwiftTree의 읽기 전용 미리보기로 연결한다. [VS Code 이름 검색](https://github.com/microsoft/vscode/blob/ba809cfe9ec1f8ce58c570ab569331bbbc1c740e/src/vs/workbench/contrib/search/browser/anythingQuickAccess.ts#L525-L625) · [VS Code 내용 검색](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/services/search/node/ripgrepTextSearchEngine.ts#L118-L153)

설계 대상은 Windows 로컬, Linux 로컬, SSH 원격 Linux다. Herdr App을 어느 운영체제에서 실행하든 같은 원격 검색 경험을 제공하기 위해 Windows 로컬, Linux 로컬, Windows에서 SSH Linux, Linux에서 SSH Linux의 네 조합에서 검색과 결과 열기를 검증한다.

## 최근 파일

빈 `Ctrl+P`에는 현재 탐색 루트의 최근 파일을 마지막으로 연 순서대로 표시한다. 트리, 이름 검색, 내용 검색 어디에서든 미리보기를 열면 기록한다. 후보 위로 선택만 옮겨서는 순서가 바뀌지 않는다. Herdr를 재시작하고 같은 머신의 같은 탐색 루트를 열면 기록을 복원한다. VS Code의 작업 영역별 기록에 대응하는 SwiftTree의 경계는 탐색 루트다. [VS Code 최근 파일 저장](https://github.com/microsoft/vscode/blob/ba809cfe9ec1f8ce58c570ab569331bbbc1c740e/src/vs/workbench/services/history/browser/historyService.ts#L1770-L1805)

## 검색 대상

이름 검색과 내용 검색은 기본적으로 무시·제외 규칙을 통과한 숨김 파일과 디렉터리 링크 아래 파일을 포함한다. 루트 밖 폴더도 탐색 루트 안의 링크를 통해 발견한 경로로 검색하고 열 수 있다. 현재 가지에서 순환 링크를 만나면 그 지점에서 하위 탐색을 멈춘다. Windows 디렉터리 junction에도 같은 기준을 적용한다.

## 내용 검색 결과의 표시 시점

검색 중 한 파일이 텍스트로 확인되면 해당 파일의 일치를 표시하고 선택할 수 있게 한다. 다른 파일의 검색은 계속된다. 파일 뒤쪽에서 바이너리로 판명되면 그 파일의 앞부분에서 발견한 일치도 표시하지 않는다. 따라서 큰 파일 하나만 검색할 때는 그 파일의 판정까지 첫 결과가 늦어질 수 있다.
