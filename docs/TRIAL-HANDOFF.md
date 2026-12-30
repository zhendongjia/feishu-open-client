# Trial handoff — latest build v0.1.0-alpha.33

Status: latest public pre-release; automated checks green. Core feature set is now broad; residual advanced gaps are documented below. Per user's instruction: finish features before trial; plugins not started. **Final-build trial Day 1 recorded 2026-12-27; Day 2 recorded 2026-12-28; Day 3 recorded 2026-12-29. On 2026-12-29 the user chose to continue trialing alpha.33 for a few more days, so the plugin phase is deferred.**

## Latest build

- Release: <https://github.com/zhendongjia/feishu-open-client/releases/tag/v0.1.0-alpha.33>
- Final commit: `a3a48edb71aabcd0a62ee114a71d7ce2087d6c47` (see `evidence/release-alpha33-success.json`; alpha.33: Frontier push fix for desktop-imported sessions)
- Run from the repo (needs a valid local session; session files are ignored and never committed):
  - `npm start` → http://127.0.0.1:3377
  - headless UI regression: `npm run ui-smoke` (70 checks, needs allowSend=true session)
  - read-only regressions: `node demo/smoke-test.cjs` (14), `node demo/smoke-alpha5.cjs` (25) — both preflight-refuse if `auth.allowSend===true`; use a read-only session
  - push: `node demo/test-sse.cjs`, `node demo/test-sse-reconnect.cjs` (both auto-recall the test message)

## Last automated results (2026-12-29; Final-build Trial Day 3 recorded on alpha.32 + Frontier fix)

- UI smoke **70/70** (temporary allowSend session copy, removed afterwards)
- smoke-test **14/14**, smoke-alpha5 **25/25** (read-only desktop session; preflight guard active)
- 14 offline tests; secret-scan PASS (239 files, 0 findings)
- SSE push **pos 311**, Frontier reconnect **pos 312** — both pushed to SSE and auto-recalled (positions 307–312 DELETED)
- TRASH 0; INBOX self-test hits 0
- Frontier fix evidence: `evidence/frontier-desktop-push-fix.json`; release evidence: `evidence/release-alpha33-success.json`
- 2026-12-30 post-alpha.33 code on `main`: structured file-download policy errors (HTTP 403 JSON +
  UI alert/hint); offline tests **16/16**; secret-scan PASS (240 files). Not included in alpha.33
  binaries; awaiting next release decision.

## Feature snapshot (alpha.33)

- Desktop login import (`使用本机飞书登录态`): desktop-cohort cookie session for full file-download permission;
  Frontier push now uses the ticket-returned device id (alpha.33 fix; previously HTTP 401 for imported sessions).
- Mail: overview/list/body/full HTML, send via 3507 draftSend, status writes (read/unread/archive/delete/restore),
  permanent empty TRASH via 3507 multiThreadsPermanentlyDelete + isFromRpc:true; UI 清空已删除; CLI.
- Tasks: list/create/complete/uncomplete/delete + title edit (1050032 TODO_RICH_SUMMARY).
- Calendar: full sync, month view, create/update/delete/all-day, RSVP, move, description via 1002006 map.
- Cloud docs: recent/history/tree/drive root; body via client_vars mode=7 incl. table_cell → 46/46 Markdown tables;
  DOCX title rename via doc.v2/update_title; content dialog, CLI doc-content/doc-rename.
- Service desk: list/detail via 13008; entry via 13002 PutOncallChat (chat 7295990999992696836 石头百事通).
- Instant meeting: self-only create 2205, leave 2315, join URL via 89301; UI/CLI.
- Earlier: search categories, contacts, workbench, bots, bitable read, sheets, reactions, upload/send, push, etc.

## What happens next

1. Remaining advanced gaps (documented, not blocking core use): Doubao Work API transport (only desktop CUA access),
   cloud doc block/body editing (title rename works), bitable record edits (read-only).
2. Final-build trial Day 1 recorded 2026-12-27 on alpha.20 (`trial-final-build-day1-alpha20.json`); Day 2 recorded 2026-12-28 on alpha.27 (`trial-final-build-day2-alpha27.json`); Day 3 recorded 2026-12-29 on alpha.32 + Frontier fix (`frontier-desktop-push-fix.json`).
3. **User decision (2026-12-29): continue trialing alpha.33 for a few more days.** Record further alpha.33 trial days on subsequent calendar days; ask for explicit confirmation again afterwards. Only then start the plugin phase.

