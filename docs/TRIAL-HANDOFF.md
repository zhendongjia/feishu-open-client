# Trial handoff — latest build v0.1.0-alpha.32

Status: latest public pre-release; automated checks green. Core feature set is now broad; residual advanced gaps are documented below. Per user's instruction: finish features before trial; plugins not started. **Final-build trial Day 1 recorded 2026-12-27; Day 2 recorded 2026-12-28; Day 3 + explicit confirmation pending.**

## Latest build

- Release: <https://github.com/zhendongjia/feishu-open-client/releases/tag/v0.1.0-alpha.32>
- Final commit: `34a1cf91e3d0ed1df71dda91710ef4612d554289` (see `evidence/release-alpha32-success.json`; alpha.32: Windows desktop login import / file-download fix)
- Main docs commit: `aabb6208303749623a80c20f05273a6dd97fc4dc`
- Run from the repo (needs a valid local session; session files are ignored and never committed):
  - `npm start` → http://127.0.0.1:3377
  - headless UI regression: `npm run ui-smoke` (64 checks, needs allowSend=true session)
  - read-only regressions: `node demo/smoke-test.cjs` (14), `node demo/smoke-alpha5.cjs` (25) — both preflight-refuse if `auth.allowSend===true`; use a read-only session
  - push: `node demo/test-sse.cjs`, `node demo/test-sse-reconnect.cjs` (both auto-recall the test message)

## Last automated results (2026-12-28; Final-build Trial Day 2 recorded on alpha.27; Day 3 pending)

- UI smoke **70/70** (`evidence/ui-smoke-success.json`)
- smoke-test **14/14**, smoke-alpha5 **25/25** (read-only session, preflight guard active)
- 14 offline tests; secret-scan PASS (200 files, 0 findings)
- SSE push **pos 304**, Frontier reconnect **pos 305** (alpha.20); after auto-recall fix rerun 306/307 both DELETED; test scripts now auto-recall after push
- TRASH 0; INBOX self-test hits 0
- Fresh audit evidence: `final-build-audit-alpha20.json`

## Feature snapshot (alpha.20)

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
2. Final-build trial Day 1 recorded 2026-12-27 on alpha.20 (`trial-final-build-day1-alpha20.json`); Day 2 recorded 2026-12-28 on alpha.27 (`trial-final-build-day2-alpha27.json`); continue Day 3 (`docs/TRIAL.md`; old Day 1/Day 2 were pre-feature builds; old Day 3 blank).
3. Explicit user confirmation after trial → only then start the plugin phase.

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
- Trial Day 3 + explicit confirmation pending; plugins not started.
