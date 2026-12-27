# Feishu read-only standalone demo

This is the first standalone prototype (not Emacs, not DSH-specific) for the protocol work in
`labs/feishu-protocol`. It uses the verified multipipe read path:

`70007 PullChangeLists -> 70006 PullMultiPipePackets -> messages.PushMessagesRequest -> entities.Message`

## Run

1. Put your local session in `demo/session.local.json` (git-ignored; never commit it):

```json
{
  "cookie": "session=...; session_list=...; sl_session=...",
  "auth": {
    "userId": "<numeric user id>",
    "deviceId": "<x-lgw-device-id>",
    "installId": "<x-lgw-install-id>",
    "deviceType": "<x-lgw-device-type>"
  }
}
```

Or point `FEISHU_SESSION_JSON` to that file. The cookie/auth file is read only by the local server
and is never logged.

2. Start:

```
node demo/server.cjs
```

3. Open `http://127.0.0.1:3377` (default port 3377; use `PORT=...` to change).

## QR login (independent of the desktop cookie)

`demo/qrlogin.cjs` implements the web QR-login init/poll flow (`accounts.feishu.cn/accounts/qrlogin/*`,
`X-App-Id: 7`, `X-Device-Info: platform=websdk`, `X-Terminal-Type: 2`):

```
node demo/qrlogin.cjs init                 # write state + qrlogin.local.png under .local
# scan the PNG with mobile Feishu; mobile must confirm
node demo/qrlogin.cjs wait 300             # polls every 1.5s until next_step=enter_app
node demo/qrlogin.cjs session --auth auth.json   # cookie + auth -> demo/session.local.json
node demo/qrlogin.cjs clean                # delete temp token/cookies/QR
```

`auth.json` is `{ "auth": { userId, deviceId, installId, deviceType, appId, appVersion } }`.
If `demo/session.local.json` already has an `auth` block, `session` reuses it, so `--auth` can be omitted.
Flow verified end-to-end on 2026-12-26: poll status `1` (wait) → `2` (scanned) → `enter_app`
with `front_user_id`; the returned `session` + `session_list` cookies authorized gateway read
(`PullChangeLists(70007)` → 164 chats) and `/api/status → loggedIn:true`.
The temporary QR state/png/cookies are cleaned after login; never commit them.

### QR login from the web UI

When `/api/status` says `loggedIn:false`, the page shows a 扫码登录 panel. Endpoints:

- `POST /api/login/qr/init` → `{status,next_step,qr_data_url,has_auth_template}` (QR PNG as data URL;
  flow keys/cookies stay in server memory and are never returned)
- `POST /api/login/qr/poll` → status 1/2/5 or `{logged_in:true,user_id}` after `enter_app`
- `POST /api/login/qr/cancel` → discard the in-memory flow

On success the server writes the temp `session.local.json`, switches the in-process client to the
new cookie, clears `allowSend`, and restarts Frontier. It needs an auth template from the existing
session or `demo/auth.json` (copy `auth` from `session.example.json`; git-ignored).
Verified without a session: init → data:image/png URL (4138 chars), poll status 1, cancel, next poll 400.
Verified end-to-end with a real scan on 2026-12-26: enter_app → `logged_in:true`, user_id correct,
chats=164, self messages=289, session.local.json written, allowSend cleared, SSE
`frontier_connected` / push_connected=true.
The flow was also automated over wireless ADB (Lark `com.larksuite.suite`: + → 扫一扫 → 相册 →
QR → 授权登录), with phone Wi-Fi disabled and Tailscale adb (`100.64.33.14:5555`) still working.
QR redirect_uri is now `https://www.feishu.cn/messenger/` (same result as open platform redirect).
Caveat: with the QR **web** session the original FILE download returns HTTP 403 / 321001 admin
policy; tested cookie variants, csrf, added sl_session and redirect — still 403. Optional
`download_cookie` fallback (see `/api/file` below) now makes QR sessions download successfully
(HTTP 200, verified); desktop-cookie-only session still passes 14/14 smoke.

## CLI (generic tool adapter)

`demo/cli.cjs` is a zero-dependency CLI over the same HTTP API (set `FEISHU_DEMO_URL` if not on 3377):

