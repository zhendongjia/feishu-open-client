# Revised plan (user direction, round 1)

User direction: finish all missing features first; make an **open-source complete client**; put the
code on GitHub; trial it for several days until it is solid; only then build plugins.

## Gate 0 — Protocol completeness

Known gaps to close before calling the client complete:

- [x] Server-side message search via `UNIVERSAL_SEARCH(11021)` + `search.v2.UniversalSearchRequest`:
      `searchContext.tagName=SEARCH_IN_CHAT_SCENE`, `entityItems:[{type:5}]`, optional
      `commonFilter.chatId`. Manual 8.12 wire parse (clientRoot SearchResult schema is older than
      the response). Verified global 的=15 results/8 chats total=100 has_more=true; chat-scoped
      的=7/7 has_more=false. Endpoints: /api/search_server, CLI search-server, UI 服务端搜索.
      offset/size from header extras parsed (offset=15). **Pagination solved later via**
      `commonFilter.timeRange.endTime = last_returned_message_timestamp`, dedupe by message id:
      SSE 7/7 has_more=false; 的 chat 8/8; 的 global 12 pages→169 unique (total caps at100).
- [x] IMAGE send reusing an existing ImageV2 image_key: `Content.imageKey` + wire field 10 set to
      imageKey (descriptor: `cryptoToken`; reference plugin: `thumbnailKey`). Verified self
      positions 282 and 283, type IMAGE, readback crypto/imageKeys; /api/send_image + UI button.
- [x] Image upload from a local file via cookie upload endpoint
      `POST internal-api-lark-file.feishu.cn/uni_api/upload/file` (multipart file_type=2, mount_point
      im_file) → new image_key → PUT_MESSAGE IMAGE. Verified pos 289 / API pos 291; /api/upload_image,
      CLI upload-image, UI file picker.
- [x] FILE send reusing an existing file_key: `Content.fileKey` + `fileName` via PUT_MESSAGE(5).
      Verified self positions 284 and 285; /api/send_file + UI 再次发送文件.
- [x] File upload via same cookie endpoint (file_type=1) → new file_key → PUT_MESSAGE FILE.
      Verified pos 290 / API pos 292; /api/upload_file, CLI upload-file, UI file picker.
- [x] Avatar fetch/render: `/api/avatar?key=<avatar.key>` proxies s1-imfile CDN (s3 fallback);
      pstatp url unnecessary. 120/164 chats have avatar keys; both key/chat_id endpoints returned
      200 image/png; UI chat rows show avatars.
- [ ] Message coverage: SYSTEM/CARD/MERGE_FORWARD/FOLDER now decoded to readable text; POST HTML,
      MEDIA, DIAGNOSE handled. `/api/messages` now exposes reply_count/thread_position/is_edited/
      edit_version/edit_time_ms + UI reply/edit badges (906-msg group: 145 reply_count>0, 616
      threadIds, 0 edited). Thread drill-down implemented (`/api/thread_messages` + UI topic view:
      root replyCount=21 → 22 members). Edit via messages.EditMessageRequest cmd 900010 is wired
      (/api/edit + UI 编辑 + CLI), but admin denies edits: 管理员已设置不允许编辑消息. No
      edit-history protocol found; only edit metadata. Rare types still pending.
      Verified on 906-msg group: SYSTEM 63/63, CARD 1, MERGE_FORWARD 2, FOLDER 2, 0 placeholders.
- [x] Reaction write (`PUT_REACTION` / `DELETE_REACTION`) and UI display; shared dialog picker
      covers all 182 official emoji types with official images (182/182 HEAD 200). THUMBSUP/HEART
      add/remove verified 2026-12-27.
- [x] Calendar event continuation beyond FIRST_SCREEN: CALENDAR_VERSION cursor from
      `serverEventMaxVersion` → 25 pages, 2414 unique events, complete; /api/calendar_events?all=1,
      CLI calendar-events --all; evidence calendar-full-sync-success.json.
- [x] Frontier push ACK via `improto.Packet{cmd:1,sid,payloadType:1}`: duplicate `PUSH_MESSAGES`
      retransmission went 4 → 1 after ACK (verified direct and via FrontierClient).
- [x] Push auto-reconnect: Frontier close → frontier_closed → 3s reconnect → frontier_connected
      (reconnect:true) → push still works (verified via FEISHU_TEST_HOOKS test route).
- [ ] Push resume cursors and coverage of other push commands besides PUSH_MESSAGES
- [ ] Login: expiry handling, logout, refresh, multiple accounts

## Gate 1 — Complete open-source client

- [ ] Stabilize login UX: web QR login panel + /api/login/qr/* now present, temp session persisted;
      expiry/logout/multiple accounts still pending
      - [x] Real UI QR scan verified 2026-12-26: enter_app → logged_in, chats=164, Frontier connected.
      - [x] QR web-session FILE download 403/321001 investigated: full/minimal cookie variants,
            csrf, added sl_session, messenger redirect all still 403; likely tenant admin policy.
            Workaround: optional `download_cookie` retry in /api/file; verified 200 ZIP 27,631,588B.
      - [x] 2026-12-30 deep follow-up: independent desktop-mode QR (random and official device ID),
            DPoP `sl_session`, post-login device/session replay, and native-shaped Frontier WS all
            still get 403/321001. 8.12.15 native login uses `MAKE_USER_ONLINE_V2(26)` over the
            Frontier/pbase gateway-v2 stack; legacy gateway commands cannot reproduce it.
            Test matrix: `docs/QR-DOWNLOAD-RESEARCH.md`. Independent QR file download is unsolved.
- [ ] Chat list / unread / search / filters
- [ ] Message timeline with full type rendering, images, files, links
- [ ] Compose: text, @ picker, reply, mention, recall, reactions, attachments
- [ ] Read/unread UX, notifications, error/retry states
- [ ] Contacts/profile, calendar, settings
- [x] Zero-dependency desktop shell: `npm run desktop` / `desktop.cmd` (Chrome/Edge `--app`
      window + dedicated profile, auto start/stop local server; lifecycle verified). Signed installer
      still pending.
- [ ] Tests, docs, CI, release notes, license/security check

## Gate 2 — GitHub release

- [x] Clean repository skeleton + local initial commit (`d8dbdbb`)
- [x] Public GitHub repo: https://github.com/zhendongjia/feishu-open-client (owner zhendongjia, MIT, main)
- [x] GitHub CLI authenticated by user via device flow; repo created and pushed
- [x] Confirm no credentials / chat text in tracked files
- [x] Topics + first pre-release: https://github.com/zhendongjia/feishu-open-client/releases/tag/v0.1.0-alpha.1

## Gate 3 — Multi-day trial

- [ ] Use daily for several days; record issues in a local trial log
- [ ] Fix regressions; rerun smoke + SSE tests
- [ ] Ask user to confirm before calling it stable

## Gate 4 — Plugins

- [ ] Only after trial sign-off: define plugin API / extension points
