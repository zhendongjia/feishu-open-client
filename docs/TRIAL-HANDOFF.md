# Trial handoff — latest build v0.1.0-alpha.20

Status: latest public pre-release; automated checks green. Per user's instruction: **finish remaining features before trial**; plugins not started.

## Latest build

- Release: <https://github.com/zhendongjia/feishu-open-client/releases/tag/v0.1.0-alpha.20>
- Target commit: `1cf8a95800061c2f49a2eb3f46e932523b79a373` (see `evidence/release-alpha20-success.json`)
- Run from the repo (needs a valid local session; session files are ignored and never committed):
  - `npm start` → http://127.0.0.1:3377
  - headless UI regression: `npm run ui-smoke` (64 checks, needs allowSend=true session)
  - read-only regressions: `node demo/smoke-test.cjs` (14), `node demo/smoke-alpha5.cjs` (25) — both now refuse to run if `auth.allowSend===true` (preflight); use a read-only session
  - push: `node demo/test-sse.cjs`, `node demo/test-sse-reconnect.cjs`

## Last automated results (2026-12-27; Day 3 NOT claimed)

- UI smoke **64/64** (`evidence/ui-smoke-success.json`)
- smoke-test **14/14**, smoke-alpha5 **25/25** (read-only)
- SSE push confirmed (pos 302); Frontier reconnect → push confirmed (pos 303); both test messages recalled
- 14 offline tests; secret-scan PASS (183 files, 0 findings)
- Alpha.20 includes: mail send (3507 draftSend), task title edit (1050032 TODO_RICH_SUMMARY),
  calendar description (1002006 map), cloud doc body (client_vars block_map), plus all prior modules.

## What happens next

1. Finish the remaining feature gaps first (user asked not to start trial before features are complete):
   Doubao Work API transport (CUA tab is the only working access today), cloud doc editing/table cell expansion, etc.
2. After features are complete: multi-day trial (`docs/TRIAL.md`; Day 3 is still blank — current clock is 2026-12-27).
3. Explicit user confirmation after trial → only then start the plugin phase.

## Known blockers / pending (documented, not claimed)

- **豆包工作**: desktop CUA opens the tab with existing login, but no API transport yet. feed.v1 `GetDoubaoWorkList(2561)`
  is a client registry not `/im/gateway` (command not found); partition `.doubao.com passport_access_token` v10 fails both
  Local State DPAPI keys; no Feishu CDP port. Evidence: `doubao-work-feed-probe.json`.
- **Service desk detail**: `13008 PullOncallsByIDs` via `/api/oncall_detail?id=`, enriched `/api/oncalls`, 工作台 `#oncalldlg`, CLI oncall-detail; UI smoke 64.
- **Instant meeting create**: 2205 CREATE_VIDEO_CHAT self-only MEET + 2315 FORCE_LEAVE (history MEETING_END); `/api/vchat_create|vchat_leave`, UI `#newmeetbtn/#newmeetleavebtn`, CLI `vchat-create|vchat-leave`; UI smoke 64. Two self-test history entries remain.
- **Service desk entry**: 13002 PutOncallChat → chatId 7295990999992696836（石头百事通）; `/api/oncall_enter`, UI `#oncallenterbtn`, CLI `oncall-enter`; UI smoke 64.
- **DOCX title rename**: `/space/api/doc.v2/update_title {token,obj_type:22,title}`; `/api/doc_title_update`; UI doc dialog `#doccrenamebtn`; CLI `doc-rename`; UI smoke 64.
- **TRASH permanent empty solved**: 3507 `multiThreadsPermanentlyDelete` with `isFromRpc:true` + all messageBizIds; `/api/mail_empty_trash`, UI 清空已删除, CLI `mail-empty-trash`; TRASH now 0 (13 self-test mails permanently deleted).
- Calendar description fixed via 1002006; cloud doc body reads via client_vars mode=7; 46/46 tables now rendered as Markdown from table_cell blocks.
- Task title edit works via 1050032; 1050100 still blocked. 81 completed todos preserved.