```
node demo/cli.cjs help
node demo/cli.cjs status
node demo/cli.cjs chats
node demo/cli.cjs calendars
node demo/cli.cjs calendar-events [calendarId] [--limit N] [--all] [--max-pages N]
node demo/cli.cjs calendar-rsvp <calendarId> <key> <accept|tentative|decline> [--original-time N]
node demo/cli.cjs calendar-new <summary> [--description text] [--timezone TZ]
node demo/cli.cjs calendar-delete-calendar <calendarId>
node demo/cli.cjs calendar-move <calendarId> <key> <destinationCalendarId> [--original-time N]
node demo/cli.cjs profile [userId]
node demo/cli.cjs reactions <messageId...> | --chat <chatId>
node demo/cli.cjs messages <chatId> --tail 20
node demo/cli.cjs pins <chatId> | pin <chatId> <messageId> | unpin <chatId> <messageId>
node demo/cli.cjs forward <messageId...> --to <chatId> [--merge]
node demo/cli.cjs translate <messageId...> [--to en]
node demo/cli.cjs favorites [--count N]
node demo/cli.cjs favorite <chatId> <messageId...> [--merge] | unfavorite <favoriteId...>
node demo/cli.cjs todos [--count N]
node demo/cli.cjs docs-history [--count N]
node demo/cli.cjs docs-tree
node demo/cli.cjs drive-root
node demo/cli.cjs mail-overview
node demo/cli.cjs mail-list [--label INBOX] [--folder ID] [--unread] [--limit N] [--before TS]
node demo/cli.cjs mail-count [--label INBOX] [--folder ID] [--unread]
node demo/cli.cjs mail-read <messageId> [--full]
node demo/cli.cjs mail-status <thread_id> <read|unread|delete|restore|archive|unarchive>
node demo/cli.cjs mail-send <to> --subject S [--text T] [--cc A,B] [--bcc A,B] [--html HTML]
node demo/cli.cjs contacts
node demo/cli.cjs workbench
node demo/cli.cjs bots [filter]
node demo/cli.cjs oncalls
node demo/cli.cjs vchat-history [--limit 20]
node demo/cli.cjs vchat-detail <historyId>
node demo/cli.cjs vchat-missed
node demo/cli.cjs bitables
node demo/cli.cjs bitable-tables <token>
node demo/cli.cjs bitable-records <token> <tableId> [--view ID] [--limit N] [--offset N]
node demo/cli.cjs todo-create <text...>
node demo/cli.cjs todo-complete <guid>
node demo/cli.cjs todo-delete <guid>
node demo/cli.cjs chat-info <chatId>
node demo/cli.cjs chat-mute <chatId> on|off
node demo/cli.cjs thread-messages <chatId> <threadId> | --message <messageId>
node demo/cli.cjs edit <messageId> <newText...>
node demo/cli.cjs search <chatId> <query>
node demo/cli.cjs search-server <query> [--chat <chatId>] [--limit N] [--all] [--max-pages N] [--end-time N]
node demo/cli.cjs position <chatId>
node demo/cli.cjs send <chatId> <text> [--root <messageId>] [--at <userId>]
node demo/cli.cjs send-image <chatId> <imageKey> [--root <messageId>]
node demo/cli.cjs send-file <chatId> <fileKey> <fileName...> [--root <messageId>]
node demo/cli.cjs upload-image <localFile> [--name N] [--mime M]
node demo/cli.cjs upload-file <localFile> [--name N] [--mime M]
node demo/cli.cjs recall <messageId>
node demo/cli.cjs delete <messageId>
node demo/cli.cjs read <chatId>
node demo/cli.cjs read-state <chatId> <messageId>
node demo/cli.cjs image <chatId> <messageId> <outFile>
node demo/cli.cjs file <chatId> <messageId> <outFile>
```

Every command accepts `--json`. Write commands need `auth.allowSend: true` in the session.

## Smoke test

```
node demo/smoke-test.cjs
```

Starts its own server on port `SMOKE_PORT` (default 38200) and runs read-only checks against
`demo/session.local.json`: status, chats, titles, full history, position, local search, chatters,
calendars, calendar events, profile, image, file, plus verifies `/api/send` and `/api/recall`
return 403 without `auth.allowSend`. Set `SMOKE_CHAT_ID` to a chat that contains image/file
messages to exercise downloads. Latest run: 14 passed, 0 failed.

## What works now

- `GET /api/chats`: MESSAGE change-list sub identities + gateway `PULL_CHATS_BY_IDS(64)`
  -> real group chat names, type, member_count, unread_count and avatar metadata.
  P2P chats get their peer name from `PULL_CHAT_CHATTERS(44)` (self chat shows 我（自己）).
  Also exposes `chat_mode`, `is_muted` (userSetting.isRemind=false), `is_meeting`, `is_customer_service`.
  UI has desktop-style filters 全部/未读/@我/单聊/群组/话题群/会议/免打扰/机器人 (164/85/4/44/120/1/1/3/4).
- `GET /api/bot_chats`: scans Chatter.type (BOT/AI/DOUBAO) for 44 P2P chats via
  `PULL_CHAT_CHATTERS(44)`; returns `{checked_p2p,count,chat_ids,chats:[{chat_id,types}]}`.
  Verified 4 BOT chats (Chat flags isP2pAi/isP2pOfficialBotAi were 0, so chatter type is needed).
  Server caches 10min (first 2133ms, cached 5ms); UI 机器人 filter + 🤖 marker in chat list.
