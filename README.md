# RepoVault — Google Drive 단일 저장소 Git 자동 백업·복원

GitHub(공개 + **private**) 및 일반 Git 원격 저장소를 **매일 자동으로 Google Drive(`My Drive/Git`)에 백업**하고,
다른 PC에서 **Google Drive만으로 복원**하는 Windows/macOS 데스크톱 애플리케이션입니다.

- 영구 백업 위치는 **Google Drive 하나뿐** (로컬은 작업 중 임시 공간만 사용, 업로드·검증 후 자동 삭제)
- **GitHub에서 저장소/브랜치/태그를 삭제하거나 강제 푸시해도 Drive에는 과거 상태가 남습니다**
- GUI를 꺼도 OS 스케줄러(macOS LaunchAgent / Windows 작업 스케줄러)가 매일 백업
- **PC가 꺼져 있어도 GitHub Actions(클라우드 러너)가 매일 백업** — [docs/CLOUD_RUNNER.md](docs/CLOUD_RUNNER.md)
- Google OAuth Desktop + PKCE(S256), 최소 권한 `drive.file`, 토큰은 Keychain/Credential Manager에만 저장

```text
GitHub / GitLab / Git Remote
   → 임시 bare repo → ls-remote 변경 감지 → 삭제/강제변경 Ref 보호
   → git bundle + LFS tar.zst + refs.json + checksums.sha256
   → Google Drive Resumable Upload → size + SHA-256 검증 → manifest.json(completed) 게시
   → 인덱스 병합 갱신 → 로컬 임시 공간 정리
```

## 빠른 시작
```bash
npm install && npm run build
node dist/cli/main.js setup google --client-json ~/Downloads/client_secret_XXXX.json   # Google Cloud Console에서 받은 Desktop 앱 JSON
node dist/cli/main.js auth login            # 브라우저 인증 → My Drive/Git 생성
node dist/cli/main.js repos list            # GitHub 저장소(private 포함) 자동 탐색
node dist/cli/main.js backup                # 지금 백업
node dist/cli/main.js schedule install --time 03:00   # 매일 자동 백업 등록
npm start                                   # 데스크톱 앱(GUI)
```
Google Cloud Console 설정은 [docs/GOOGLE_DRIVE_SETUP.md](docs/GOOGLE_DRIVE_SETUP.md)를 따라 주세요.
**동의 화면을 `In production`으로 게시하지 않으면 Refresh Token이 7일 후 만료되어 자동 백업이 멈춥니다.**

## 주요 명령
| 명령 | 설명 |
|---|---|
| `status` | Drive 연결/스케줄/마지막 작업/업로드 대기 요약 |
| `backup [--repo id] [--force]` | 지금 백업 (변경 없는 저장소는 자동 생략) |
| `history [--repo id]` | 스냅샷 기록 |
| `restore <repoId> --dest <빈 폴더> [--snapshot id] [--ref ...]` | Drive 단독 복원 |
| `verify <repoId>` | Drive에서 내려받아 실제 복원 테스트 |
| `drive status \| resync \| rebuild` | 용량, 인덱스 재동기화/재구축 |
| `repos add <url>` / `repos exclude <id>` | 수동 Remote 등록 / 백업 제외 |
| `schedule install \| uninstall \| status` | 자동 백업 |
| `pending list` | 아직 Drive에 올라가지 않은 임시 데이터 |
| `hq set --url <HQ> \| status \| test \| clear` | AutoMateHQ에 백업 결과 보고(Heartbeat 키는 stdin → Keychain) |
| `migrate-legacy <path>` | 기존 로컬 bare 백업 → Drive 이전 |

## 문서
- [아키텍처](docs/ARCHITECTURE.md) · [Cloud-Only 정책 / Drive 구조](docs/CLOUD_ONLY_BACKUP.md)
- [PC가 꺼져 있어도 백업 (클라우드 러너)](docs/CLOUD_RUNNER.md)
- [Google Cloud Console 설정](docs/GOOGLE_DRIVE_SETUP.md) · [설치/사용/마이그레이션](docs/INSTALL_GUIDE.md)
- [복원 가이드](docs/RESTORE_GUIDE.md) · [문제 해결](docs/TROUBLESHOOTING.md)

