# CGV 일산점 SCREENX(5관) 예매 오픈 감시 알림

CGV 일산점의 **2026년 12월 25일** `'어벤져스: 둠스데이'` **SCREENX(5관)** 예매 오픈 여부를 GitHub Actions에서 5분마다 감시하고, 감지 시 디스코드 웹후크로 알림을 보내는 프로젝트입니다.

## 주요 기능

- **감시 대상**: CGV 일산 (`siteNo=0054`)
  - URL: `https://cgv.co.kr/cnm/movieBook/cinema?siteNm=일산&siteNo=0054`
  - 기본 날짜: `20261225` (`TARGET_DATE` 환경변수 또는 `workflow_dispatch` 입력값으로 변경 가능)
  - 키워드: 영화명 `'둠스데이'`, 상영관 `'SCREENX'` 또는 `'5관'`
- **실행 주기**: 5분마다 24시간 실행 (`cron: "*/5 * * * *"`)
- **이중 검증(API + DOM)**: Playwright로 실제 CGV 일산점 페이지를 열어 날짜를 선택하고, CGV 내부 상영정보 API(`searchMovScnInfo`)와 렌더링된 DOM을 함께 검증합니다.
- **알림 및 중복 방지**:
  - **예매준비중 (`cntlYn = Y`) 감지 시**: GitHub Actions Cache(`.state/alert-state.json`)로 상태를 저장해 **최초 1회만 사전 알림**을 발송합니다.
  - **실제 예매 오픈 (`cntlYn = N`) 감지 시**: `@everyone` 멘션과 함께 즉시 알림을 발송하고(2,000자 제한 자동 분할 지원), 스케줄 실행인 경우 워크플로우를 자동 비활성화합니다.
  - **수동 테스트(`workflow_dispatch`)**: 알림 테스트만 수행하며 워크플로우를 비활성화하지 않습니다.
- **종료 가드**: 한국시간(KST) **2026년 12월 24일 00:00** 이후 스케줄 실행 시 자동으로 워크플로우를 비활성화합니다.

## 설정 방법

### 1. GitHub Actions Secret 등록

리포지토리의 **Settings → Secrets and variables → Actions → New repository secret**에서 아래 시크릿을 등록합니다.

| 이름 | 설명 |
| --- | --- |
| `DISCORD_WEBHOOK_URL` | 알림을 받을 Discord 채널의 Webhook URL |

> ⚠️ 보안상 Webhook URL은 절대 소스코드, 주석, README 또는 git 커밋 기록에 포함하지 마세요.

### 2. 로컬 실행 및 테스트

```bash
npm install
npx playwright install chromium

# 단위 테스트
npm test

# 실제 CGV 일산점 페이지 로컬 검증 (Discord 미발송 드라이런)
DRY_RUN=true TARGET_DATE=20261216 node src/monitor.mjs
```

### 3. 수동 워크플로우 테스트 (`workflow_dispatch`)

GitHub Actions 탭에서 **CGV Ilsan SCREENX Monitor → Run workflow**를 선택하고 `target_date`를 입력(예: `20261216`)하여 실행할 수 있습니다. 수동 실행에서는 워크플로우가 자동 비활성화되지 않습니다.

### 4. 참고: CGV 해외/클라우드 IP 차단(HTTP 403) 대응

CGV(`cgv.co.kr`)는 Cloudflare WAF 정책으로 인해 GitHub Actions 기본 러너(`ubuntu-latest`, 해외 Azure 데이터센터 IP)의 접속을 HTTP 403으로 차단할 수 있습니다. 이 경우 아래 두 가지 공식 방법 중 하나로 한국 IP 환경에서 실행할 수 있습니다.

1. **GitHub Actions Self-Hosted Runner (권장)**: 한국 IP의 PC/서버/NAS에 GitHub Actions Self-Hosted Runner를 등록하고 `.github/workflows/monitor.yml`의 `runs-on: ubuntu-latest`를 `runs-on: self-hosted`로 변경
2. **로컬 스케줄러(Windows 작업 스케줄러 / cron)**: 한국 IP 로컬 머신에서 5분마다 `node src/monitor.mjs` 실행

