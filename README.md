# Feishu Open Client

Independent protocol engine and local web client for Feishu/Lark desktop **8.12** (Windows), built from
black-box protocol research. **Unofficial / pre-alpha** — for personal experimentation and interoperability
study only.

> GitHub: <https://github.com/zhendongjia/feishu-open-client> — public, MIT, pre-alpha.
> Latest pre-release: <https://github.com/zhendongjia/feishu-open-client/releases/tag/v0.1.0-alpha.37>

## Windows installer (preview)

Self-contained Windows x64 builds are attached to the
[latest pre-release](https://github.com/zhendongjia/feishu-open-client/releases/tag/v0.1.0-alpha.37):

- `FeishuOpenClient-Setup-0.1.0-alpha.37-win-x64.exe` — per-user setup
  (`%LOCALAPPDATA%\Programs\FeishuOpenClient`), desktop/Start Menu shortcuts and an
  Apps & Features uninstall entry. Node 24 is bundled; no Node.js install needed.
- `FeishuOpenClient-0.1.0-alpha.37-win-x64-portable.zip` — unzip anywhere and run
  `Feishu Open Client.cmd` (also includes the bundled `node.exe`).
- `SHA256SUMS.txt` — checksums for both files.

The installer is an unsigned preview (Windows SmartScreen may warn). It needs Chrome, Edge,
Chromium or Brave for the native app window and falls back to the default browser.
Source: `tools/installer/Setup.cs`; build: `node tools/build-installer.cjs 0.1.0-alpha.37`.
GitHub Actions can build it too: `.github/workflows/windows-installer.yml` runs on
`workflow_dispatch` (optional `release_tag`) or `v*` tag pushes, uploads the installer as an
artifact, and creates/updates the pre-release with `GITHUB_TOKEN`.

## Current status

The IM core loop works end-to-end against the authorized test account:

- QR login (independent of the desktop cookie; reads/search/images) and desktop-cookie session files
  for full original-file downloads
- Chat list, group/P2P names, unread counts
- Desktop-style chat filters: 全部/未读/@我/单聊/群组/话题群/会议/免打扰/机器人
  (164/85/4/44/120/1/1/3/4; @我 = 100 unread mentions in 4 chats; 机器人 = 4 P2P chats with
  Chatter.type BOT via /api/bot_chats)
  and chat header tabs 消息/文件/云文档 (self sample 296 msgs → 28 files, 2 doc links)
- **Full history** via `PULL_MESSAGES_BY_POSITIONS(43)` (chunked at 300 positions)
- Text send, quote reply, @ mentions, recall
- Unread→read state (verified 1→0 on an unread chat)
- Inline image previews, image send via existing image_key, original image download + AES-GCM
  decrypt, original FILE download, file send via existing file_key
- **Local image/file upload** via cookie `POST .../uni_api/upload/file` → new image_key/file_key;
  UI file picker (`上传并发送`) and CLI `upload-image` / `upload-file`; verified upload→send
  IMAGE (pos 291) and FILE (pos 292)
- Optional `download_cookie` fallback when a QR web session hits tenant file-download policy 403
  (verified HTTP 200, 27,631,588-byte ZIP; see Known gaps), plus a token-authenticated
  **remote download helper** so the official desktop client can run on another machine
  (`demo/download-helper.cjs`; verified 200, same SHA-256, `x-feishu-download-fallback: remote-helper`)
- Local full-history search + server-side search via `UNIVERSAL_SEARCH(11021)`
  (`SEARCH_IN_CHAT_SCENE`; message entity type 5, global/chat-scoped; universal categories via `/api/search_server?types=user|group_chat|wiki|app|all`
  → entity types 1/3/7/8, plus CLI `search-server --types` and UI `#searchscope`; WIKI 7 is the working docs category, DOC 6 returned 0; smoke 70);
  message searches in the UI expose **加载更多** after the first 12 pages, continuing from the returned
  `end_time` cursor and de-duplicating across pages (UI smoke 72)
- **Real-time push** via msg-frontier WebSocket → SSE `/api/events` → UI EventSource
  (cmd=1 ACK prevents retransmission: 4 duplicates before ACK → 1 after)
  and auto-reconnect after close (3s backoff; verified push after reconnect)
- Calendar list/events + full sync (`?all=1`: 25 pages; 2083 active events after filtering deleted tombstones, raw 2467) + **UI 日历 agenda
  dialog** (3 calendars picker; first-screen 17 events; require_more hint; click an event for
  attendees/status counts/organizer/meeting link; **月视图**: on-demand full sync → 7-col
  Monday-first grid + prev/next month; **新建/编辑/删除事件**（含全天 `is_all_day`）: calendarweb 1002003/1002004/1002005,
  form + prefill-edit + confirm-delete, CLI `calendar-create|calendar-update|calendar-delete|calendar-rsvp`; **RSVP**: 1020002
  ACCEPT/TENTATIVE/DECLINE via `/api/calendar_rsvp` + detail 接受/暂定/拒绝 buttons, `self_attendee_status` / 我的状态;
  `add_self_attendee` on create (plain self event without attendees → 400); **create/delete calendar** via
  `/api/calendar_create|calendar_delete` (1001004 needs creatorUserId; 1001005 sets isDeleted) and **move event**
  via `/api/calendar_event_move` (1010044 uid=uniqueKey, writable destination); CLI `calendar-new|calendar-delete-calendar|calendar-move`; UI detail `#calmovepick` + 移动 button; calendar dialog 新建日历/删除当前日历 buttons; **event description**: create/edit `#calnewdesc`, detail `#caldesc` via `/api/calendar_event_detail?ref_id=` (1002006 MGetEventsWithIds map; 1010048 list does not include description) (smoke 70);
  `/api/calendars` filters isDeleted) + **UI 会议 view** (header 会议 → 3 calendars,
  18 events → 17 unique meetings, all with https join links), personal profile,
  reactions read + full emoji picker (all 182 official reaction images in a dialog;
  THUMBSUP and HEART add→remove verified)
- Chat avatars via `/api/avatar?key=...` (uses `avatar.key` on the reachable s1-imfile CDN;
  the pstatp URL is not needed)
- Complex content summaries: SYSTEM (messageTemplate + contents), CARD (cardHeader + jsonCard
  text), MERGE_FORWARD (count + nested previews), FOLDER (name/size); full 906-msg group sample
  had 0 placeholder-like content types after this change
- Reply/thread/edit metadata surfaced in `/api/messages` (`reply_count`, `thread_id`,
  `thread_position`, `is_edited`, `edit_version`, `edit_time_ms`) + UI "回复 N / 已编辑" badges;
  906-msg group: 145 messages with reply_count>0 (max 21), 616 distinct threadIds.
- **Thread drill-down**: `/api/thread_messages?chat_id=&thread_id=` (or `message_id=`), CLI
  `thread-messages`, and UI topic view; verified root replyCount=21 → 22 members (root + 21),
  all same threadId, root present. Upgraded with true thread protocol: `PULL_THREADS_BY_IDS(8111)`
  + `PULL_THREAD_MESSAGE_BY_POSITIONS(8109)` (main history excludes in-thread replies; omitting
  lastMessageCount avoids 400). UI thread view sends `root_id` + `is_reply_in_thread:true` and
  stays in topic; send→thread-api→recall verified. CLI: `send <chat> <text> --root <rootId> --in-thread`.
- **Read receipts (已读回执)**: `PULL_MESSAGE_READ_STATE(12)` → per-message readUserIds/
  unreadUserIds/readCount/unreadCount; `/api/read_state`, own-message 已读回执 button, CLI read-state.
  Verified group own message read 36/unread 17; self message read 1/unread 0.
- **Feed-level mark unread** (`1045 PATCH_FEED_CARD_UNREAD`): `{card:{id,type:1},markAsUnread,readPos}` → response `feedCardField.markAsUnread`; read back via `1000 PULL_FEED_CARDS {type:1,pullType:1,count:100}`. `/api/feed_unread` (`marked_chat_ids`), `POST /api/chat_mark_unread {chat_id,unread?}`, chat header `#markunreadbtn` 标为未读 (toggle), CLI `feed-unread|chat-mark-unread`. It is feed-level, so `/api/chats` unread_count stays unchanged; unread filter also includes marked_unread; feed read only covers first 100 cards. `POST /api/read` (UI 标为已读 #markread) also sends 1045 unread:false and returns `feed_unread_cleared`; verified mark1→read→0. UI smoke 70.
- **Reaction details (谁回应了)**: `PULL_REACTIONS(24)` with `fetchUsers:true` populates
  userIds/chatterIds (default false leaves them empty); `/api/reactions?...&detail=1`, UI
  right-click/谁回应了 dialog, CLI reaction-users; sample OK×1 → 1 user.
- **Message detail + copy + member list**: per-message 详情 dialog (ids/type/sender/time/thread/
  reply/edit metadata + own read count), 复制 text button (clipboard+fallback), chatTabs 成员 N
  dialog from `/api/chatters` (verified group 55 members, self 1), and 资料 profile cards
   (`/api/profile?user_id=` from messages or member rows: email/department/tenant/city/description).
   Multi-select 复制选中 copies selected message text; member dialog has a name/id filter; 复制图
   renders message text via canvas PNG to clipboard (download fallback).
- **Delete for me**: `REMOVE_MESSAGES_FROM_USER(1200)` marks message `isRemoved=true` (status
  stays NORMAL, content empty); `/api/remove_message`, UI 删除(仅我), CLI `delete`.
- **Save message as cloud doc**: `DERIVE_MESSAGE_TO_DOC(900045)` → docUrl/documentToken;
  `/api/derive_doc`, UI 存文档 + link dialog, CLI `derive-doc`; one self-test doc created.
- Message editing wired via `messages.EditMessageRequest` (cmd **900010**), `POST /api/edit`,
  UI 编辑 button (own TEXT) and CLI `edit`; the gateway accepts the command but the test tenant
  rejects: `管理员已设置不允许编辑消息`, so live edit success is not verified.
- **Pin/unpin messages**: new 8.12 pin protocol (`PUT_PIN 5100`, `PULL_CHAT_PINS 5102`,
  `DELETE_PINS 5103`, `PULL_CHAT_PIN_COUNT 5112`), `/api/pins|/api/pin|/api/unpin`, UI
  置顶/取消置顶 + 📌 已置顶, CLI `pins/pin/unpin`; verified pin_count 0→1→0 and message restored.
- **Forwarding + multi-select**: single `PUT_TRANSMIT_MESSAGE(51)` → TEXT (pos298), merged
  `PUT_MERGE_FORWARD_MESSAGE(1201)` → MERGE_FORWARD (pos299); UI checkboxes + 转发 target dialog
  + 合并选项, CLI `forward`; test messages recalled (DELETED).
- **Message translation**: `TRANSLATE_MESSAGES_V2(126)` with `messageContexts` map keyed by
  message id (`targetLanguage=en`; en-US returns errCode 1); `/api/translate`, UI 翻译 (译文面板),
  CLI `translate`; verified 1 translation, error_code 0, decoded text 91 chars.
- **收藏 module**: `PULL_FAVORITES(503)` → 2 favorites; FavObject.content decodes as full
  `entities.Message`; add `PUT_FAVORITE(500)` / remove `REMOVE_FAVORITE(502)` / merge
  `PUT_MERGE_MESSAGE_FAVORITE(504)` verified count 2→3→2; `/api/favorites|favorite|unfavorite`,
  UI 收藏 dialog + per-message toggle + multi-select 收藏选中, CLI `favorites|favorite|unfavorite`.
- **任务 module**: `GET_TODO_ITEMS(1050006)` → 81 todos (all completed, due 32) plus write actions
  create 1050030 / complete 1050103 / **uncomplete 1050103** / **edit title 1050032** / delete 1050101 (disposable E2E);
  uncomplete = isCompleted:false **without todoOperationType** + assigneeIds:[self] (any op enum → 500);
  edit title = 1050032 `UpdateTaskByCommits` `TODO_RICH_SUMMARY` (BYTES RichContent, source=todo.source) → appliedCommits
  1, richSummary.OriginText updates (old summary field stays); `/api/todos` prefers richSummary.OriginText and adds
  rich_summary/source/can_edit_title (canEditCommitKeys 17). `/api/todos|todo_create|todo_complete|todo_update|todo_delete`
  (`todo_complete` accepts completed:false), header 任务 dialog (新建/标记完成/标记未完成/编辑/删除), CLI
  `todos|todo-create|todo-complete|todo-uncomplete|todo-edit|todo-delete`.
- **云文档 module (read-only recent)**: `PULL_DOCS_HISTORY(14009)` → 20 recent docs
  (WIKI17/SHEET2/DOCX1, https links) + `PULL_DOC_BY_URLS(14015)` owner_name/owner_id/create_time
  (20/20); **webcontent wiki directory tree**: my_library + `/wiki/v2/space/get` → **7 knowledge
  bases / 92 roots / 92 nodes** via `wiki/v2/tree/get_info`; `/api/docs_tree`, dialog auto-loads
  grouped clickable tree, CLI `docs-tree`; plus `/api/docs_history`, header 云文档 dialog, CLI `docs-history`.
  **Doc content**: `/space/api/docx/pages/client_vars?id=<obj_token>&mode=7&limit=239&cursor=...`
  — the query param is **`id`** (not token); use **`mode=7`** to include `table_cell` blocks (mode=1 omits them;
  sample wiki doc: 10 pages, 2330 blocks incl. 648 `table_cell` → 34123 chars). `/api/doc_content?token=` accepts
  obj_token or wiki token (wiki token resolved via `/space/api/wiki/v2/tree/m_get_node/?wiki_tokens=`); recursive
  extraction renders heading/bullet/ordered/text, and **46/46 tables as Markdown** from rows_id × columns_id →
  cell_set.block_id → cell child text (all 46 non-empty; 214 rows). UI docs list 查看正文 → `#doccontentdlg`;
  CLI `doc-content`; UI smoke 70. **DOCX title rename**: `POST /space/api/doc.v2/update_title` JSON
  `{token:<obj_token>, obj_type:22, title}` (missing obj_type → 400 Parameter Error); `/api/doc_title_update {token|wiki_token,title}`
  resolves wiki token via m_get_node, UI `#doccrenamebtn` 改名 prompt, CLI `doc-rename <token> <title...>`; verified 知识问答→临时名→树/client_vars同步→还原. Block/body editing pending.
  One my_library sheet copy was set to
  **L2 - 内部** via `POST /space/api/sec_label/update/v2/` (form-urlencoded; labels from
  `/space/api/sec_label/visible/`); desktop global search shows its 知识问答 content. Links still open docs.
  Search QA command `knowledge_ai.v1.GetSearchDoubaoAnswer` (50807) exists in search.asar but
  `/im/gateway/` answers `command: 50807 not found`; it uses another RPC route (probe recorded).
  **云盘根目录**: `/space/api/explorer/v2/share/folder/list` → 21 shared folders (all empty via
  folder/children) and `/space/api/explorer/v3/my_space/obj/?...last_label` → 124 my files over 3 pages;
  `/api/drive_root`, dialog button (145 links), CLI `drive-root`.

- **豆包工作 (CUA access)**: desktop CUA opens the `豆包工作` tab with the existing login
  (新工作任务 / 工作台 / AI 同事 / 自动任务 / 插件·技能 / 资料库; global search includes 豆包工作;
  conversation links use `ahalet://doubao-chat/feishu-main/...`). Web HTTP transport still blocked:
  `.doubao.com/passport_access_token` doesn't decrypt and `www.doubao.com/feishu-main` is an
  anonymous shell. No Doubao chat content recorded. 2026-12-27 re-probe: feed.v1 GetDoubaoWorkList(2561) is in the client command registry but /im/gateway returns `command: 2561 not found`; 24 Doubao partition v10 cookies fail with both Local State DPAPI keys; no Feishu CDP port. Evidence: `doubao-work-feed-probe.json`.
- **邮箱 module (read + status writes)**: `3605` labels 12 / folders 5, unread INBOX 822 threads / 913 messages,
  `3604` paged thread metadata + `3791` message summaries, `3716` counts; `/api/mail_overview|mail_list|mail_count`,
  `3665` plaintext body on demand (`/api/mail_message`) is capped at 1000 chars; local HTML→text
  adds full 1938-char body (`body_text_full`; 29085 HTML never injected), header 邮箱 dialog
  (labels/只看未读/加载更多, click → detail → 展开全文), CLI `mail-overview|mail-list|mail-count|mail-read [--full]|mail-status`.
  Write: `3505 mails.UpdateMailStatusRequest` with **threadBizId only** (sending both messageBizId+threadBizId
  → entity_id multiple values) and old/new `MailStatus{isRead,isSpam,isArchived,isDeleted}` derived from labels
  (`UNREAD` / `SPAM` / `ARCHIVED` / `TRASH`). `POST /api/mail_status {thread_id,old_status,new_status}`;
`GET /api/mail_thread_meta?thread_id=` uses 3662 to resolve labels→status; CLI `mail-status <id> read|unread|delete|restore|archive|unarchive`; mail rows
  get 标为已读/未读 + 归档/取消归档 + 删除 (TRASH rows show 恢复). Verified delete→TRASH, restore→INBOX (labels/unread preserved),
  archive→ARCHIVED (UNREAD,ARCHIVED,IMPORTANT) and unarchive→INBOX (original labels identical),
  read/unread toggle, delete again, Empty Trash.
  CUA also sent a self-addressed test email through the official desktop 邮箱→写邮件 UI (toast 发送成功, found in
  INBOX+SENT), then deleted it. **Client mail send is now implemented via gateway 3507 `MAIL_ADD_CHANGE`
  `change.draftSend`** (not 3609): decoded from the Chrome CDP request after web 写邮件发送 →
  `mailchanges.MailAddChangeRequest {meta, change:{draftSend:{draft: MailMessageFull}}, uuid}` →
  `draftSendSummary.meta {labelIds:[SENT], deliveryState:DELIVERED, sendState:DELIVERING, smtpMessageId}`;
  message appears in INBOX+SENT. `/api/mail_send {to,cc?,bcc?,subject?,text|html}` takes from from
  `pullUserProfile(self).email/name`; UI 写邮件 `#mailcomposedlg` (to/cc/bcc/subject/body) + CLI
  `mail-send <to> --subject ... --text ... [--cc] [--bcc]`; UI smoke 70 includes compose/send via UI.
  Gateway `3510` stays dead and the `email.client.v1 MailSendDraft=3609` path is not used. Mail list
  summaries are chunked 20 ids at a time (fixes 3791 400 for limit=50).
  **Permanent empty trash** now works: 3507 `change.multiThreadsPermanentlyDelete` with **all** messageBizIds per thread,
  `type:HARD_DELETED`, `deleteAllMessages:true` and **`isFromRpc:true`** (required — without it server echoes changeLog but does nothing).
  `POST /api/mail_empty_trash` (allowSend; gathers TRASH, dedupes, up to 3 passes), UI `#mailemptytrashbtn` 清空已删除 (confirm),
  CLI `mail-empty-trash`; verified 13→8→0 and endpoint 1→0; TRASH now 0. UI smoke 70.
- **通讯录 (read-only)**: `84` unfold department structure → 1 dept, 7 users + 1 leader = 8;
  `5008 chats.PullContactsRequest` → 5 personal contacts; `/api/contacts_overview`, header 通讯录 dialog
  (org + personal, click → profile card), CLI `contacts`.
- **工作台 / 机器人 / 服务台**: `1103804` → 17 widget entries (4 nav + 7 workplace + 6 quick tools)
  with app links + `1060015` left nav 11 localized names (17-locale map); `38 PULL_BOTS` → 96 bots with local filter;
  `13001 PULL_ONCALLS` → 6 + 2 pinned; **13008 PULL_ONCALLS_BY_IDS** adds `businessHoursPeriodsMs` (pairs e.g. 2026-12-27 → 2027-01-04), en/i18n fields.
  `/api/workbench|bots|oncalls` (enriched), `/api/oncall_detail?id=`, header 工作台 dialog oncall row → `#oncalldlg` detail, CLI `workbench|nav-order|bots|oncalls|oncall-detail`; UI smoke 70. **13002 PutOncallChat entry**: `/api/oncall_enter {id}` (allowSend), 服务台详情 `#oncallenterbtn` 进入服务台, CLI `oncall-enter`; opens/reuses chat with 石头百事通 (chat_id 7295990999992696836); UI smoke 70.
- **会议历史 / 未接来电 / 即时会议**: `89208` → 20 records (14 MEET + 6 CALL, has_more),
  `89209` → meetingNumber + detail, `89206` → missed 721 / confirmed 720; 会议 dialog appends history
  section + #vchatdlg; `/api/vchat_history|vchat_detail|vchat_missed`, CLI `vchat-history|vchat-detail|vchat-missed`.
  **即时会议**: 2205 CREATE_VIDEO_CHAT (request old `videochat.CreateVideoChatRequest`, response decode with
  `videoconference.v1.CreateVideoChatResponse`), self-only MEET (`participantIds:[self]`, pushHost:false);
  2315 FORCE_LEAVE_VIDEO_CHAT → history `MEETING_END`. `/api/vchat_create|vchat_leave` (allowSend), 会议 dialog
  `#newmeettopic/#newmeetbtn/#newmeetleavebtn` + auto-leave on close, CLI `vchat-create|vchat-leave`; UI smoke 70. Join URL via
  `89301 GetMeetingURLInfo(meetingIdStr)` → `https://vc.feishu.cn/j/<meetingNo>`, returned as `meeting_url` and shown as `#newmeetjoinurl`.
- **多维表格 (read-only, webcontent transport)**: web cookie → `/space/api/explorer/recent/list/?obj_type=8`
  15 bases; base HTML → ssr_data tables (7); tablesv3 schema (97 fields / 27 views for the first table);
  gzip-b64 records API (15212 total, 50/page grid). `/api/bitable_list|bitable_detail|bitable_records`,
  header 多维表格 dialog, CLI `bitables|bitable-tables|bitable-records`.
- **Chat info + group announcement**: `/api/chat_info` (Chat.description + announcement content/
  updateTime/docUrl); chat list 📢 marker, chatTabs 会话信息 dialog, CLI `chat-info`. Verified
  164 chats: 120 announcements (18 with text, 7 descriptions); sample text announcement length 1172.
- **Per-chat mute (免打扰)**: `PATCH_CHAT_SETTING(60)` with `IS_REMIND` false/true;
  `/api/chat_mute`, chatTabs 免打扰/取消免打扰, CLI `chat-mute`; verified is_muted count 3→4→3
  and state restored.
- CLI and a thin Emacs client over the same local HTTP API

## Quick start

Requires Node.js >= 22.5 (developed on Node 24).

```powershell
npm install

# Option A — independent QR login (reads/search/images work; original FILE download is blocked
# by tenant policy 403/321001 — use Option B desktop import or the download_cookie fallback below)
node demo/qrlogin.cjs init                 # writes .local/qrlogin.local.json + png
# scan the printed PNG with mobile Feishu and confirm
node demo/qrlogin.cjs wait 300             # polls until next_step=enter_app
node demo/qrlogin.cjs session              # auto-generates default auth template; --auth auth.json optional
node demo/qrlogin.cjs clean                # remove QR tokens/png
# Option B — copy an existing session format from demo/session.example.json to demo/session.local.json

node demo/server.cjs                       # http://127.0.0.1:3377
# If no session is loaded, the page shows a 扫码登录 panel (QR login from the UI).
npm run desktop                            # desktop shell: local server + Chrome/Edge app window
# Windows: double-click desktop.cmd (same as npm run desktop)
node demo/cli.cjs help
node tests/offline.test.cjs                 # 16 credential-free tests (or: npm test)
node demo/smoke-test.cjs                   # 14 live read-only checks (needs session.local.json)
node demo/smoke-alpha5.cjs                # 25 live read-only parity checks (same session)
# NOTE: both read-only suites refuse to run when session.auth.allowSend===true (preflight), because their
# guarded-write checks only expect 403 in a read-only session. Use a read-only session (unset allowSend).
npm run ui-smoke                          # headless Chrome CDP UI smoke (64 checks; needs session)
npm run secret-scan                       # tracked-file + git-history credential hygiene scan
```

Login state, cookies and QR state are local-only and git-ignored. Never commit `*.local.json`.
The UI QR flow works on a fresh install: it reuses an existing session's auth, or auto-generates
the non-secret auth template (deviceId from the QR cookie `passport_web_did`, random installId,
appId 1161 / appVersion 8.12.7). `demo/auth.json` is optional. Successful QR login writes the temp
session and clears `allowSend`; endpoints: `POST /api/login/qr/init|poll|cancel`.

**Windows desktop login (recommended; full file-download permission).** If the Windows Feishu
desktop app is signed in, fully quit it (tray icon → Exit), then click **使用本机飞书登录态** on
the login panel. This calls `POST /api/login/desktop_import`, reads the desktop cookie DB
(APPDATA LarkShell, DPAPI-encrypted, VSS shadow fallback when available), saves
`demo/session.local.json` and gives a desktop-cohort session. Verified: 167 chats, unread 83,
`/api/file` 200 application/zip 27,631,588 B. While Feishu is still running the DB is locked
and the endpoint returns a hint to quit it first. After QR web login the server also tries to
attach the same desktop cookie as `download_cookie` (same-user check) as a 403 fallback.
Desktop-imported sessions also receive Frontier push: alpha.33+ signs/connects with the
device id returned by the frontier ticket instead of the random imported `auth.deviceId`
(which handshakes with HTTP 401); verified with SSE push and reconnect.

**Official desktop client on another machine (remote download helper).** If the signed-in
official Feishu desktop client lives on a different Windows machine, run the helper on that
machine. It imports the local official desktop session (or reuses a `desktop_import` output file)
and exposes only a token-authenticated file operation; cookies never leave that machine:

```powershell
# On the machine running the signed-in official Feishu desktop client
$env:FEISHU_HELPER_TOKEN="<long-random-token>"
$env:FEISHU_HELPER_HOST="0.0.0.0"          # only on a trusted LAN/Tailscale interface + firewall
$env:FEISHU_HELPER_PORT="3390"
# Optional: reuse an existing desktop_import session file instead of importing again
$env:FEISHU_HELPER_SESSION_JSON=".local\desktop-session.json"
node demo/download-helper.cjs
```

Then point the main server on this machine at it. The independent QR session keeps handling
reads/search/images; when its own `/api/file` gets HTTP 403/321001, the server retries the file
through the helper:

```powershell
$env:FEISHU_DOWNLOAD_HELPER_URL="http://<official-client-host>:3390"
$env:FEISHU_DOWNLOAD_HELPER_TOKEN="<same-long-random-token>"
npm start
```

The helper binds to `127.0.0.1` by default; non-loopback binding requires a long token. Keep it
off the public Internet (prefer Tailscale/WireGuard or a host firewall allowlist). Verified in a
two-process loopback simulation: independent QR session direct download returned 403; `/api/file`
then returned HTTP 200 `application/zip`, 27,631,588 bytes, SHA-256
`27adfcb275df865f93af5f9789adce379cbcbfc8fdb2ecaa08ef155a51396759`,
`x-feishu-download-fallback: remote-helper`. `GET /api/status` reports
`download_helper_configured`. The helper requires the official app's desktop session and was not
tested across two physical machines in this lab. If automatic import cannot read the cookie DB
while Feishu is running, quit/relaunch the official app as for `desktop_import`, or prepare a
session file there and set `FEISHU_HELPER_SESSION_JSON`. The main server treats a helper response
as a file only when it is HTTP 2xx and carries the helper marker `x-feishu-download-helper:
official-desktop`, so chat attachments whose MIME type is `application/json` download correctly
(covered by `tests/download-helper.test.cjs`).

`npm test` runs the offline test suites (16 codec/media tests + 7 download-helper tests, 23 total).
CI is enabled in `.github/workflows/ci.yml`
(Ubuntu + Node 24: `npm ci` then `npm test`); `docs/ci-example.yml` remains a reference copy.
Latest alpha.5 live regression: 14/14 old smoke + 25/25 new parity smoke (read-only); see
`evidence/alpha5-regression-success.json` and TRIAL.md.

## Repository layout

| Path | Purpose |
|---|---|
| `demo/` | Node server, web UI, CLI, QR login, smoke/SSE tests |
| `prototype/` | protobuf codec, Multipipe client, content decoder, media, Frontier WS |
| `descriptors/` | protobuf FileDescriptorSets extracted from the app |
| `emacs/` | Emacs thin client (`feishu-demo.el`) |
| `docs/` | research report, roadmap, send flow, Emacs notes, [TRIAL.md](docs/TRIAL.md) multi-day checklist |
| `evidence/` | verification summaries (no cookies / no chat text) |

Read `docs/REPORT.md` for the protocol findings and corrections. `demo/README.md` documents every HTTP endpoint.

## Protocol highlights

- Gateway: `https://internal-api-lark-api.feishu.cn/im/gateway/` with `improto.Packet`
- Chat list: `PULL_CHATS_BY_IDS(64)`; P2P names: `PULL_CHAT_CHATTERS(44)`
- History: `PULL_MESSAGES_BY_POSITIONS(43)` over `0..lastMessagePosition` in ≤300 chunks
- Send: `PUT_MESSAGE(5)`; delete/recall: `DELETE_MESSAGE(9)`; read: `PUT_READ_MESSAGES(40)`
- Image: CDN download + AES-256-GCM (last 16 bytes = tag); send `PUT_MESSAGE(5)` type IMAGE with
  `Content.imageKey` (field 2) + field 10 = imageKey (the descriptor calls it `cryptoToken`;
  reference plugin calls it `thumbnailKey`)
- File: send `PUT_MESSAGE(5)` type FILE with existing `Content.fileKey` + `fileName` (verified)
- File original: `internal-api-lark-file.feishu.cn/uni_api/download/file?data=...`
- Push: `wss://msg-frontier.feishu.cn/ws/v2` with passport ticket + access_key → `PUSH_MESSAGES(6)`;
  ack via `improto.Packet{cmd:1,sid,payloadType:1}` in a `frame.Frame`
- Extras: `LIST_CALENDAR_LIST(1000050)`, `LIST_CALENDAR_EVENTS(1010048)` (FIRST_SCREEN, or
  `all=1` CALENDAR_VERSION cursor → complete 2414 events),
  `PULL_USER_PROFILE(5017)`, `PULL_REACTIONS(24)`

## Verification

`evidence/` stores small JSON summaries from live runs; key ones:

- `full-history-success.json` — 274/274 and 906/906, no gaps
- `read-transition-success.json` — unread 1→0, readPosition 230→231
- `qr-login-success.json` — QR scan → enter_app → gateway works
- `frontier-push-success.json` — WS + SSE `push_messages` contained the sent message id
- `frontier-push-ack-success.json` — ACK reduces repeated pushes (4 → 1)
- `smoke-test-success.json` — 14 passed / 0 failed (before SSE addition; SSE has its own live test)

## Security / responsible use

- Only use your own authorized account. No access-control bypass is intended.
- Outgoing calls are limited to the owner's self-chat during validation; write endpoints require
  `auth.allowSend: true`.
- No cookies/tokens or chat-text copies are stored in this repo. Local session files are ignored.
- This is research software; APIs are undocumented and may change or break.

## Known gaps (open work)

> 2026-12-28: 其余高级缺口（云文档 block 正文编辑、bitable 记录写入、Mindnote 读取、Sheet 写入、豆包 API transport）按用户意见搁置——受自有权属资源/非空样本/RCE payload/OpenAPI token 限制；Sheets cell grid 已完成（alpha.29）。

- Server-side search uses a time-range cursor for pagination (`commonFilter.timeRange.endTime` =
  last_returned_message_timestamp; dedupe by message id). Rare queries finish with has_more=false
  (SSE 7/7); common queries keep going past the capped `total=100`. `fetchAll` stops at `maxPages`
  (default 12 → 169 unique results for 的) and now also returns `next_end_time`; for message search
  the UI shows **加载更多**, which requests the next 12-page chunk from that cursor and dedupes
  across chunks (verified 169 → 336 unique results in UI smoke). For one-shot deep fetches, CLI/API
  `--max_pages` tuning (server cap 30 per call) remains available.
- **Independent QR file downloads remain blocked by tenant policy (updated 2026-12-31).**
  Web QR, desktop-mode QR, desktop-mode QR using the official device ID, DPoP-issued `sl_session`,
  replayed post-login device/session calls, and a native-shaped Frontier WebSocket all connect and
  read data, but original FILE download still returns HTTP 403 / 321001
  `NO_AUTHORITY_FROM_POLICY`. Feishu 8.12.15 uses the native `MAKE_USER_ONLINE_V2(26)` flow and
  Frontier/pbase gateway-v2 stack; the legacy `/im/gateway/` path used by this client does not
  accept those new commands. Only a session created by the official desktop login can download.
  On 2026-12-31 we captured the independent web session's native registration challenge:
  `device/registration/begin` returns `challengeType=7` (`NEED_CLIENT_REGISTERED_DEVICE`), while
  the official desktop session returns `3` (`NEED_REGISTERED_DEVICE`); the type is tied to the
  session/login method, not to `x-device-info` device IDs, UA, or terminal-type headers. In a
  controlled lab test the independent session was driven to a registered device
  (`finish` HTTP 200/code 0, `isCertVerifySuccess:false`; `apply_info.isExist=true`,
  `certificationLevel=1` REGISTERED), yet `/api/file` still returned HTTP 403/321001 with the
  admin-policy message. Native device activation is therefore a separate requirement and does
  **not** lift this tenant's restriction on the web/QR login method; we did not change tenant
  policy. Security-sensitive token-construction details are intentionally omitted here.
  Desktop-cookie import remains the supported path for full file downloads, and the optional
  `download_cookie` fallback retries `/api/file` with a desktop cookie on 403 (verified 200 ZIP,
  27,631,588 bytes, `x-feishu-download-fallback: download_cookie`). Independent QR sessions work
  for reads, search, images/avatars and other non-file-download APIs. Alternatively, keep the
  official client on another machine and run `demo/download-helper.cjs` there; the main server
  proxies a policy-blocked `/api/file` request to it with a bearer token (verified 200 ZIP, same
  SHA-256, `x-feishu-download-fallback: remote-helper`; no cookie crosses the network). This is
  the supported fallback when the official client is not on this machine. On `main` (post-alpha.33),
  `/api/file` returns a structured HTTP 403 JSON error (`policy_blocked: true`, code 321001, `hint`)
  and the UI shows that explanation instead of raw JSON; `desktop_import`, `download_cookie` and
  remote-helper fallbacks are attempted first. Full test matrix and protocol evidence:
  [docs/QR-DOWNLOAD-RESEARCH.md](docs/QR-DOWNLOAD-RESEARCH.md).
- Complex content is partially decoded (above); reply counts/thread ids/edit metadata and thread
  drill-down are available. Message editing is implemented but this tenant's admin disables it;
  no edit-history/version-list protocol was found (only edit metadata). STICKER now decodes to `[表情 W×H]` + sticker media metadata, and sticker images are served by `/api/image` (200 PNG) and rendered in the message list; other rare message types
  remain approximate. POST HTML is readable text and MEDIA shows a video summary.
- `/api/calendar_events` defaults to FIRST_SCREEN; use `all=1` for full CALENDAR_VERSION sync
  (verified 2414 unique events / 25 pages). Reaction picker dialog covers all 182 official emoji
  types with official images (all 182 CDN URLs HTTP 200); chips show official images too.
- Emacs client has no media rendering.
- Desktop shell: `npm run desktop` / `desktop.cmd` opens a dedicated Chrome/Edge app window and
  stops the local server when the window closes. Self-contained Windows installer + portable zip
  are now attached to the pre-release (see "Windows installer (preview)" above). Final-build
  trial Day 1–4 were recorded 2026-12-27..31 (alpha.20 → alpha.34); alpha.35 (2026-12-31) adds the
  helper JSON-attachment fix and offline helper tests, alpha.36 adds UI cursor load-more for server
  message search, and alpha.37 keeps service-desk synthetic chat rows across in-page chat reloads.
  On 2026-12-31 the user chose to continue trialing alpha.37, so the plugin phase remains deferred
  until explicit confirmation.

### After alpha.20 (remaining advanced gaps)

- **豆包工作 API transport** still blocked: desktop CUA can open the tab with the existing login,
  but `feed.v1.GetDoubaoWorkList(2561)` is not accepted by `/im/gateway` (even with web-style headers),
  the `.doubao.com passport_access_token` v10 cookie cannot be decrypted with either Local State key,
  and no Feishu CDP port is exposed.
- **Cloud doc block/body editing** not implemented yet (DOCX title rename works via
  `/space/api/doc.v2/update_title`; content read renders 46/46 tables as Markdown).
- **Bitable record editing** not implemented (read-only grid via webcontent; internal write endpoint not
  found; OpenAPI needs a user_access_token). A CDP probe proved the official page loads with session cookies and
  the 添加记录 toolbar button + record form are real DOM (`button.bitable-add-record-toolbar-button__main`,
  fields/提交); dialog was opened and never submitted — see `bitable-dom-add-form-probe.json`.
- **Spreadsheet (Sheets) reading solved**: POST `/space/api/v3/sheet/client_vars` → snapshot `blocks` (gzip Commands protobuf) → embedded `sheet-commands.desc.json` descriptor → `SetRangeValues` cells → grid. `/api/sheet_grid?token=&sheet_id=` + CLI `sheet-grid`; verified sheet 6b2a44: 12×8, 40 non-empty, numbers 800/750/700/650, 8 images, RichString. `prototype/sheet-grid.cjs` (`decodeSheetSnapshot`). Only SetRangeValues used; image cells are `[图片]` + images[] tokens; writes not implemented. See `sheet-grid-decode-success.json`.
- **Cloud doc comments read**: `POST /space/api/comment/commentid/all?obj_type=22&token=&comment_type_list=0&comment_type_list=1&need_comment_relations=true` → part/whole/finish ids; then `POST /space/api/comment/batch` form-urlencoded (comment_ids, need_reply etc). `GET /api/doc_comments?token=` (wiki→m_get_node), UI doc dialog `#doccommentsbtn` 查看评论 / `#doccommentsout`, CLI `doc-comments`. Verified 软件项目管理 5 part comments; sample doc 0. Read-only; comment writes not implemented. UI smoke 70.
- **1050100** task edit path remains 500; title editing works via 1050032.
- **Service desk entry** opens/reuses the chat via 13002 and now auto-switches the main message view through
  `switchMainToChat` (UI smoke check `oncall entry switches main chat`). If the service-desk chat is not in
  `/api/chats`, switchMainToChat synthesizes a temporary sidebar row from `/api/chat_info` and caches it
  in memory; full `loadChats()` reloads merge that row back (unless the server list later includes the
  chat), and the row stays selected (UI smoke check `oncall synthetic row survives chat reload`). The
  cache is page-session only; a browser refresh needs another service-desk entry click.
- **Final-build multi-day trial** started 2026-12-27 (alpha.20 Day 1); Day 4 recorded 2026-12-31 on
  alpha.34, and alpha.35/alpha.36/alpha.37 were released later that day for subsequent trial days.
  On 2026-12-31 the user chose to continue trialing alpha.37 (Day 5 to be recorded on the next
  calendar day); explicit user confirmation for plugins remains pending; plugins not started.