## 프로젝트 구조
```text
src/core/      엔진 (git · cloud · providers · agent · scheduler · database · security)
src/cli/       CLI + 백그라운드 에이전트 진입점 (--run-backup-agent)
src/electron/  Electron 메인/프리로드 (GUI 프로세스와 엔진 분리)
src/frontend/  React UI: Dashboard / Repositories / CloudHistory / CloudRestore / DriveManager / Settings
tests/         git · cloud · upload · restore · scheduler · integration (Mock Drive v3 서버)
docs/  scripts/
```

## 테스트
```bash
npm test
```
실제 Google 계정 없이 **Mock Google Drive v3 HTTP 서버**와 임시 bare 저장소로 검증합니다 (현재 **62개 통과**).

| 영역 | 검증 시나리오 |
|---|---|
| Git 백업 | 최초 백업, 변경 없음 생략, 새 커밋/브랜치 감지, **브랜치 삭제 후 과거 커밋 보존**, **강제 푸시 + gc 후 이전 커밋 복구**, 태그 추가/삭제, 원격 삭제 시 Drive 백업 유지, 빈 저장소, Submodule 메타데이터, 백업 후 임시 공간 비어 있음 |
| Upload | 멀티 청크 Resumable, 응답 유실 후 상태조회·재개, 세션 만료 → 새 세션, 앱 재시작 후 저장 세션으로 재개, 중복 업로드 방지, SHA-256 불일치·스테이징 손상 탐지, sha256 미제공 시 재다운로드 검증, 401 토큰 갱신, 429/5xx 백오프, 용량 부족 |
| OAuth | PKCE S256, drive.file/offline 인증 URL, loopback 코드 수신·state 검증, Refresh Token 저장 위치, invalid_grant → 재인증 |
| Drive 구조 | `My Drive/Git` 표준 구조 생성, 새 PC에서 동일 폴더 탐색, 루트 중복 시 자동 병합 금지, 삭제된 폴더 ID 재검색, **두 기기 동시 인덱스 갱신 무손실** |
| 복원 | **로컬 데이터·원격 모두 없는 새 PC에서 Drive만으로 복원** (브랜치/태그/커밋 해시 일치), 특정 브랜치만, 비어있지 않은 폴더 거부, 손상 Bundle 중단, 인덱스 유실 시 manifest로 재구축 |
| 통합 | 에이전트 전체 실행 후 임시 데이터 0, 로그/장치정보 Drive 보관, 업로드 실패 시 Pending 유지→재시도 후 정리, 용량 부족 안전 중단, SQLite 삭제 후 재구축, 중복 실행 락 |

## 남은 제한 사항
- **기술 스택**: 프롬프트 권장안(Tauri 2 + Rust) 대신 **Electron + TypeScript** — 개발 PC에 Rust가 없고 설치가 허용되지 않아 사용자 결정으로 변경. 모듈 경계는 권장 구조와 동일.
- **Windows**: Credential Manager·작업 스케줄러 코드는 구현됐지만 이 저장소의 테스트는 macOS에서만 실행됨 (XML 생성은 단위 테스트). Windows 실기기 검증 필요.
- **Git LFS**: 이 PC에 git-lfs 미설치 → LFS 사용 저장소는 `lfs_status=tool_missing`으로 표시(Git 커밋은 정상 백업). LFS 아카이브/복원 경로는 실기기 E2E 미검증.
- **Incremental Snapshot**: 프롬프트 지침대로 Full Snapshot 우선 구현, Incremental은 미구현(기본 OFF 항목).
- **클라이언트 측 암호화**(선택 기능) 미구현.
- 설치 패키지(DMG/NSIS) 빌드 스크립트는 구성했으나 코드 서명·공증은 미적용.

---

## 작업 내역