- `GET /api/unread_at`: `PULL_UNREAD_AT_MESSAGE_IDS(96)` (empty request returns 100 ids) +
  `PULL_MESSAGES_BY_IDS(8)` to map each unread @me message to its chat. Verified 100 message IDs
  → 4 chats (51/44/4/1), types 94 TEXT + 6 POST; UI filter `@我` and per-row `@我 N`.
- `GET /api/todos?count=100`: `todo.GetTodoItemsRequest(1050006)` {count,itemType:'DEFAULT',
  enableUserComplete:true} → 81 items (all completedMilliTime>0, due 32, hasMore=true). API returns
  guid/summary/completed_time/due_time/start_time/category; header 任务 dialog; CLI todos.
  Note: completedMilliTime is ms; dueTime seconds. startPosition/lastId did not change the page.
- `GET /api/docs_history?count=30`: `docs.PullDocsHistoryRequest(14009)` {beginTime:0,count} →
  `{docs, total, hasMore, nextTime}`; DocHistory fields url/docType/strDocType/title/docId/updateTime/
  openTime/... Verified 20 docs (total20, hasMore=false; WIKI17/SHEET2/DOCX1), all https; UI 云文档
  dialog renders links; CLI docs-history.
  Enriched via 14015 `docs.PullDocByURLsRequest {urls}` (url→Doc map); 20/20 owner_name/owner_id/create_time.
- `GET /api/docs_tree`: my_library (23 roots) + `/space/api/wiki/v2/space/get/?size=100&last_label=&pin_first=true`
  (6 shared spaces, has_more false) → 7 spaces; each `/space/api/wiki/v2/tree/get_info/?space_id=...`
  → root_count 92 / count 92 / node_count 106; dialog groups by space + 92 links; CLI docs-tree.
- 豆包工作 probe: 1060015 nav key `doubao` (豆包工作, native, SWITCH_MODE); local bundle entry
  `www.doubao.com/feishu-main`; `.doubao.com passport_access_token` in PartitionsV2 Cookies cannot be
  decrypted with either Local State key (v10 AES-GCM); direct page same anonymous shell → blocked.
- `GET /api/drive_root`: `/space/api/explorer/v2/share/folder/list` → 21 shared folders;
  `/space/api/explorer/v3/my_space/obj/?...&length=50&last_label=...` → 124 my files (3 pages 50+50+24);
  `my_space/folder` 0; `folder/children` for all 21 shared folders 0. 145 links; CLI drive-root.
- `GET /api/mail_overview`: 3605 labels/systemLabels 12 + userFolders 5 + unread map; 3667 sync status
  (INBOX unread 822 threads, 913 messages). `GET /api/mail_list?label=INBOX&unread=1&limit=20&before=ms`:
  3604 thread meta (page cursor OLDER_THAN) + one 3791 summary batch; no body fetched; verified 2-page
  paging overlap 0. `GET /api/mail_count`. UI 邮箱 dialog + CLI mail-*.
`GET /api/mail_message?message_id=`: 3665 `GetMailMessageBodyByMessageIDsRequest` →
bodyPlaintext (1000 chars); local `mailHtmlToText(bodyHtml 29085)` → `body_text_full` 1938 chars
(`html_text_length`); click mail row → #maildetaildlg → `#maildfull` 展开全文; CLI mail-read [--full].
- `POST /api/mail_status`: `{thread_id, old_status, new_status}` (allowSend) → 3505 `mails.UpdateMailStatusRequest`.
  Send **threadBizId only** (both ids → entity_id multiple values); old/new `MailStatus` is derived from
  thread label_ids by `mailStatusFromLabels` (`isRead=!UNREAD`, `isSpam=SPAM`, `isArchived=ARCHIVED`, `isDeleted=TRASH`).
`GET /api/mail_list` threads now include `status`. UI mail rows: 标为已读/未读 + 删除 (confirm → 移到已删除);
  TRASH rows show 恢复 → newStatus.isDeleted=false → back to INBOX (labels/unread preserved). 归档/取消归档 sets isArchived
  (labels UNREAD,ARCHIVED,IMPORTANT ↔ UNREAD,INBOX,IMPORTANT); CLI mail-status archive|unarchive.
  E2E: delete→TRASH→restore INBOX→isRead true/false→isDeleted true; UI smoke 34 also does delete→TRASH→恢复→INBOX.
- `GET /api/contacts_overview`: 84 `department.PullUnfoldDepartmentStructureRequest` → 1 dept with
  7 users + separate leader (8 unique) + 5008 `chats.PullContactsRequest` → 5 personal contacts.
  UI 通讯录 dialog; CLI contacts.
