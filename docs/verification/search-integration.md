# 검색 통합 설치본 검증

[#52](https://github.com/kalstein00/herdr-swift-tree/issues/52)의 대상 소스는 `54153a804160758a75a383ac7c9a19ff5d3e3cb8`이다. Windows와 Linux 모두 Herdr App 0.1.18 및 Core 0.1.22에서 각 OS용 설치 절차를 실행했다. Windows는 Windows 11 빌드 26100과 NTFS를, Linux 클라이언트와 SSH 대상은 Debian 13을 사용했다. Linux 설치에 사용한 소스 아카이브의 SHA-256은 `4c9088aa12aeb774e996e2a3792fd199ae5cf9f441ce87c23a88584b97cee791`이다.

## 검증 데이터와 입력 순서

- 탐색 루트에 환경별 본문 표식이 있는 `Alpha/Proof52.txt`와 `Bravo/Proof52.txt`를 준비한다. 두 파일을 열고 같은 프로필에서 앱을 재시작한다. 파일명 수집을 보류하고 `Ctrl+P`를 눌러 최근 파일 순서를 확인한다. `proof52`를 입력하고 Enter로 파일을 연다. 별도 탐색 루트에서 빈 검색 입력의 최근 파일 목록을 확인한다.
- `ZFirst.txt`의 12번째 줄을 먼저 내보내고 후속 파일 `ASecond.txt`를 보류한다. `Ctrl+Shift+F`에서 `st52needle`을 입력하고 최초 결과의 읽기 전용 미리보기를 연다. 후속 파일을 해제한 뒤 선택이 유지되는지 확인한다. 별도 실행에서는 보류 중 검색어를 `replacement52`로 교체한다. 두 검색은 실제 ripgrep을 사용하며 보류와 실행 실패는 시험용 래퍼에서 제어한다.
- `scope52`로 허용된 숨김 파일과 외부 대상의 두 별칭, 순환 링크의 정상 형제 항목을 확인한다. 무시 파일과 링크, `.git` 하위, 순환을 거쳐 중복되는 경로는 제외돼야 한다. `BBinary.txt`에는 일치 줄 뒤에 NUL을 둔다. 빈 입력, `nohit52`, 3,600개 일치를 만드는 `limit52`, ripgrep이 실패하는 `error52`의 상태를 확인한다.

## Windows 로컬 및 Windows → SSH Linux

두 환경에서 같은 후보를 재시작한 뒤 최근 기록은 `ZFirst.txt`, Bravo, Alpha 순서였다. 보류 상태에서 Bravo를 열어 환경별 본문을 확인했다. 별도 루트에서는 이전 최근 파일이 나타나지 않았다. 내용 검색에서는 후속 파일을 해제하기 전에 `ZFirst.txt:12`의 일치가 선택되고 해당 줄이 미리보기에서 강조됐다. 후속 파일이 앞에 추가된 뒤에도 열린 줄과 선택이 유지됐다. 늦은 NUL이 있는 파일은 보류 중과 해제 후 모두 나타나지 않았다. 검색어 교체 뒤에는 새 검색어의 결과만 남았다.

파일명과 내용 검색에서 허용된 숨김 파일, 두 링크의 경로와 정상 형제 항목을 확인했다. 각 환경에서 링크 경유 파일을 열어 링크 대상의 환경별 본문을 확인했다. 빈 입력, 일치 없음, 부분 결과와 실행 실패는 각각 다르게 표시됐다.

Windows → SSH에서 터미널을 `/home/debian/st52/alternate`로 이동한 뒤에도 내용 검색 범위는 기존 `/home/debian/st52/fixture`였고 원격 본문 표식이 열렸다. 시험 SSH 전송 프로세스만 종료했으며 전송 PID가 79576에서 3788로 바뀌었다. 재연결 뒤에는 원래 원격 루트의 새 결과가 표시됐다.

## Linux 로컬 및 Linux → SSH Linux

Linux 로컬에서 앱 재시작 뒤 최근 파일의 Bravo, Alpha 순서가 복원됐다. 목록 보류 중 최근 파일에서 `ZFirst.txt`를 선택했다. 해제 전에 읽기 전용 제목과 본문이 표시됐고, 해제 뒤에도 같은 파일이 열린 상태였다. 별도 탐색 루트의 빈 파일명 검색에는 최근 파일이 나타나지 않았다. 후속 내용 검색이 보류된 동안 `ZFirst.txt:12`를 선택하고 읽기 전용 미리보기에서 `LINUX FIRST TWELVE` 본문과 줄 강조를 확인했다. 해제 후에는 `ASecond.txt`가 추가됐고, `ZFirst.txt:12`의 선택과 본문 강조가 유지됐다. 늦은 NUL이 있는 파일은 목록에 나타나지 않았다. 내용 검색에서 숨김 파일, 외부 링크 별칭 두 개와 정상 형제 파일을 확인했다. 일치 없음과 준비된 실행 실패를 실제 창에서 구분했다. `limit52`가 검색 중일 때 검색어를 `replacement52`로 바꿨고, `ASecond.txt:2`의 `LINUX REPLACEMENT`만 표시됐다. 두 화면은 `st52-reactive-local-confirm-old.png`와 `st52-reactive-local-replaced-now.png`에 있다.

Linux → SSH에서 숨김 파일, 링크 별칭 두 개, 정상 형제 항목과 링크를 통해 연 원격 본문을 확인했다. SSH 전용 프로필에서도 후속 내용 검색이 보류된 동안 `ZFirst.txt:12`를 선택하고 읽기 전용 미리보기에서 `REMOTE FIRST TWELVE` 본문과 줄 강조를 확인했다. 후속 결과가 추가됐을 때 같은 줄이 강조된 상태였고 늦은 NUL이 있는 파일은 표시되지 않았다. 앱 재시작 뒤의 최근 파일은 Alpha, `ASecond.txt`, 외부 링크 순이었다. 별도 실행에서 목록 보류가 시작된 뒤 Enter를 눌러 최근 항목 `ASecond.txt`를 열었다. 목록 보류를 해제하기 전에 원격 본문의 `REMOTE SECOND`와 `REMOTE REPLACEMENT`가 표시됐다. 별도 탐색 루트의 빈 파일명 검색에는 최근 파일이 나타나지 않았다. 단절 후 시험 SSH 전송 PID가 32319에서 211214로 바뀌었고, 새 검색어의 원격 결과가 표시됐다. 이후 터미널 프롬프트는 `~/st52/alternate`를 가리켰으며 검색 범위는 `/home/debian/st52/fixture`에 남아 있었다. 같은 화면에서 원격 결과를 열어 2번째 줄에 `REMOTE REPLACEMENT`가 들어 있는 읽기 전용 본문을 확인했다.

## 자동 검사

최종 코드 후보에서 `tests` 아래 Node 테스트 파일 14개의 테스트 67개가 모두 통과했다. 전체 실행 로그는 `st52-full-node.log`에 있고, 검색 관련 테스트 50개의 별도 로그는 `st52-combined-node.log`에 있다.

별도 진단에서는 후보의 원격 내용 검색 리더를 실제 Linux Herdr Core의 SSH 실행 경계와 연결했다. `nohit52`는 빈 결과와 `partial: false`를 반환했다. `limit52`는 27페이지를 읽어 `Limit.txt`의 부분 결과 2,999개를 반환했다. 로그는 `st52-remote-live-transport.log`에 있다. 네이티브 창의 상태와 선택은 아래 캡처에서 확인했다.

```sh
node --test tests/content-search.test.mjs tests/directory-access.test.mjs tests/file-search-view.test.mjs tests/filename-ranking.test.mjs tests/linux-directory.test.mjs tests/linux-file-search.test.mjs tests/linux-ssh-search.test.mjs tests/recent-files.test.mjs tests/windows-directory.test.mjs tests/windows-install.test.mjs
```

## 캡처

검증 자료는 시험 호스트의 `%LOCALAPPDATA%/SwiftTree-verification/46-52`에 보관했다. Windows 캡처는 그 아래 `st48-windows`에 있다.

| 환경 | 최근 파일 | 보류 및 해제 | 범위와 복구 |
| --- | --- | --- | --- |
| Windows 로컬 | `st52-win-restored-blank.png`, `st52-win-recent-open.png` | `st52-win-content-hold.png`, `st52-win-content-release.png` | `st52-win-name-scope.png`, `st52-win-name-link-body.png`, `st52-win-scope52.png` |
| Windows → SSH Linux | `st52-winssh-restored-blank.png`, `st52-winssh-recent-open.png` | `st52-winssh-content-hold.png`, `st52-winssh-content-release.png` | `st52-winssh-name-scope.png`, `st52-winssh-name-link-body.png`, `st52-winssh-scope52.png`, `st52-winssh-pinned.png`, `st52-winssh-reconnect-final.png` |
| Linux 로컬 | `st52-linuxlocal-restored.png`, `st52-local-render2-recent-12.png`, `st52-local-render2-recent-settled.png`, `st52-local-alt-settled.png` | `st52-local-render2-held-12.png`, `st52-local-render2-held-settled.png` | `st52-linuxlocal-filename-scope.png`, `st52-linuxlocal-filename-body.png`, `st52-linuxlocal-settled-scope52.png`, `st52-local-reactive-empty.png`, `st52-linuxlocal-settled-nohit52.png`, `st52-linuxlocal-error52.png`, `st52-linuxlocal-partial-verified.png` |
| Linux → SSH Linux | `st52-ssh-blank-history-opened1.png`, `st52-ssh-history-body-10.png`, `st52-ssh-alt-settled.png` | `st52-render2-held-12.png`, `st52-render2-held-settled.png` | `st52-linuxssh-name-scope.png`, `st52-linuxssh-name-link.png`, `st52-linuxssh-verified-scope.png`, `st52-linuxssh-disconnected.png`, `st52-linuxssh-pinned-body.png`, `st52-ssh-empty-field-verified.png`, `st52-ssh-nohit-smaller.png`, `st52-ssh-long-error52.png`, `st52-ssh-partial-candidate.png` |

Windows 로컬의 상태는 `st52-win-empty.png`, `st52-win-nohit52.png`, `st52-win-limit52.png`, `st52-win-error52.png`에 기록했다. Windows → SSH의 상태는 `st52-winssh-empty.png`, `st52-winssh-nohit52.png`, `st52-winssh-limit-final-3.png`, `st52-winssh-error52.png`에 기록했다. 교체와 별도 루트 캡처는 각 환경의 `-replacement.png`와 `-other-root.png`다.

## 보류 단계 시각

Linux 로컬 최근 파일 재시험에서는 1796265575.007초에 목록 수집이 보류됐다. 1796265577.186초에 Enter 입력을 마쳤고, 1796265595.555초까지 찍은 `st52-local-render2-recent-12.png`에 읽기 전용 본문이 표시됐다. 보류는 1796265597.899초에 해제했다.

Linux 로컬과 Linux → SSH에서 `limit52`를 실행해 `Output limit reached · Showing partial results` 문구와 `Limit.txt` 일치 목록을 확인했다. Linux → SSH에서 `nohit52`는 `No matches found`를 표시했다. 일부 실행에서 Linux Herdr 창의 명령 응답이 시간 초과됐다. 별도 계측에서 검색 페이지 사이의 대기는 20~49초까지 늘어났다.

Linux → SSH 최근 파일 재시험에서는 목록 보류가 1796263723.866초에 시작됐다. 1796263725.871초에 Enter를 눌렀고, 1796263743.012초에 읽기 전용 미리보기의 두 원격 표식을 캡처했다. 보류 해제 명령은 1796263756.889초 이후에 실행했다.

별도의 Linux → SSH 검색어 교체 시험에서는 1796264442.792초에 후속 결과를 보류했다. 1796264447.840초에 `replacement52`를 입력했고 1796264448.553초에도 이전 결과는 보류 상태였다. 1796264455.859초에 보류를 해제했다. 그 뒤 이전 검색의 행 없이 `ASecond.txt:2`의 `REMOTE REPLACEMENT`만 표시됐다. `st52-ssh-replace-exact-held.png`와 `st52-ssh-replace-exact-settled.png`를 확인했다.

최종 Linux → SSH 재시험에서는 같은 Herdr 설치본을 850×620 창과 소프트웨어 렌더러 스레드 2개로 실행했다. 후속 결과 보류가 1796265301.893초에 시작됐고 1796265307.968초에 첫 일치의 Enter 입력을 마쳤다. 1796265327.197초까지 찍은 `st52-render2-held-12.png`에는 첫 결과 `ZFirst.txt:12`의 선택과 읽기 전용 본문 `REMOTE FIRST TWELVE`가 강조된 상태로 표시됐다. 보류는 1796265330.437초에 해제됐다. `st52-render2-held-settled.png`에서는 `ASecond.txt`가 추가된 뒤에도 같은 줄과 본문이 유지됐다.

같은 창 설정으로 다시 실행한 Linux 로컬 시험에서는 1796265500.643초에 후속 결과를 보류하고 1796265504.079초에 Enter 입력을 마쳤다. 1796265522.846초까지 찍은 `st52-local-render2-held-12.png`는 선택된 12번째 줄과 읽기 전용 `LINUX FIRST TWELVE` 본문을 함께 보여 준다. 보류는 1796265527.177초에 해제됐다. `st52-local-render2-held-settled.png`에는 후속 결과와 유지된 선택이 함께 표시된다.

별도의 Linux 로컬 검색어 교체 시험에서 후속 결과의 보류 표식은 1796265751.380초에 기록됐다. 1796265754.496초에 새 검색어를 입력했고 1796265754.517초에도 이전 생산자는 보류 중이었다. 1796265754.929초에 보류를 해제한 뒤 결과 목록에는 ASecond.txt:2의 LINUX REPLACEMENT만 표시됐다. st52-local-replace-latched-settled.png에서 확인했다.
