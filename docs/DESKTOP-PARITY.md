# Desktop parity matrix — Feishu desktop 8.12

Observed from the signed-in official Feishu desktop window on 2026-12-27 (main window only;
no chat content copied here). This is the working backlog for "understand and implement the
official desktop client features". **Desktop cookie session is the reference credential.**
The optional QR web login is not a parity criterion (its web-only 403 is documented separately).

Legend: ✅ implemented + verified with desktop session · 🟡 partial/API-only · ⬜ not started

## Shell modules (left rail)

| Module | State | Notes |
|---|---|---|
| 消息 | ✅ | chat list, full history, search, send, upload, media, reactions, threads |
| 邮箱 | 🟡 | overview (12 labels/5 folders, 822/913), paged list 3604+3791, body 3665 plaintext 1000 + **HTML→text full 1938**, dialog 展开全文, CLI mail-read --full; **状态写 3505** + `POST /api/mail_status` + UI 标为已读/未读/归档/取消归档/删除/恢复 (threadBizId only; old/new MailStatus from labels); UI smoke 70 incl read-toggle click+restore, archive/unarchive, delete→TRASH, 恢复→INBOX; CLI mail-status via 3662 thread_meta; **client mail send via 3507 MAIL_ADD_CHANGE change.draftSend (MailMessageFull) → SENT/DELIVERED/smtpMessageId**, `/api/mail_send`, UI 写邮件 + cc/bcc/正文 + `#mailcomposedlg`, CLI `mail-send`, UI smoke 70; mail list summaries chunk 20 ids fixes 3791 400; CUA official UI send also verified; 3510 dead, 3609 not used; 8 self-test mails remain in own TRASH (permanent empty not completed); **permanent empty TRASH** via 3507 multiThreadsPermanentlyDelete isFromRpc:true + all messageBizIds; `/api/mail_empty_trash`; UI 清空已删除 `#mailemptytrashbtn`; CLI `mail-empty-trash`; TRASH now 0; UI smoke 70 |
| 日历 | 🟡 | API/CLI + full sync active 2083 (raw 2467 incl tombstones; server filters isDeleted; month view fixed); 日历 dialog + detail + **月视图** + **新建/编辑/删除事件** + **全天 checkbox** (isAllDay, normalized midnight); gateway 1002003/1002004/1002005 (update needs calendarEventRef.id); CLI calendar-create|update|delete|rsvp|new|delete-calendar|move; UI smoke 70; **RSVP 1020002** ACCEPT/TENTATIVE/DECLINE via `/api/calendar_rsvp` + UI buttons (needs attendees self; add_self_attendee for tests; plain self event → 400); **new calendar** 1001004 (creatorUserId; selfAccessRole OWNER), delete 1001005; **move 1010044** uid=uniqueKey → writable destination (new owned calendar) verified; UI 新建日历/删除当前日历 buttons; **event description** via 1002006 MGetEventsWithIds map (`/api/calendar_event_detail?ref_id=`; 1010048 list lacks desc), UI `#calnewdesc` + detail `#caldesc` + edit prefill; `/api/calendars` filters isDeleted |
| 视频会议 | 🟡 | header 会议 view aggregates 3 calendars → 18 events / 17 unique meetings, all with https meeting_url + 9-digit meetingNo; event detail + 加入会议; **instant meeting via 2205 CREATE_VIDEO_CHAT** (self-only MEET; old request schema/new response schema) + 2315 FORCE_LEAVE → history MEETING_END; `/api/vchat_create|vchat_leave`; UI `#newmeetbtn`/`#newmeetleavebtn`; CLI `vchat-create|vchat-leave`; UI smoke 70; 89301 GetMeetingURLInfo adds `meeting_url` (https://vc.feishu.cn/j/<no>) + UI `#newmeetjoinurl` |
| 云文档 | 🟡 | recent docs 20 + owner 20/20 + **7 知识库/92 roots/92 nodes** + 云盘根 21 folders/124 objects; `/api/docs_tree|drive_root`, dialog, CLI; **body read** via `/space/api/docx/pages/client_vars?id=<obj_token>&mode=7&limit=239&cursor=` (param `id`; block_map/block_sequence; 10 pages/2330 blocks (incl. 648 table_cell) → 34123 chars), `/api/doc_content?token=` (wiki m_get_node resolve), UI 查看正文 `#doccontentdlg`, CLI doc-content, UI smoke 70; 46/46 tables rendered as Markdown (rows_id×columns_id→cell_set.block_id→cell child text); one copy set L2 内部 via sec_label/update/v2; **DOCX title rename** via doc.v2/update_title {token,obj_type:22,title}: `/api/doc_title_update`, UI `#doccrenamebtn`, CLI doc-rename; block editing pending; **doc comments read** via /api/comment/commentid/all + comment/batch → /api/doc_comments + UI/CLI (5 comments verified); comment write not implemented |
| 通讯录 | 🟡 | 84 org tree: 1 dept, 7 users + leader = 8; 5008 personal contacts 5; header 通讯录 dialog + 资料卡; CLI contacts; profile/member list as before |
| 收藏 | ✅ | list PULL_FAVORITES(503), add PUT_FAVORITE(500), remove REMOVE_FAVORITE(502), merge PUT_MERGE_MESSAGE_FAVORITE(504); decoded summaries; UI dialog + message toggle + 收藏选中; CLI all |
| 工作台 | 🟡 | 1103804 widgets 17 (4/7/6) with appLink + 1060015 left nav **11 localized names** (17-locale map; 豆包工作/多维表格/...); 工作台 dialog + CLI `workbench|nav-order`; nav links not returned |
| 任务 | 🟡 | list 1050006 + create 1050030 + complete 1050103 + delete 1050101 + **uncomplete** 1050103 (omit todoOperationType, assigneeIds:[self]; any op enum → 500) + **edit title** 1050032 TODO_RICH_SUMMARY (BYTES RichContent, source preserved; DOCX works; per-task canEditCommitKeys17; `can_edit_title`) ; `POST /api/todo_update`, UI 编辑, CLI todo-edit; `/api/todos` prefers richSummary.OriginText; UI 新建/标记完成/标记未完成/编辑/删除; 1050100 still 500 source TODO/DOCX; UI smoke 70 |
| 多维表格 | 🟡 | **webcontent transport** (web cookie): recent 15 bases → 7 tables / schema fields / views / 50-row paged grid; `/api/bitable_*`, header 多维表格 dialog, CLI bitable-*; record edits pending — CDP probe reaches real DOM 添加记录 form (not submitted); see bitable-dom-add-form-probe.json |
| 日程会议 | 🟡 | agenda dialog + clickable event detail (attendees/organizer/17 vchat meeting links + meetingNo); create/edit/delete + RSVP (接受/暂定/拒绝) now in 日历 dialog |
| 即时会议 | 🟡 | 89208 history 20 (14 MEET/6 CALL), 89209 detail (meetingNumber9), 89206 missed 721/720; shown in 会议 dialog + CLI; self-only create via 2205 CREATE_VIDEO_CHAT, leave 2315, join URL via 89301, UI/CLI (see 视频会议 row); broad invite/join controls not implemented |
| 话题群 | 🟡 | topic-group chat filter (THREAD_V2) + thread drill-down; no topic-group creation |
| 机器人 | 🟡 | bot chat filter earlier (4); full inventory 38 PULL_BOTS 96 with local search in 工作台 dialog + CLI bots |
| 服务台 | 🟡 | 13001 PULL_ONCALLS: 6 oncalls + 2 topOncalls; **13008 PULL_ONCALLS_BY_IDS** enriches businessHoursPeriodsMs/en/i18n via `/api/oncalls` + `/api/oncall_detail?id=`; 工作台 dialog oncall row → `#oncalldlg` detail; CLI `oncall-detail`; UI smoke 70; phone/chat empty in data; **13002 PutOncallChat entry** via `/api/oncall_enter` + UI `#oncallenterbtn` + CLI `oncall-enter` → chat 7295990999992696836（石头百事通）; UI smoke 70 |
| 豆包工作 | 🟡 | **desktop CUA opens 豆包工作 tab with existing login** (新工作任务/工作台/AI 同事/自动任务/插件·技能/资料库; search category; `ahalet://doubao-chat/...` links); web-API transport still blocked (passport token can't decrypt; www shell anonymous); 2026-12-27 re-probe: feed.v1 GetDoubaoWorkList(2561) is client registry not /im/gateway (command 2561 not found); 24 partition v10 cookies fail both Local State DPAPI keys; no CDP port; evidence doubao-work-feed-probe.json |

## Chat list filters (desktop left column)

Implemented UI filter bar: 全部 (164) / 未读 (85) / @我 (4 chats; 100 unread mentions) /
单聊 (44) / 群组 (120) / 话题群 (1) / 会议 (1) / 免打扰 (3) / 机器人 (4). Metadata: `/api/chats` →
`type`, `chat_mode`, `unread_count`, `is_muted`, `is_meeting`, `is_customer_service`;
`GET /api/unread_at` → `PULL_UNREAD_AT_MESSAGE_IDS(96)` + `PULL_MESSAGES_BY_IDS(8)`.
`GET /api/bot_chats` → Chatter.type (BOT/AI/DOUBAO) scan of 44 P2P chats = 4 bots (2.1s first, cached 5ms).

Still missing desktop filters: 标签, 已完成, 免打扰 sub-types, 日程会议/即时会议 distinction,
服务台, 分组. `userSetting.isRemind===false` was used as muted (3 chats).

## Chat header tabs

Desktop shows 消息 / 文件 / 云文档 / “+”.
- 消息 ✅
- 文件 ✅ tab filters FILE/FOLDER messages (self sample: 28 files; inline file cards + download too)
- 云文档 🟡 tab extracts Feishu doc links from message text (self sample: 2); full doc-card model pending
- “+” more panel ⬜

## Message actions

Implemented: reply, @ mention, quote reply, recall, read/unread, THUMBSUP + full 182-emoji picker,
local/server search, copy-on-selection (browser native), thread view, edited marker, pin/unpin
(new 8.12 pin protocol 5100/5102/5103/5112; `/api/pins|pin|unpin`; UI 置顶 + 📌 marker), and
forwarding: single (PUT_TRANSMIT_MESSAGE 51), merged (PUT_MERGE_FORWARD_MESSAGE 1201), UI
multi-select checkboxes + forward target dialog, and translation (TRANSLATE_MESSAGES_V2 126;
`/api/translate`, UI 翻译, CLI translate), and true in-thread replies (`isReplyInThread` +
thread 8111/8109 read protocol; thread view sends root_id=thread root and stays in topic),
and read receipts (`PULL_MESSAGE_READ_STATE 12`; `/api/read_state`, UI 已读回执, CLI read-state).
- Reaction details (谁回应了): PULL_REACTIONS(24) fetchUsers:true → userIds/chatterIds; UI
  right-click chip / 谁回应了 dialog, CLI reaction-users.
- Message detail dialog (`详情`: id/type/sender/time/thread/parent/reply/edit metadata + own read count)
  and copy text (`复制`, Clipboard API with fallback); chat member list dialog via `/api/chatters`
  (55-member group / 1 self; marks 我; header 成员 N); 资料 profile card from messages and member rows.
- Delete for me: REMOVE_MESSAGES_FROM_USER(1200) → isRemoved=true/content empty; `/api/remove_message`,
  UI 删除（仅自己）, CLI delete; messages expose is_removed/is_no_trace_removed.
- Save message as doc: DERIVE_MESSAGE_TO_DOC(900045) → docUrl/documentToken; `/api/derive_doc`,
  UI 存文档 + link dialog, CLI derive-doc; one self-test doc created (no doc-delete command found).
- Copy as image: client-side canvas → PNG → ClipboardItem (fallback downloads PNG); UI 复制图.
- Edit via `messages.EditMessageRequest` (cmd 900010) wired; test tenant admin denies editing.
- Remaining: message-info details; no-trace / group-admin delete pending. Feed-level mark unread solved via 1045 PATCH_FEED_CARD_UNREAD (1000 readback): `/api/chat_mark_unread`/`/api/feed_unread`, UI `#markunreadbtn`, CLI `chat-mark-unread|feed-unread`; UI smoke 70.

## Media / files

- Upload local image/file via cookie endpoint; send new key; download original with desktop session;
  image AES-GCM preview; file downloads verified (27,631,588-byte ZIP).
- Pending: file upload progress/cancel resume, chunked upload, image compression, voice/video
  playback, avatars in chat message lists (chat list avatars done), preview cards.
- QR web session FILE download 403/321001 is web-only; desktop session is the reference and works.

## Other desktop features to map next

- Global search categories: messages (type 5) + contacts (USER 1) + group chats (3) + docs (WIKI 7; DOC 6=0) + apps (8) via `/api/search_server?types=`; CLI `search-server --types`; UI `#searchscope` (smoke 70; read-only)
- Mentions/unread badges & notification center
- Chat info + group announcement dialog done (18 text announcements, 120 incl. doc links; 会话信息);
  per-chat DND toggle done (PATCH_CHAT_SETTING 60, `/api/chat_mute`, UI 免打扰/取消免打扰, CLI
  chat-mute; verified 3→4→3); still missing group rename/invite/leave/admin management and announcement editing
- Favorites, schedules, video meeting join/create, docs, tasks, bitable, bots, service desk
- Settings, theme, shortcuts, notifications, download center
- Right-click context menus and multi-window/detachable chat

## Notes

- Our current UI is a local web frontend fed by the reverse-engineered desktop gateway; "desktop
  parity" refers to matching the official desktop app's capabilities, not its web build.
- Each new module should get: protocol/API surface, read-only verification, integration, tests,
  and a parity-table status update.

- Sheets: V3 client_vars snapshot grid decode via `/api/sheet_grid` + CLI `sheet-grid` (12×8 sample 40 nonempty, 8 images, RichString); evidence sheet-grid-decode-success.json.
