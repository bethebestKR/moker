# Moker ♠

친구들끼리 하는 텍사스 홀덤 웹앱. 게임, 오프라인 딜러, 홀덤 공부까지 한곳에서 한다.

- 배포: https://moker.vtr1844.workers.dev
- 스택: Cloudflare Workers + Durable Objects + D1, React + Vite, TypeScript
- Cloudflare 무료 플랜 안에서 돌아가도록 설계 (요청당 CPU 10ms)

## 무엇을 할 수 있나

### 🃏 온라인 게임
- **캐시 게임**: 포인트로 바이인, 떠날 때 칩을 포인트로 환전, 리바이
- **토너먼트**: 참가비, 시작 스택, 상금 비율 분배, 탈락 순위
- **방장 권한**: 블라인드 수동 ▲/▼ 또는 타이머 자동, 액션 시간·타임뱅크, 일시정지, 강퇴, 바이인 범위
- **핸드 기록**: 내 카드, 보드, 액션, 쇼다운, 손익을 보고 리플레이
- **포인트 지갑**과 관리자 화면 (포인트 지급·차감, 통계). 처음 가입한 계정이 관리자

### 📱 오프라인 딜러 모드 (`/dealer`)
실제로 모여 칩은 현실에서 쓰고, **셔플·딜링·카드 확인만 휴대폰으로** 한다.
QR로 입장 → 각자 폰에 홀카드 2장 (눌러서 몰래 확인) → 가운데 폰에 플랍·턴·리버 오픈 → 쇼다운 공개와 족보·승자 표시.

### 📚 공부 (`/study`)
모든 문제에 번호가 있어 링크로 공유할 수 있고, ⭐ 별표한 문제는 내 기록에서 따로 모아 본다. 매일 10문제 데일리 챌린지와 랭킹도 있다.

| 카테고리 | 내용 | 정답 기준 |
|---|---|---|
| 올인/폴드 (토너먼트) | 짧은 스택 푸시·콜, 헤즈업~9인 | 내시 균형 차트 |
| 프리플랍 | 오픈 / 오픈에 대응 / 3벳에 대응, 캐시·토너먼트, 6·8인, 여러 스택 | 솔버 비율 (혼합 전략은 빈도로 채점) |
| 🧠 플랍 GTO | 6개 상황의 플랍 첫 결정 (먼저 액션, 체크 받았을 때, 베팅 받았을 때) | 오픈소스 솔버로 미리 계산한 GTO 빈도 |
| 플랍·턴·리버 올인 EV | 블러프 캐치, 드로우, 메이드 핸드 등 | 제시된 상대 레인지에 대한 정확한 EV (GTO 아님) |

**프리플랍 차트의 종류** (화면에 배지로 표시)
- **솔버 차트**: 관리자가 넣은 실제 솔버 결과
- **솔버 요약**: RangeConverter 무료 6인 100BB 캐시 차트 (50% 단위로 단순화된 것)
- **근사 모델**: 직접 만든 프리플랍 모델. 에퀴티 실현율(EQR)을 가정한 CFR+로 풀었다. 실제 솔버보다 거칠다 (림프·스퀴즈·레이크 없음, 혼합 핸드가 적음). 토너먼트 35BB 이하는 특히 대략적
- **참고 차트**: 공개된 참고 레인지

**플랍 GTO 데이터**
- 게임: 캐시 6인 100BB, 레이크 없음
- 상황: BTN·CO·UTG 오픈 vs BB, SB vs BB, BTN 3벳 vs CO, BB 3벳 vs BTN
- 베팅 사이즈: 플랍 33%·75%, 턴·리버 66%, 레이즈 3배
- 정확도: 모든 플랍을 exploitability ≤ 0.5% (팟 대비)까지 풀었다
- 프리플랍 레인지는 위 근사 모델이라서, 결과도 그 레인지를 전제로 한 GTO다

## 구조

```
src/shared/   순수 TS 로직 (서버·클라이언트 공용)
  engine.ts      포커 엔진: crypto 셔플, 족보, NL 베팅·사이드팟
  dealer.ts      오프라인 딜러 모드
  pushfold.ts preflop.ts preflopModel.ts postflop.ts flopGto.ts   공부 문제 생성·채점
worker/       Cloudflare Worker (API), 테이블·딜러 방 Durable Object
web/          React 프런트엔드, web/public/charts 는 미리 계산한 차트 데이터
migrations/   D1 스키마
scripts/      데이터 생성 스크립트, 플랍 솔버 (scripts/flop-gto)
tests/        vitest 단위·QA 테스트
```

- **테이블 1개 = Durable Object 1개.** WebSocket(하이버네이션)으로 실시간 진행하고, alarm으로 액션·블라인드 타이머를 돌린다.
- **D1**: 계정, 세션, 포인트 원장, 핸드 기록, 공부 기록, 별표
- **무거운 계산은 전부 미리 해 둔다.** 차트와 솔버 결과는 정적 JSON으로 배포하고, 서버는 채점만 한다.

## 로컬 실행

```bash
npm install
npm run db:local        # 로컬 D1에 스키마 적용 (최초 1회)
npm run dev             # 프런트 빌드 후 http://localhost:8787
```

- 같은 와이파이의 휴대폰에서 접속: `npx wrangler dev --ip 0.0.0.0` 후 `http://<내 PC IP>:8787`
- 핫리로드 개발: `npm run dev:worker` + `npm run dev:web` (http://localhost:5173, /api 프록시)

## 테스트

```bash
npm test                              # 엔진, 공부 문제, 차트 검증 등
node scripts/e2e.mjs http://localhost:8787   # 실행 중인 로컬 서버 E2E
```

E2E는 계정과 테이블을 만들어 실제로 게임을 돌린다. **배포된 서버에는 돌리지 말 것.**

## 배포 (Cloudflare 무료 플랜)

```bash
npx wrangler login
npx wrangler d1 create moker-db     # 출력된 database_id를 wrangler.jsonc에 입력
npm run deploy                      # 빌드 → D1 마이그레이션 → 배포
```

## 플랍 GTO 다시 계산하기

[b-inary/postflop-solver](https://github.com/b-inary/postflop-solver)(Rust)로 오프라인에서 푼다. 방법은 `scripts/flop-gto/README.md`에 있다.
320개 플랍을 푸는 데 Apple Silicon 맥(16GB)에서 약 5시간 걸린다.
원본 결과(플랍별 JSON 320개)는 `data/flop-gto-raw/`에 시나리오별로 압축해 두었다. 다시 풀지 않고 데이터만 다시 묶으려면:

```bash
mkdir -p /tmp/flop-raw && for f in data/flop-gto-raw/*.tar.gz; do tar -xzf "$f" -C /tmp/flop-raw; done
node scripts/flop-gto/build-data.mjs /tmp/flop-raw
```

## 라이선스·출처

- `scripts/flop-gto/`는 AGPL-3.0 솔버를 링크하므로 **AGPL-3.0-or-later**다. 이 도구는 오프라인에서만 쓰이고 앱에는 포함되지 않는다. 앱에는 계산 결과(데이터)만 들어간다.
- 프리플랍 참고 차트와 솔버 요약 차트는 각 데이터의 `source` 필드에 출처를 적어 두었다.