- `GET /api/workbench`: 1103804 widgets 17 (navigations4/workplace7/quick_tools6, appLink/key);
  `GET /api/bots`: 38 PULL_BOTS 96 with filter; `GET /api/oncalls`: 13001 6 oncalls + 2 top.
  Header 工作台 dialog; CLI workbench / nav-order / bots / oncalls.
  `GET /api/navigation_order`: 1060015 → 11 app keys (conversation/appCenter/mail/videochat/doubao/
  todo/calendar/space/contact/favorite/bitable), openMode SWITCH_MODE; appInfoList.name is a
  17-locale map (豆包工作/多维表格/消息/…). API now returns name/names/icon; 左侧导航 chips show
  localized names; CLI nav-order.
- **多维表格 (webcontent transport)**: with web cookie against `https://roborock.feishu.cn`,
  `GET /api/bitable_list` = `/space/api/explorer/recent/list/?obj_type=8` paged via last_label → 15 bases.
  `GET /api/bitable_detail?token=` = `/base/<token>` baseFirstBlockInfo + `/space/api/bitable/<token>/ssr_data?table=...`
  → 7 table IDs/names (data-block-id + bitable-table-list-item-name). `GET /api/bitable_records?token=&table_id=&view_id=&limit=&offset=`
  = POST `/space/api/bitable/<token>/tablesv3/` (gzip schema: 97 fields/27 views) + GET
  `/space/api/v1/bitable/<token>/records?...` (gzip-b64 recordMap; 15212 total, 50/page).
  Header 多维表格 dialog; CLI bitables / bitable-tables / bitable-records.
- `GET /api/vchat_history?limit=20`: 89208 → 20 records (MEET14/CALL6, has_more true);
  `GET /api/vchat_detail?history_id=`: 89209 → infos1 + 9-digit meetingNumber (meetingUrl empty);
  `GET /api/vchat_missed`: 89206 → total 721 / confirmed 720. 会议 dialog adds history rows + #vchatdlg.
- `POST /api/todo_create {text}`, `/api/todo_complete {guid}`, `/api/todo_delete {guid}`
  (allowSend): 1050030 create (self assignee, USER_COMPLETE) → 1050103 COMPLETE → 1050101 delete,
  verified with disposable todo (guid ...242432b3..., now deleted); uncomplete ops 500.
  UI 任务 dialog new input/完成/删除; CLI todo-*.
- `GET /api/chat_info?chat_id=`: Chat.description + announcement {content,updateTime,lastEditorId,
  docUrl,enableOpendoc}, readPosition,lastMessagePosition,ownerId,memberCount,chatMode. `/api/chats`
  adds description/has_announcement. Verified 164 chats: 120 has_announcement (18 non-empty text,
  7 descriptions); sample text announcement len 1172. chatTabs 会话信息 -> #chatdlg; CLI chat-info.
- `POST /api/chat_mute {chat_id, muted:true|false}`: `chats.PatchChatSettingRequest(60)`
  {chatSetting:{isRemind:!muted}, updateChatSettingField:['IS_REMIND']} (allowSend). Verified
  is_muted count 3→4→3 on self chat with state restored; UI 免打扰/取消免打扰; CLI chat-mute.
- `GET /api/favorites?count=50&last_id=0`: `PULL_FAVORITES(503)` → FavObject {id,createTime,type,
  content}. content decodes as full `entities.Message` (via entities.Message decoder + messageForApi).
  Verified 2 favorites (FILE + TEXT summaries); header 收藏 button opens #favdlg; CLI favorites.
  `POST /api/favorite {chat_id,message_id}` → `PUT_FAVORITE(500)`; `POST /api/unfavorite
  {favorite_id|favorite_ids[]}` → `REMOVE_FAVORITE(502)` (allowSend). Verified count 2→3→2;
  message header 收藏/取消收藏 button; favorites dialog 取消收藏.
  Multi-select: `POST /api/favorite {chat_id,message_ids[],merge:true}` → `PUT_MERGE_MESSAGE_FAVORITE(504)`;
  new favorite type MERGEMESSAGE (decoded content = MERGE_FORWARD). Verified 2→3→2; UI 收藏选中 button.
- `GET /api/avatar?key=<avatar.key>` (or `?chat_id=`): proxies the avatar image from
  `s1-imfile.feishucdn.com/static-resource/image/<avatar.key>` (s3 fallback) because the
  metadata `avatar.urls` pstatp host is not DNS-resolvable here. Verified 120/164 chats have
  avatar keys; both forms return HTTP 200 image/png. UI chat rows show the avatar.
