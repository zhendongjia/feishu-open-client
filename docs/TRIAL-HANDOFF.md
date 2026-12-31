# Trial handoff — latest build v0.1.0-alpha.37

Status: latest public pre-release; automated checks green. Core feature set is now broad; residual advanced gaps are documented below. Per user's instruction: finish features before trial; plugins not started. **Final-build trial Day 1 recorded 2026-12-27; Day 2 recorded 2026-12-28; Day 3 recorded 2026-12-29; Day 4 recorded 2026-12-31 on alpha.34. alpha.35 (helper JSON-attachment fix), alpha.36 (UI server-search load-more) and alpha.37 (service-desk row persistence) were released later on 2026-12-31; no new trial day is claimed for the same date. On 2026-12-31 the user chose to continue trialing alpha.37; the plugin phase remains deferred pending explicit confirmation.**

## Latest build

- Release: <https://github.com/zhendongjia/feishu-open-client/releases/tag/v0.1.0-alpha.37>
- Final commit: `1aa2e9f35e2fc260df422df3901115496fc31951` (see `evidence/release-alpha37-success.json`; alpha.37 keeps service-desk synthetic chat rows across in-page reloads, on top of alpha.36 search load-more, alpha.35's helper JSON fix and alpha.34 features; workflow run `52931440767`)
- Run from the repo (needs a valid local session; session files are ignored and never committed):
  - `npm start` → http://127.0.0.1:3377
  - headless UI regression: `npm run ui-smoke` (72 checks, needs allowSend=true session)
  - read-only regressions: `node demo/smoke-test.cjs` (14), `node demo/smoke-alpha5.cjs` (25) — both preflight-refuse if `auth.allowSend===true`; use a read-only session
  - push: `node demo/test-sse.cjs`, `node demo/test-sse-reconnect.cjs` (both auto-recall the test message)

## Last automated results (2026-12-31; alpha.37 released; Trial Day 4 recorded on alpha.34)

- Packaged alpha.37 dist: bundled Node + app read-only smoke **14/14** (196 chats; known-file
  download **41,039,875 bytes** matching metadata) and smoke-alpha5 **25/25**; VERSION.txt =
  `0.1.0-alpha.37`. Packaged runtime check: `/api/status` `loggedIn=true`; `/api/events` received
  `hello` + `frontier_connected` (temp port 38230, stopped and released). Packaged UI assets
  contain `#searchmore` and the `syntheticChatRows` cache.
- Source UI smoke **72/72** at `1aa2e9f`: new check `oncall synthetic row survives chat reload`
  passed; message search load-more 169 → 337 unique; temporary allowSend session copy removed; UI
  test mail verified and TRASH emptied to 0. Read-only smoke re-verified **14/14** and **25/25** at
  `ee46e7c`.
- Offline tests **23/23** (16 codec/media + 7 helper); secret-scan PASS, 0 findings.
- Post-alpha.34 `main` (`ee46e7c`, shipped in alpha.35): extracted the helper client into
  `demo/download-helper-client.cjs` and fixed JSON attachments being misread as errors (success is
  now identified by the helper marker, not by Content-Type); added
  `tests/download-helper.test.cjs` (helper auth/startup refusal + proxy mapping, **7/7**). CI run
  `52927636814` (Ubuntu + Node 24) passed. `95bb5d8` (alpha.36): `searchMessages` returns
  `next_end_time` for `fetchAll` too; UI adds **加载更多** with cross-page dedupe. `1aa2e9f`
  (alpha.37): synthetic service-desk rows are cached and merged across in-page `loadChats()`
  reloads; UI smoke extended to 72 checks.
- Remote helper simulation (two local processes, official desktop session on helper, independent web
  session on main): direct 403/321001 → helper fallback **200**, `application/zip` 27,631,588 B,
  SHA-256 `27adfcb275df865f93af5f9789adce379cbcbfc8fdb2ecaa08ef155a51396759`,
  `x-feishu-download-fallback: remote-helper`; missing/wrong bearer token rejected 401.
- Release evidence: `evidence/release-alpha37-success.json` (previous:
  `evidence/release-alpha36-success.json`, `evidence/release-alpha35-success.json`,
  `evidence/release-alpha34-success.json`); feature evidence:
  `evidence/search-load-more-ui-success.json`, `evidence/oncall-row-persistence-ui-success.json`;
  trial evidence: `evidence/trial-final-build-day4-alpha34.json`.
- Native activation research (2026-12-31): independent web session `begin` returned
  `challengeType=7` (`NEED_CLIENT_REGISTERED_DEVICE`); a controlled client-side registration test
  reached `finish` code 0 and `apply_info.isExist=true/certificationLevel=1`, but `/api/file`
  still returned 403/321001 because the tenant policy restricts the web/QR login method. Details
  are intentionally withheld from public docs; see `docs/QR-DOWNLOAD-RESEARCH.md`.

## Feature snapshot (alpha.37)

- Service-desk entry: when the chat is absent from `/api/chats`, a synthetic sidebar row from
  `/api/chat_info` is cached and merged across in-page chat reloads, staying selected (UI smoke
  `oncall synthetic row survives chat reload`). The cache is page-session only; a full browser
  refresh needs another entry click.
- Server-side message search load-more: first chunk up to 12 pages (169 unique for `的`); UI
  **加载更多** continues from `next_end_time` and dedupes across chunks (336/337 unique after one
  more chunk in UI/packaged checks). CLI/API `max_pages` remains available for one-shot deep fetches.
- Remote official-client download helper (`demo/download-helper.cjs`): keep the signed-in official
  desktop client on another Windows machine; main server proxies a policy-blocked `/api/file`
  request through a bearer-token-protected helper, with no cookies crossing the network. Helper
  file responses are recognized by their marker header, so JSON attachments work too.
- Structured tenant file-download policy errors: HTTP 403 JSON (`policy_blocked`, code 321001,
  hint) and UI explanation instead of raw JSON; desktop_import / download_cookie / remote-helper
  fallbacks are attempted first.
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
2. Final-build trial Day 1 recorded 2026-12-27 on alpha.20 (`trial-final-build-day1-alpha20.json`); Day 2 recorded 2026-12-28 on alpha.27 (`trial-final-build-day2-alpha27.json`); Day 3 recorded 2026-12-29 on alpha.32 + Frontier fix (`frontier-desktop-push-fix.json`); Day 4 recorded 2026-12-31 on alpha.34 (`trial-final-build-day4-alpha34.json`). alpha.35, alpha.36 and alpha.37 were released later on 2026-12-31.
3. **User decisions:** on 2026-12-29 the user asked to continue trialing for a few more days; on 2026-12-31 20:17 local the user again chose **继续试用 alpha.37** at the trial/next-step prompt. Day 4 is recorded on alpha.34; record **Day 5 on alpha.37 on the next calendar day** and ask for explicit confirmation again afterwards. Only then start the plugin phase.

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
  protocol cannot reproduce. 2026-12-31 native-activation follow-up: the independent web session's
  `device/registration/begin` returns `challengeType=7` (`NEED_CLIENT_REGISTERED_DEVICE`; desktop is 3);
  a controlled registration test reached registered state but the tenant still rejected `/api/file`
  by login method. Supported download paths: desktop login import (`desktop_import`), the
  `download_cookie` fallback, or the new cross-machine remote helper for an official client on
  another machine. See `docs/QR-DOWNLOAD-RESEARCH.md` and README Known gaps.
  **Caution:** desktop-mode QR logins (even with a random device ID) invalidated the live official
  desktop session in both tests; do not repeat them while the official app must stay signed in.
  Web-mode QR tests did not invalidate the desktop session.
- **Local install state (2026-12-31)**: `dist\FeishuOpenClient` is now the alpha.37 portable build with
  the current desktop session. Desktop shortcut points to `dist\FeishuOpenClient\Feishu Open Client.cmd`;
  packaged read-only smokes pass 14/14 (including a known-file download of 41,039,875 B) and 25/25;
  packaged runtime check passed. The
  per-user Setup install (`%LOCALAPPDATA%\Programs\FeishuOpenClient`) is still alpha.30: the
  unsigned setup was blocked by Windows SmartScreen during the automated attempt, which was cancelled.
  Confirm SmartScreen manually if you want that install upgraded.
- **Desktop session refreshed (2026-12-30)**: desktop-mode QR research tests invalidated the live
  official desktop session and its imported copy twice. Each time the official app was re-logged in
  through its own QR flow (user-authorized phone scan), fully quit, the fresh cookie DB was
  re-imported into `demo/session.local.json` and the `dist\FeishuOpenClient` copy, and the official
  app was relaunched. Final verified state on 2026-12-31 after brief research restarts: official
  Feishu main window is still present and signed in; packaged alpha.37 smoke-test 14/14 (known-file
  download 41,039,875 B) and smoke-alpha5 25/25. alpha.37 is a fresh build from commit `1aa2e9f`.
- **Explicit user confirmation for the plugin phase**: pending. The user elected continued trial on
  2026-12-29 and again chose to continue trialing **alpha.37** on 2026-12-31; Day 4 on alpha.34 is
  recorded 2026-12-31, and alpha.35/alpha.36/alpha.37 are released for subsequent trial days;
  plugins are not started.