### 2026-11-22 — v0.1.0 최초 구현
- 프로젝트 구조 구성 (core / cli / electron / frontend / tests / docs / scripts)
- **Core 엔진**: GitEngine(비대화형·토큰 헤더 주입), ls-remote 변경 감지, Full Snapshot(Ref 보호 네임스페이스 `refs/repovault/preserved/*`, 필요 시 이전 Drive bundle에서 과거 객체 복구), bundle verify + fsck + 업로드 전 로컬 복원 테스트, LFS(tar.zst) / Submodule 메타데이터
- **Google Drive 계층**: OAuth Desktop(PKCE S256·loopback·state·refresh·재인증), Drive v3 클라이언트(401 갱신·429/5xx 백오프), ID 기반 폴더 관리(루트 중복 감지), Resumable Upload(세션 재개·만료 처리·중복 방지·SHA-256 검증), 용량 사전 검사, 인덱스 병합·재조회 검증·manifest 기반 재구축
- **백그라운드 에이전트**: 중복 실행 락, 미전송 데이터 우선 재시도, 원격 목록 변경 처리(삭제 ≠ 오류), 작업 로그·장치 정보 Drive 보관, 누락 실행 보충 판정
- **스케줄러**: macOS LaunchAgent(매일 + RunAtLoad 보충), Windows Task Scheduler XML(StartWhenAvailable, IgnoreNew, LeastPrivilege)
- **Provider**: GitHub(페이지네이션, private/archived/fork/조직 옵션, gh·키체인 토큰 자동 탐색), GitLab, Generic Remote(URL 토큰 제거)
- **복원**: Drive 단독 복원, 특정 시점/브랜치/태그, origin 재설정, 비파괴 push(dry-run 기본)
- **GUI**: Electron + React 대시보드/저장소/백업 기록/복원/Drive 관리/설정 (한국어, 다크 모드)
- **CLI**: setup / auth / github / repos / backup / history / restore / verify / drive / schedule / pending / migrate-legacy / status
- 테스트 42개 작성·통과, 문서 6종 작성
- 실제 GitHub 계정에서 private 포함 저장소 36개 탐색 및 private 저장소 인증 fetch 확인

### 2026-11-22 — AutoMateHQ 백업 결과 보고
- 백업 에이전트가 실행 시작·결과를 AutoMateHQ Heartbeat로 보고(`src/core/agent/hq-reporter.ts`). 설정이 없으면 아무것도 보내지 않고, HQ 전송 실패는 백업 결과에 영향 없음
- 판정: 전부 백업/변경 없음 → complete. 실패·업로드 대기 → fail(`BACKUP_PARTIAL`·`UPLOAD_PENDING`), 작업 실패 → fail(`BACKUP_FAILED`·`DRIVE_REAUTH`). 원격에서 사라진 저장소는 실패로 보지 않음. 이미 완료된 날의 보충 실행·중복 실행은 보고 안 함
- `hq set|status|test|clear` CLI, 키는 OS 자격증명 저장소(`hq-heartbeat-secret`)에만 저장. 테스트 4개 추가(총 46개 통과)

### 2026-11-22 — 실제 Google Drive 연동 및 운영 시작
- Google Cloud 프로젝트 `RepoVault` 생성, Drive API 활성화, OAuth 동의 화면(외부) 구성 및 **프로덕션 게시**(Refresh Token 7일 만료 방지), Desktop OAuth Client 발급
- 개인정보처리방침 [docs/PRIVACY.md](docs/PRIVACY.md) 추가 (동의 화면 게시 요건)
- Google 계정 연결 → `My Drive/Git` 폴더 구조 자동 생성
- **첫 전체 백업: GitHub 저장소 36개(private 포함) 모두 Drive 스냅샷 생성 성공, 실패·업로드 대기 0건, 로컬 임시 데이터 0** (Drive 사용 약 2.3 GB)
- 실제 Drive에서 private 저장소(`chiply`)를 내려받아 복원 검증 통과 (`verify`)
- macOS LaunchAgent 등록: 매일 03:00 자동 백업 + 로그인 시 누락분 보충