- `GET /api/messages?chat_id=...`: **full history** via `PULL_MESSAGES_BY_POSITIONS(43)`:
  chat metadata 64 gives `lastMessagePosition`; positions 0..last are fetched in <=300 chunks.
  Verified 274/274 for the self chat and 906/906 (no gaps) for a 55-member group.
  UI chat tabs: 消息 / 文件 (FILE/FOLDER; self sample 28) / 云文档 (Feishu doc links in text; sample 2).
- `GET /api/thread_messages?chat_id=&thread_id=|message_id=`: returns all messages with the same
  `threadId` from full history (root + replies) with root_id/reply_count. Verified root
  replyCount=21 → 22 members (root + 21), all same threadId. UI 回复 N / 话题 opens a topic view
  with a 返回会话 button; CLI `thread-messages`.
  Upgraded: real thread replies are NOT in main history. Now also calls
  `thread.PullThreadsByIDsRequest(8111)` (omit lastMessageCount unless >0; 0 → HTTP 400) and
  `thread.PullThreadMessagesByPositionsRequest(8109)` positions 0..replyCount-1; merges with
  history fallback and exposes thread_protocol/thread_message_count/thread_reply_count.
  UI thread view auto-sends root_id=thread root + is_reply_in_thread=true (text + upload) and
  reopens the thread; verified new NORMAL reply visible via thread API then recalled DELETED.
  CLI: `send <chatId> <text...> --root <rootId> --in-thread`.
- `POST /api/edit` `{message_id, text}` (requires allowSend): `messages.EditMessageRequest` cmd
  900010 with plain RichText; UI 编辑 button on own TEXT; CLI `edit`. Gateway accepts command, but
  test tenant rejects with "管理员已设置不允许编辑消息" (HTTP 400 / API 502); message unchanged.
  No edit-history/version-list protocol found; `editVersion/editTimeMs/is_edited` metadata shown.
- `GET /api/snapshot`: `readAllCurrentMessages()` across all chats; combines hasMore pages.
- `GET /api/search?chat_id=...&q=...`: local substring search over that chat's **full history**
  (fetched via position scan).
- `GET /api/search_server?q=...&chat_id=<optional>&limit=N&all=1&max_pages=12&end_time=T`:
  **server-side** message search via
  gateway `UNIVERSAL_SEARCH(11021)` + `search.v2.UniversalSearchRequest`. Payload:
  `searchContext.tagName='SEARCH_IN_CHAT_SCENE'`, `entityItems:[{type:5}]`; optional
  `commonFilter.chatId` scopes to a chat. Returned `results` are parsed from the 8.12 wire
  (field1=messageId, 3=title, 4=highlight summary, 7→5 meta: 6=chatId, 8=senderId).
  Pagination: set `commonFilter.timeRange.endTime` to the response
  `GeoStrategyInfos…im_search_message.last_returned_message_timestamp`; the boundary message
  repeats so results are deduped by id. `all=1` loops (default max_pages=12, 120ms pause) until
  has_more=false / no new / maxPages. Verified: SSE 7/7 has_more=false; 的 chat-scoped 8/8;
  的 global 12 pages →169 unique results (total field caps at 100, still has_more=true).
  Without `all=1` one page is returned with `next_end_time` for manual continuation.
- `POST /api/send` `{chat_id, text}`: one TEXT message via gateway `PUT_MESSAGE(5)`.
  **Disabled by default**; requires `auth.allowSend: true` in the local session (or a session JSON
  explicitly written for a test chat). Returns `message_id`, `position`, `chat_id`.
  Optional `root_id` (quote reply) and `at_user_ids` (`PutMessageRequest.atUserIdList`,
  verified it persists back on the message; UI has an @ picker).
- `POST /api/recall` `{message_id}`: recall/delete via gateway `DELETE_MESSAGE(9)`; response `{message:"ok"}`;
  message remains in position history with `status=DELETED` and empty content.
- `POST /api/remove_message` `{message_id|message_ids[]}`: `REMOVE_MESSAGES_FROM_USER(1200)` delete
  for me. Verified message `isRemoved=true`, content empty, status NORMAL; /api/messages exposes
  is_removed/is_no_trace_removed; UI 删除仅我 confirm; CLI delete. Recall is separate.
- `POST /api/derive_doc` `{chat_id,message_id|message_ids[],user_timezone?}`:
  `DERIVE_MESSAGE_TO_DOC(900045)` → docUrl(59), documentToken(27), deriveMessageIds1. UI 存文档 button
  → #doclinkdlg; CLI derive-doc. One harmless self-test doc created (no doc-delete command found).
