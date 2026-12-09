# Moker ♠

친구들과 즐기는 텍사스 홀덤 (캐시 게임 / 토너먼트). Cloudflare Workers + Durable Objects + D1.

## 로컬 실행
```bash
npm install
npm run db:local        # 로컬 D1에 스키마 적용 (최초 1회)
npm run dev             # 프런트 빌드 후 http://localhost:8787
```
같은 와이파이의 휴대폰에서는 `npx wrangler dev --ip 0.0.0.0` 후 `http://<내 PC IP>:8787` 로 접속.

프런트 개발 시 핫리로드: `npm run dev:worker` + `npm run dev:web` (http://localhost:5173, /api 프록시).

- **처음 가입한 계정이 관리자**입니다. 관리자 메뉴에서 친구들에게 포인트를 지급하세요.

## 테스트
```bash
npm test                    # 엔진 단위 테스트 (족보, 베팅 규칙, 사이드팟, 퍼즈)
node scripts/e2e.mjs        # 실행 중인 서버에 대한 E2E (캐시/토너먼트/정산/기록)
```

## 배포 (Cloudflare 무료 플랜)
```bash
npx wrangler login
npx wrangler d1 create moker-db     # 출력된 database_id를 wrangler.jsonc에 입력
npm run deploy
```

자세한 설계는 PLAN.md 참고.