### 2026-11-22 — PC가 꺼져 있어도 백업 (클라우드 러너)
- 검토: OS 스케줄러는 PC가 켜져야 동작, `pmset` 깨우기는 전원 꺼짐 불가 → **GitHub Actions 예약 워크플로** 채택 (공개 저장소 무료, GitHub 서버에서 실행)
- `.github/workflows/cloud-backup.yml`: 매일 03:30 KST, Drive 기준 변경 감지라 PC 백업과 중복 스냅샷 없음, LFS 포함, 60일 비활성화 방지 keepalive
- 환경 변수 자격 증명(`REPOVAULT_CREDENTIAL_BACKEND=env`), 공개 로그에 private 저장소 이름 미출력, 실패 시 워크플로 실패(메일 알림)
- `scripts/setup-cloud-backup.mjs`: Keychain 값을 암호화해 Actions Secrets 등록 (값 미출력)
- 로컬에서 빈 환경 + 환경 변수만으로 실제 Drive 백업 시뮬레이션 성공 (36개 확인, 실패 0). 테스트 47개 통과
- 수정: GitHub Actions에서 checkout 토큰과 RepoVault 토큰의 Authorization 헤더 중복으로 git이 HTTP 400 → 기존 헤더 초기화 + 중립 cwd + `persist-credentials: false`
- 수정: 백업용 토큰 사전 검증(유효성·Contents 읽기 권한)을 등록 스크립트와 에이전트에 추가
- 백업 전용 fine-grained 토큰(모든 저장소, Contents/Metadata 읽기 전용) 발급·등록
- **GitHub Actions 실제 실행 성공**: 대상 36 / 새 스냅샷 1 / 변경 없음 35 / 실패 0 — PC 전원과 무관하게 매일 03:30 KST 백업 동작 확인. 테스트 49개 통과

### 2026-12-06 — 클라우드 러너도 AutoMateHQ에 보고
- 문제: HQ 보고는 Mac에서만 나가서, Mac이 꺼진 날(11/23·26·28, 12/1·4)은 클라우드가 백업해도 HQ에 기록이 없어 '유예 시간 안에 시작하지 않음'으로 집계됨
- `REPOVAULT_HQ_URL`(·`REPOVAULT_HQ_PROJECT_KEY`) 환경 변수 지원, 워크플로가 `REPOVAULT_HQ_URL`·`REPOVAULT_HQ_HEARTBEAT_SECRET` Secret 전달(없으면 경고만)
- `setup-cloud-backup.mjs --hq-only`: Mac Keychain의 HQ 키만 Secret으로 등록(다른 Secret은 그대로). 등록 완료
- 확인: 수동 실행 #19 성공 → HQ 최근 실행에 '성공(08:04, repovault)' 기록. 테스트 52개 통과

### 2026-12-16 — 멈춘 백업이 HQ에서 'running'으로 남지 않게
- 증상: 12-15 예약 백업이 457분(중앙값 11분) 걸리고, 12-16 03:02 KST 시작분은 start만 보내고 complete/fail 없이 계속 running → HQ LONG_RUNNING
- 원인(코드): Drive·Google 토큰·GitHub/GitLab API 요청에 제한 시간이 없어, 잠자기·네트워크 전환으로 끊긴 연결에서 응답을 영원히 기다릴 수 있었음. complete/fail은 `finally`에서만 보내는데 그 전에 제한 없는 Drive 로그 보관을 먼저 기다렸고, 전체 실행 제한 시간·종료 신호 처리도 없었음
- 수정: 모든 HTTP 요청에 제한 시간(Drive 5분·큰 다운로드 60분·토큰/GitHub/GitLab 60초, 시간 초과는 기존 재시도 규칙으로 재시도). 전체 실행 제한 시간(`REPOVAULT_MAX_RUN_MINUTES`, 기본 150분 — HQ LONG_RUNNING 3시간보다 먼저) 또는 종료 신호를 받으면 실행 중인 git을 모두 끝내고 fail(`RUN_TIMEOUT`·`RUN_KILLED`)을 보고. 마무리에서 HQ 보고를 Drive 로그 보관보다 먼저 보내고, 로그 보관은 2분 제한. 락 회수 기준을 12시간 → 제한 시간+30분으로. CLI 에이전트는 끝난 뒤 남은 연결이 있어도 5초 뒤 종료
- 검증: 테스트 4개 추가(시간 초과·종료 신호·마무리 멈춤·Drive 요청 시간 초과). 이 변경은 클라우드 러너에도 적용(워크플로 `timeout-minutes: 300`에 걸리기 전에 150분에서 fail 보고, 취소 신호도 fail 보고). 빌드한 CLI를 실제 프로세스로 띄워 구글 요청을 무응답으로 만든 상태에서 15초 제한 → 15.6초에 서명된 fail(`RUN_TIMEOUT`)이 로컬 가짜 HQ에 도착하고 프로세스 종료 확인
- **Mac 반영 필요**: 집 Mac CloudRepo 폴더에서 `git pull && npm run build`. 현재 Mac에서 멈춰 있는 12-16 실행 프로세스는 이 수정으로 끝나지 않으므로 직접 종료해야 함
- 남은 문제: Windows에서 `runBackupAgent` 전체 실행 테스트 7개가 이 수정 전부터 실패(로컬 bare 원격이 `remote_unavailable`로 판정). macOS에서는 해당 없음으로 보이나 미확인