- `POST /api/read` `{chat_id}`: mark chat read via `PUT_READ_MESSAGES(40)` up to metadata `lastMessagePosition`.
- `GET /api/read_state?chat_id=&message_id=|message_ids=`: `messages.PullMessageReadStateRequest(12)`
  `{pairs:[{chatId,messageId}],needUsers:true}` → readStates map {readUserIds,unreadUserIds,readCount,
  unreadCount,lastUserReadInfo}. Verified own group message read=36/unread=17, self read=1/unread=0;
  other-user group message has empty readStates. UI 已读回执 button on own NORMAL messages; CLI read-state.
- UI 详情 button opens #infodlg (message id/type/sender/time/thread/parent/reply/edit metadata; own
  NORMAL message adds read/unread counts); 复制 button copies text via Clipboard API + fallback.
  chatTabs 成员 N button opens #memdlg from `/api/chatters` (55-member group, 1 self in verification).
  Verified on a real unread chat: unread 1 → 0, readPosition 230 → 231 = lastMessagePosition.
- The web UI shows the chat list and messages; message `content` is rendered as text (never as HTML).
- UI "搜索" calls local `/api/search`; the adjacent "服务端搜索" button calls global
  `/api/search_server` and shows results with an 打开会话 button.
- UI has a compose box that calls `/api/send` for the selected chat.
- Each message has a "回复" button; clicking it sets reply mode and the next `/api/send` includes
  `root_id` (the server/helper fills both rootId and parentId).
- Own NORMAL messages have a "撤回" button (DELETE_MESSAGE); the compose bar has an @ mention
  picker fed by `GET /api/chatters?chat_id=...` (PULL_CHAT_CHATTERS 44), sending `at_user_ids`
  and prefixing the text with `@<display-name> `.
- UI has a "标为已读" button that calls `/api/read` for the selected chat.
- `IMAGE` messages include `media {kind:'image', width, height, preview_base64}` from
  `ImageSetV2.inlinePreview` (WebP); UI renders that inline preview. `FILE` messages include
  `media {kind:'file', name, size, mime}`.
- `GET /api/image?chat_id=...&message_id=...`: downloads `ImageSetV2.imageKey` from
  `s1-imfile.feishucdn.com/static-resource/image/<key>` (s3 fallback), decrypts AES-256-GCM
  (`crypto.secret`/`nonce`, tag = last 16 bytes), returns full-resolution JPEG. UI has a 查看原图 link.
- `POST /api/send_image` `{chat_id, image_key, thumbnail_key?, root_id?}`: IMAGE send via
  `PUT_MESSAGE(5)` using an **existing** image_key. Required content: imageKey (field 2) + field 10
  set to imageKey (our descriptor names field 10 `cryptoToken`; reference feishu-user-plugin calls
  it thumbnailKey). Verified 2026-12-26: self message position 282 then API message position 283,
  type IMAGE, readback has imageKey + crypto; the history count grew 283→284. UI image messages have
  a 再次发送图片 button. For a brand-new image_key use `/api/upload_image` (below).
- `POST /api/send_file` `{chat_id, file_key, file_name, file_size?, file_mime?, root_id?}`: FILE send
  via `PUT_MESSAGE(5)` using an **existing** file_key. Verified self positions 284 and 285, type
  FILE, readback fileName/size; count grew 285→286. UI file messages have a 再次发送文件 button.
- `POST /api/upload_image` / `POST /api/upload_file` `{data_base64, name, mime?}` (base64 JSON, body
  limit 50MB; requires auth.allowSend): cookie upload via
  `https://internal-api-lark-file.feishu.cn/uni_api/upload/file`, multipart `data` JSON
  `{mime,name,size,file_type,mount_point:"im_file"}` (FILE=1, IMAGE=2, MEDIA=5) + `file` part.
  Response `file.file_key` is a new image_key/file_key usable by send endpoints. Verified
  upload→send IMAGE pos 291 and FILE pos 292. UI has a file picker + `上传并发送`; CLI
  `upload-image <file>` / `upload-file <file>`.
- `GET /api/file?chat_id=...&message_id=...`: original FILE bytes via
  `internal-api-lark-file.feishu.cn/uni_api/download/file?data=<JSON>` where
  `data = {src:{scene_type:1,im_ext:{chat_id:"0"},entity_id:<messageId>},ext:{},file_key:<key>}`.
  `ext` must be `{}`; UI has a 下载文件 link (verified a 27,631,588-byte ZIP).
  QR web sessions can get 403/321001 from tenant admin policy. Optional top-level
  `download_cookie` in `session.local.json` (or `FEISHU_DOWNLOAD_COOKIE`) is used to retry only that
  download; response then has `x-feishu-download-fallback: download_cookie`. Verified:
  27,631,588 bytes, `application/zip`, sha256 prefix `27adfcb275df865f`. `/api/status` exposes
  `download_fallback_configured`.