## Known blockers / pending (documented, not claimed)

- **豆包工作**: desktop CUA opens the tab with existing login, but no API transport yet. feed.v1 `GetDoubaoWorkList(2561)`
  is a client registry not `/im/gateway` (command not found, incl. web-style headers); partition `.doubao.com passport_access_token`
  v10 fails both Local State DPAPI keys; no Feishu CDP port. Evidence: `doubao-work-feed-probe.json`.
- **Cloud doc block/body editing** pending; DOCX title rename + read + markdown tables work.
- **Feed-level mark unread** via 1045 + 1000 readback: `/api/chat_mark_unread`, `/api/feed_unread`, UI `#markunreadbtn` toggle, CLI `chat-mark-unread|feed-unread`; UI smoke 70; feed-level, /api/chats unread_count unchanged; POST /api/read (markread) also clears feed mark.
- **Cloud doc comments read** via `commentid/all` + `comment/batch`: `/api/doc_comments`, UI `#doccommentsbtn`, CLI `doc-comments` (5 comments verified on 软件项目管理); comment writes not implemented; UI smoke 70.
- **Bitable record edits** pending; read-only grid works. CDP probe: official base page loads with cookies; 添加记录 DOM form reachable (not submitted) — see bitable-dom-add-form-probe.json.
- **Service desk entry** returns chat_id/title and auto-switches main message view; if the chat is not in /api/chats (160), switchMainToChat synthesizes a temporary highlighted sidebar row from /api/chat_info (a later full reload may drop it).
- **1050100** still blocked; task title edit via 1050032 works. 81 completed todos preserved.
- **Independent QR file downloads (web and desktop-mode) remain HTTP 403/321001** (tenant policy).
  Deep follow-up on 2026-12-30: DPoP `sl_session`, official device_id, post-login device/session
  replay, native-shaped Frontier WS, and cookie injection into the official app all failed to make
  the independent session downloadable. Also tested: desktop-mode polling cookie shape, native
  passport headers, full `/accounts/device/update` body (5 fields recovered from `backend.dll`),
  and `POST /accounts/app` (`enterApp`; needs `X-Flow-Key`, belongs to `LOGIN_APP` step) — all still
  403/321001. Official passport JS hands `enter_app` to the native `onLoginSuccess` /
  `ShellAPI.app.passport.setAuthInfo` pipeline, and Feishu 8.12.15 native login uses
  `MAKE_USER_ONLINE_V2(26)` over the Frontier/pbase gateway-v2 stack, which the legacy gateway
  protocol cannot reproduce. Use desktop login import (`desktop_import`) or the `download_cookie`
  fallback; see `docs/QR-DOWNLOAD-RESEARCH.md` and README Known gaps.
  **Caution:** desktop-mode QR logins (even with a random device ID) invalidated the live official
  desktop session in both tests; do not repeat them while the official app must stay signed in.
  Web-mode QR tests did not invalidate the desktop session.
- **Local install state (2026-12-29)**: `dist\FeishuOpenClient` is the alpha.33 portable build with the
  current desktop session (verified 178 chats; SSE `frontier_connected`, `push_connected=true`). The
  desktop and Start Menu shortcuts were repointed to this alpha.33 portable launcher for the continued
  trial. The per-user Setup install (`%LOCALAPPDATA%\Programs\FeishuOpenClient`) is still alpha.30: the
  unsigned setup was blocked by Windows SmartScreen during the automated attempt, which was cancelled.
  Confirm SmartScreen manually if you want that install upgraded.
- **Desktop session refreshed (2026-12-30)**: desktop-mode QR research tests invalidated the live
  official desktop session and its imported copy twice. Each time the official app was re-logged in
  through its own QR flow (user-authorized phone scan), fully quit, the fresh cookie DB was
  re-imported into `demo/session.local.json` and the `dist\FeishuOpenClient` copy, and the official
  app was relaunched. Final verified state: official chat list loads; known file download HTTP 200 /
  27,631,588 bytes; read-only smoke-test 14/14 and smoke-alpha5 25/25. The alpha.33 binaries
  themselves were not rebuilt.
- **Explicit user confirmation for the plugin phase**: pending. The user elected continued alpha.33 trial
  on 2026-12-29; plugins are not started.
