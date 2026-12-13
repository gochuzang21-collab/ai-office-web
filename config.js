/* 대시보드 설정
 *
 * 이 파일은 GitHub Pages에 그대로 공개됩니다.
 * 절대 넣지 말 것: RELAY_SHARED_KEY, 세션 토큰, 구글 비밀키(Client Secret)
 * 넣어도 되는 것: Google OAuth "웹 애플리케이션" 클라이언트 ID, 릴레이 서버 주소
 *
 * ── 채우는 방법 ─────────────────────────────────────────────
 * 1) GOOGLE_CLIENT_ID : Google Cloud Console > API 및 서비스 > 사용자 인증 정보
 *    > OAuth 클라이언트 ID(웹 애플리케이션) 의 "클라이언트 ID"
 *    승인된 JavaScript 원본: https://<내 아이디>.github.io , http://localhost:8080
 * 2) RELAY_URL : Render 에 배포한 ai-office-relay 주소 (끝 슬래시 없이)
 * ────────────────────────────────────────────────────────────
 */
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "164346424927-ocnsesk3ucaauvafl3b4h916pngg5521.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay-4e9n.onrender.com",
};