- `GET /api/position?chat_id=...`: lightweight poll (64) returning `lastMessagePosition` and
  `newMessageCount`. UI 自动刷新 polls every 5s and reloads the current chat full history when the
  position increases. This is the polling fallback; real push is `/api/events` below.
- `GET /api/events`: SSE push bridge. On first subscribe the server connects to
  `wss://msg-frontier.feishu.cn/ws/v2` (ticket + access_key + 8.12 query params) and streams
  `push_messages` events; the UI uses EventSource and reloads the open chat when its id arrives.
  FrontierClient ACKs every packet with a sid (`cmd=1` in frame.Frame); without this the same
  push was retransmitted 4 times, with ACK only once.
  On close the server schedules a 3s reconnect and broadcasts
  `frontier_closed` → `frontier_connected` (`reconnect:true`); verified by
  `demo/test-sse-reconnect.cjs` using the `FEISHU_TEST_HOOKS=1` test route.
- `GET /api/calendars`: first non-IM extension; gateway `LIST_CALENDAR_LIST(1000050)` returns
  calendars (id/summary/type/role/timezone/colors). Verified 3 calendars.
  UI header `日历` button opens `#caldlg`: `#calpick` lists 3 calendars, selecting one reloads
  `/api/calendar_events`, events are sorted by start and show time/summary/type/status/id.
  Event rows are clickable → `#calevdlg`: `/api/calendar_events` now adds attendee_count,
  attendee_status_counts, organizer_name/email, meeting_id, meeting_url, vchat_unique_id,
  has_video, meeting_no, vchat_expired, vchat_type, meeting_chat_id, location_names, attendee_preview[10].
  Verified 17 events all with attendees (1–91), 16 organizer names, locations 0. vchats (14) join
  by vchatUniqueId → all 17 events get 32-char https meeting_url + 9-char meetingNo (videoConfig
  alone had 1 URL); UI shows 会议号/加入会议 anchor.
  Month view: `#calmonthbtn` fetches `all=1` (~28s, cached in JS), renders a 7-col Monday-first
  `#calmonth` grid with up to 3 events/day, `#calprev|#calnext` shift months, rows open detail.
- `GET /api/calendar_events[?calendar_id=...&limit=...]`: gateway `LIST_CALENDAR_EVENTS(1010048)`
  with `filterType=FIRST_SCREEN`; returns id/summary/start/end/is_all_day/status/type. Verified
 17 events on primary + 1 on another calendar; `require_more=true` means first-screen only.
  Add `all=1` to use `filterType=CALENDAR_VERSION` + `clientEventMaxVersion` cursor (100/page until
  `requireMore=false`; dedupe by `uniqueKey|originalTime`): verified 25 pages, 2414 raw=unique,
  `complete=true`, ~24.9s. Response includes `pages/raw_count/unique_count/complete`.
