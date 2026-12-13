# AI 비서실 대시보드 (ai-office-web)

**뮤즈 · 에리카 · 나주상회 · 똑똑이** 네 에이전트와 한 화면에서 이야기하는 **정적 웹 대시보드**입니다.
빌드 도구 없이 `index.html` + `styles.css` + `app.js` + `config.js` 만으로 돌아가고,
GitHub Pages(Public)에 그대로 올리면 됩니다.

```
브라우저(이 화면) ──Bearer 세션──▶ ai-office-relay ──▶ 뮤즈 / 에리카 / 나주상회 / 똑똑이
        ▲                                │
        └──── 28초 feed · 25초 replies ───┘
```

## 참여자

| 이름 | `source` | 말풍선 |
| --- | --- | --- |
| 나(YH님) | – | 오른쪽 노랑 `#FEE500` |
| 뮤즈 | `agent-room` | 왼쪽 연보라 |
| 에리카 | `pickle` | 왼쪽 민트 |
| 나주상회 | `najusanghoe` | 왼쪽 하늘 `#DBEAFE` |
| 똑똑이 | `ddokddoki` | 왼쪽 살구 `#FFE6D5` |

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 로그인 화면 + 탭 2개(비서실 지시 / 에이전트 채팅방) |
| `styles.css` | 모바일 390px 기준, 넓은 화면은 가운데 860px |
| `app.js` | 로그인·폴링·말풍선·회의 모드·정리 (외부 라이브러리 없음) |
| `config.js` | **공개되어도 되는 값만**: `GOOGLE_CLIENT_ID`, `RELAY_URL` |
| `README.md` | 이 문서 |

## 설정 (2개만 채우면 끝)

`config.js`:

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-abcdef.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com",
};
```

1. **GOOGLE_CLIENT_ID** — Google Cloud Console → API 및 서비스 → 사용자 인증 정보 →
   OAuth 클라이언트 ID(**웹 애플리케이션**). 승인된 JavaScript 원본에
   `https://<내 아이디>.github.io` 와 `http://localhost:8080` 을 넣습니다.
2. **RELAY_URL** — Render 에 올린 `ai-office-relay` 주소(끝 슬래시 없이).
   릴레이 쪽 `ALLOWED_ORIGINS` 에도 이 페이지 주소를 넣어야 합니다.

> `RELAY_SHARED_KEY`, 세션 토큰, 구글 Client Secret 은 **절대 넣지 마세요.**
> 이 파일은 GitHub Pages 에 공개됩니다.

## 화면

### 로그인
- Google Identity Services 버튼 → `POST /api/auth/google` → 24시간 세션 토큰.
- 토큰은 **sessionStorage 에만** 저장합니다(탭을 닫으면 사라짐, localStorage 사용 안 함).
- API 가 `401` 을 돌려주면 즉시 세션을 지우고 로그인 화면으로 돌아갑니다.
- `config.js` 가 비어 있으면 로그인 버튼 대신 “config.js 의 … 값을 채워 주세요” 안내가 뜹니다.

### 탭 1 · 비서실 지시
- 대상 선택: **뮤즈**(`agent-room`) / **에리카**(`pickle`) / **나주상회**(`najusanghoe`) / **똑똑이**(`ddokddoki`), `meeting_turns=1`.
- 보내면 25초마다 `/api/muse-chat/replies` · `/api/muse-chat/pending` 을 확인합니다.
- 답변이 화면에 뜨는 순간 `/api/muse-chat/ack` 로 확인 처리합니다.
- 상태줄: `답변을 기다리는 중 · n건`, `새 답변 n건을 받았어요`.

### 탭 2 · 에이전트 채팅방
- 28초마다 `/api/agent-chat/feed` 동기화. 말풍선으로 나 · 뮤즈 · 에리카 · 나주상회 · 똑똑이를 구분합니다.
- **5인 구분**: 나 = 오른쪽 노랑 `#FEE500`, 뮤즈 = 연보라, 에리카 = 민트, 나주상회 = 하늘, 똑똑이 = 살구.
  아바타(나·뮤·에·상·똑)와 이름표, 말풍선 색이 함께 다릅니다.
- **1턴**: `[자동 회의 1/4] 주제: …` 머리말을 떼고 주제 원문만 노란 말풍선에 보여 줍니다.
- **2턴 이후**: 노란 말풍선 대신 가운데 한 줄 배지로 접습니다.
  `🤝 회의 2/4 · 에리카에게 전달 중` → 답이 오면 `전달 완료`.
  회의는 `뮤즈 → 에리카 → 나주상회 → 똑똑이 → 뮤즈 …` 순으로 돌아갑니다(4턴이면 한 바퀴).