### 2026-12-24 — 전송 중 끊긴 저장소를 다시 시도
- 증상: Mac 백업 로그에 큰 저장소(`Logic-Phantom.github.io`)의 `git fetch`가 `Connection reset by peer`·`early EOF`로 실패(12-16 등), 제한 시간 60분을 다 쓰고 실패한 기록과 `ls-remote` 시간 초과(12-15)도 있음
- 원인: `ls-remote`·`fetch`에 재시도가 없어 한 번 끊기면 그 저장소는 다음 날까지 백업되지 않음. 전송 중 끊김은 네트워크 오류로 분류되지도 않음(`unknown`)
- 수정: 네트워크 오류만 최대 2번 다시 시도(제한 시간 초과는 1번), 인증 오류·없는 저장소·중단된 실행은 재시도 안 함. 10분 동안 데이터가 거의 없는 fetch는 끊고 다시 시도. 전송 끊김·HTTP 5xx·429를 `network_error`로 분류
- 확인: 로컬 HTTP 서버로 멈춘 연결이 끊기는 것을 확인. keepalive만 오는 정상 대기도 끊기는 것을 확인해 기준 시간을 10분으로 정함. 테스트 5개 추가(총 62개 통과, macOS)

### 2026-12-24 — 새벽 백업이 몇 시간씩 걸리던 문제(Mac)
- 증상: 03:00 예약 백업이 2~11시간 걸려 HQ에 '3시간 넘게 실행 중'으로 보임(11-26 2.0시간, 12-01 7.5시간, 12-15 7.6시간, 12-16 10.9시간). 실제 작업은 약 20분
- 원인: 네 번 모두 03:00 정각이 아니라 03:02~03:09에 시작 = 자던 Mac이 예약 때문에 화면을 끈 채 잠깐 깬 상태(dark wake). 12-01에 넣은 `caffeinate -i`는 이 상태에서 효과가 없어(Apple `IOPMLib.h`: "no effect if the system is in Dark Wake") 저장소 몇 개마다 다시 잠듦. Mac이 깨어 있던 12-10·12-11은 03:00:03~05에 시작해 17분에 끝남
- 수정: `caffeinate -i -s`로 전원 연결 중에는 백업이 끝날 때까지 잠들지 않게 함(`src/core/utils/keep-awake.ts`)
- 확인: `pmset -g assertions`에 `PreventSystemSleep`이 등록되고 끝나면 사라짐. 테스트 62개·타입 검사 통과(macOS). 이 Mac의 `dist/`에 빌드 반영
- **미확인**: 자던 Mac에서 03:00에 실제로 20분 안에 끝나는지(다음 새벽 실행에서 확인). 배터리만 쓰는 중에는 `-s`가 적용되지 않아 다시 길어질 수 있음