- `POST /api/calendar_event_create` {summary,start,end[,calendar_id,timezone,description,is_all_day,is_free]}:
  gateway `WEB_CREATE_EVENT(1002003)` `calendarweb.CreateEventRequest {event:WebCalendarEvent}`.
  Must set organizerCalendarId=creatorCalendarId=calendarId (else 500 invalid organizerCalendarId).
  Response empty → re-list 1010048 to return unique_key/original_time/event_id. Verified 17→18→17.
  `POST /api/calendar_event_delete` {calendar_id,key[,original_time]} → `WEB_DELETE_EVENT(1002005)`.
  UI calendar form (`#calnewtitle|#calnewdate|#calnewstart|#calnewend|#calnewallday|#calnewbtn`) + detail
  `#caldelbtn` (confirm). CLI `calendar-create` / `calendar-delete`; all writes need allowSend.
  `POST /api/calendar_event_update` {calendar_id,key[,summary,start,end]} → `WEB_UPDATE_EVENT(1002004)`:
  **WebCalendarEvent.id must be calendarEventRef.id, not basicEvent.eventId** (else 500 "can not get
  originalEvent by id"); `/api/calendar_events` now also returns `ref_id`. UI detail `#caleditbtn`
  prefills the form + 保存修改 / 取消编辑; CLI `calendar-update`; span=THIS_EVENT(1). Verified 17→18→17.
  All-day via `#calnewallday` → is_all_day; server normalizes start to local midnight / end next midnight;
  create match uses summary + (start or isAllDay). Verified create true→list true→update false→delete.
  `POST /api/calendar_rsvp` {calendar_id,key,original_time,reply_type: ACCEPT|TENTATIVE|DECLINE} →
  `ReplyCalendarEventInvitationRequest(1020002)`; `/api/calendar_events` now returns `self_attendee_status`
  (from calendarEventRef.selfAttendeeStatus) and detail shows 我的状态 + #calrsvp 接受/暂定/拒绝 buttons.
  RSVP needs attendees: create with `add_self_attendee:true` adds organizer+self attendee (selfAttendeeStatus
  ACCEPT → TENTATIVE/ACCEPT/DECLINE; attendee_status_counts updates). A plain self-created event returns 400.
  UI smoke 38 includes RSVP actions/tentative/accept/cleanup.
- `GET /api/profile[?user_id=...]`: gateway `PULL_USER_PROFILE(5017)`; defaults to self.
  Returns name/en_name/email/employee_id/department_name/tenant_name/city/description/gender/
  avatar_key/avatar_fs_unit.
- `GET /api/pins?chat_id=...`: new 8.12 `pin.PullChatPinsRequest(5102)` with
  `isPullUserAllPin:false` (true returns user-wide pins across chats!) + `PULL_CHAT_PIN_COUNT(5112)`.
  `POST /api/pin {chat_id,message_id}` → `PUT_PIN(5100)`; `POST /api/unpin {chat_id,pin_id|message_id}`
  → `DELETE_PINS(5103)`; writes need allowSend. Verified count 0→1→0, target listed/removed.
- `POST /api/forward {chat_id,message_id|message_ids[],merge?}`: single via
  `messages.PutTransmitMessageRequest(51)` (`chatIds,[messageId],cids` map), merged via
  `messages.PutMergeForwardMessageRequest(1201)` (`messageIds[],toChatIds,cids,type=MESSAGE,locale`);
  UI `转发` button/多选 checkbox/`#fwddlg` target list/合并选项; CLI `forward`. Verified single
  → TEXT pos298 and merge → MERGE_FORWARD pos299, all test messages recalled (DELETED).
- `POST /api/translate {message_id|message_ids[],target_language?}`: `TRANSLATE_MESSAGES_V2(126)`;
  requires `messageContexts` **map** keyed by message id (not array), `translateSource=MANUAL_TRANSLATE`;
  target language `en` works (en-US → error_code 1). UI 翻译 button + translation panel; CLI translate.
  Verified 1 TranslateInfo, language=en, isOrigin=false, error_code=0, decoded text 91 chars.
- `GET /api/reactions[?message_id=...|?chat_id=...]`: gateway `PULL_REACTIONS(24)`; returns
  message_reactions + self_reaction_status. Verified THUMBSUP×1 and HEART 1→0 on known messages.
  Add `detail=1` to pass fetchUsers:true (populates userIds/chatterIds; default false gives undefined).
  UI 谁回应了 button (and right-click on chip) opens #rxusersdlg; CLI reaction-users <messageId>.
- `POST /api/reaction` `{message_id, reaction_type, action:'add'|'remove'}`: gateway
  `PUT_REACTION(25)` / `DELETE_REACTION(26)`; requires `auth.allowSend`. DELETE returns HTTP 200
  with empty payload (the client now treats that as `{}`). UI shows reaction counts and a 👍
  toggle per message; verified add→count1→remove→count0 on a self message.

## Known gaps (before "complete replica demo")

- Avatar metadata exists for 120 chats (`avatar.urls` → p*.pstatp.com) but that host is ENOTFOUND
  from this machine, so avatar rendering is not enabled.
- Self history contained 119 IMAGE msgs (78 with inline preview) and 24 FILE msgs; full image/file
  download was verified on samples. Range/chunked downloads for very large files remain untested.
- The `readRecentMessages` change-list path is partial (e.g. 13 of 274 for the self chat);
  `/api/messages` now uses the full-position-history path instead.
- Push is implemented for `PUSH_MESSAGES` via Frontier WS → SSE `/api/events`; polling
  (`/api/position` + 自动刷新) remains as fallback. @ mention UI picker and own-message recall
  button are present. Read marking was verified on an unread chat (1 → 0).
- Quote reply requires **both** `rootId` and `parentId` = target message; rootId-only did not link.
  `sendTextMessage(..., {rootId})` now defaults `parentId` to `rootId`.
- Authentication can bootstrap from the desktop cookie OR via standalone QR login
  (`demo/qrlogin.cjs`: accounts.feishu.cn init/poll → enter_app → session cookies; verified end-to-end).
- Reaction UI opens a shared dialog with **all 182 official emoji types** from the Feishu emoji
  table; all 182 image URLs returned HTTP 200. Chips also show official images. THUMBSUP/HEART
  add/remove verified; the shared picker avoids per-message selects/options.
- POST HTML is converted to readable text (images → `[图片]`); MEDIA shows a video summary.
  SYSTEM uses `messageTemplate` + `contents`; CARD extracts cardHeader + jsonCard strings;
  MERGE_FORWARD shows count + nested previews; FOLDER decodes as FileContent name/size.
- QR web-session FILE download got HTTP 403/321001; desktop-cookie session downloads fine.