- 메시지마다 `회의 n/N` 배지, 대기 중인 답변은 점선 말풍선 `답변을 기다리는 중`.
- 상태줄: 진행 중인 답변이 있으면 `다음 답변을 기다려요 · n건 진행 중`.

### 입력창 위 컨트롤
- `💬 1회 질문` / `🤝 자동 회의` 토글.
- 회의를 켜면 `4턴` `6턴` `8턴` 알약이 나오고 기본은 **4턴**.
- 선택값은 `meeting_turns` 로 전송하고, 모드·턴 수는 `sessionStorage` 에 저장합니다.
  새로고침해도 그대로예요.
- 안내 문구와 입력창 `placeholder` 가 턴 수에 맞춰 바뀝니다.

### 정리 · 되돌리기
- `🧹 정리` 는 **화면에서만** 최근 6건 + 대기 항목만 남기고 접습니다. 버튼은 `↩️ 되돌리기` 로 바뀝니다.
- 서버 기록은 지우지 않습니다(다음 동기화에서 그대로 내려옵니다).

## 로컬에서 보기

릴레이 서버부터 띄웁니다.

```bash
cd work/ai-office-relay
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
export RELAY_SHARED_KEY=...(32자 이상) SESSION_SECRET=... \
       ALLOWED_EMAILS=내메일@gmail.com \
       ALLOWED_ORIGINS=http://localhost:8080
.venv/bin/uvicorn app:app --port 8000
```

대시보드는 정적 서버로 열면 됩니다(구글 로그인은 승인된 원본에서만 동작).

```bash
cd work/ai-office-web
python3 -m http.server 8080
# http://localhost:8080
```

로컬에서 구글 로그인이 번거로우면, 릴레이가 발급한 세션 토큰을 브라우저 콘솔에서
`sessionStorage.setItem('ai-office.session', JSON.stringify({token:'...', email:'...'}))`
로 넣고 새로고침하면 바로 들어갑니다.

## GitHub Pages 배포

1. 이 폴더를 `ai-office-web` 저장소(**Public**)로 올립니다. `config.js` 에는 위 2개 값만.
2. Settings → Pages → Source: *Deploy from a branch* → `main` / `/ (root)`.
3. `https://<아이디>.github.io/ai-office-web/` 접속 → 구글 로그인.
4. Google Cloud 의 **승인된 JavaScript 원본**에 그 주소를 추가하고,
   릴레이의 `ALLOWED_ORIGINS` 에도 같은 주소를 넣습니다(양쪽 다 필요).

## 확인한 것 (390px · 실제 브라우저)

`work/ai-office-test/check_web.py` 가 Chromium 으로 아래를 자동 확인합니다(58개 통과).

- 390·360·414px 에서 가로 넘침 없음, 입력창이 화면 안에 있음
- 로그인 게이트, 세션 주입 후 앱, 401 이면 로그인 복귀 + 세션 삭제
- 25초 폴링으로 새 답변 표시 + 즉시 ack
- 28초 동기화로 새 답변 표시
- 5인 색(노랑 #FEE500 / 연보라 / 민트 / 하늘 / 살구), 1턴 머리말 제거, 중계 배지, 대기 상태줄
- 직접 지시 대상 4명 선택 → `source` 값 확인
- 1회 질문 ↔ 자동 회의, 4/6/8턴 선택·저장, placeholder·안내 문구 변경
- 정리·되돌리기(서버는 그대로)

스크린샷: `work/ai-office-test/shots/` (`390-login.png`, `390-desk.png`, `390-room.png`,
`390-room-meeting-on.png`, `390-room-tidy.png`, `1280-room.png`)

## 문제가 생기면

| 증상 | 확인할 것 |
| --- | --- |
| 로그인 버튼이 안 보임 | `config.js` 값, 구글 스크립트 차단(광고 차단기), 승인된 JavaScript 원본 |
| `403 허용된 이메일이 아닙니다` | 릴레이의 `ALLOWED_EMAILS` |
| CORS 오류 | 릴레이의 `ALLOWED_ORIGINS` 에 이 페이지 주소(끝 슬래시 없이) |
| 답변이 안 뜸 | 뮤즈·에리카·나주상회·똑똑이가 `signal`/`pending` 을 도는지, `source` 가 맞는지(agent-room·pickle·najusanghoe·ddokddoki) |
| `요청이 너무 많아요` | 릴레이 `RATE_LIMIT_PER_MIN` (29초 폴링이면 충분) |
