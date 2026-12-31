# Multi-day trial checklist

Goal: use the client ourselves for several days, log issues, and only then call it stable
enough for plugins. Do **not** commit cookies, tokens, chat text, or screenshots of private chats.

## Before each trial day

- [ ] `git status` clean; record commit (`git rev-parse --short HEAD`) below
- [ ] read-only session ready (`allowSend` false; suites preflight-refuse when true)
- [ ] `node demo/smoke-test.cjs` → 14 passed / 0 failed (needs local session)
- [ ] confirm `*.local.json` / `auth.json` are not tracked
- [ ] no leftover QR state / VSS shadows

## Core checks (once a day, at minimum)

- [ ] Launch server + page; QR login (or loaded session) works
- [ ] Chat list: 164-ish chats, titles/member counts/unread are sane
- [ ] Open self chat and one group: full history matches count/lastPosition, no gaps
- [ ] Local search + server search both return expected hits
- [ ] Receive a new message via SSE push (send to self from phone if possible)
- [ ] Send text/reply/@/recall in self chat
- [ ] Read a chat with an unread badge: unread changes correctly
- [ ] Image inline preview/original; FILE download
- [ ] Re-send an existing image and file; verify count increments
- [ ] Reaction toggle: THUMBSUP 1 → 0
- [ ] Calendars / calendar events / profile / reactions load
- [ ] Emacs thin client loads chat list/history/search (optional but desired)

## Trial log

| Day | Date | Commit | Smoke | QR login | Chat list | History | Search | Push | Send | Media | Read | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 2026-12-26 | f45195b | 14/14 desktop; QR 13/14 | ✅ real scan | ✅ 164 | ✅ | ✅ time-range | ✅ SSE/ACK/reconnect | ✅ self text/reply/@/recall | ✅ image/file re-send | ✅ read 1→0 | baseline automated checks; QR web FILE download got 403; multi-day real use still pending |
| 2 | 2026-12-27 | 6a093c0 | 14/14 (QR + download_cookie) | ✅ ADB QR | ✅ 164 | ✅ 293/292 | ✅ local smoke; server SSE 8/8 | ✅ SSE pos293; reconnect pos294 | ✅ self text (SSE tests) | ✅ image 269131 / file 27631588 | — | Day-2 automated regression; file via fallback header; SSE + reconnect + search rerun green |
| 3 |  |  |  |  |  |  |  |  |  |  |  |  |

### Alpha.5 read-only regression (2026-12-27, same day as Day 2 — Day 3 not claimed)

- `node demo/smoke-test.cjs` → **14 passed, 0 failed**
- `node demo/smoke-alpha5.cjs` → **25 passed, 0 failed** (new parity endpoints; read-only)
  - chats 164 / has_announcement 120 / unread_at 100 msgs→4 chats / bot_chats 44 P2P→4 bots
  - read_state readCount 1 / favorites 2 / todos 81 / docs_history 20 / calendars 3 / events 17
  - members 55 / announcement docUrl / reaction detail userIds / thread protocol
  - `/api/chat_mute` and `/api/favorite` returned **403** with read-only session (write guard OK)
- Evidence: `evidence/alpha5-regression-success.json`. Session/cookies cleaned; VSS=0.
- **UI runtime smoke** (same day): `npm run ui-smoke` → **70 passed, 0 failed** with headless
  Chrome via CDP: 9 dynamic filters / 9 tabs / 11 dialogs incl mail detail, contacts, workbench,
  bitable list→grid, cloud docs knowledge-base tree + cloud drive root, mail full HTML text, nav localized names, calendar month view + all-day/create/update/delete via UI, history meeting section / copy-as-image button /
  member filter / 0 page exceptions /
  0 console errors. Evidence: `evidence/ui-smoke-success.json`.
- **Mail status write** (same day): `3505 mails.UpdateMailStatusRequest` (`threadBizId` only, old/new `MailStatus`
  from labels) → `POST /api/mail_status` + mail-row 标为已读/未读/删除/恢复. API E2E: TRASH→restore→read→unread→delete;
  restore preserves labels (IMPORTANT,INBOX,UNREAD) and unread state.
  CUA also sent a self-addressed email from the official 邮箱→写邮件 UI (toast 发送成功, found in INBOX+SENT),
  then emptied 已删除 (已清空). UI smoke also clicks 标为已读/未读 on the first INBOX thread and clicks again to
  restore its original unread state; then UI delete→TRASH→恢复→INBOX; then UI archive/unarchive→INBOX (70/70).
  Evidence: `evidence/mail-write-success.json`, `mail-restore-success.json`, `ui-smoke-success.json`.
- **Calendar RSVP** (same day): `1020002 ReplyCalendarEventInvitationRequest` ACCEPT/TENTATIVE/DECLINE works when the
  event has attendees (self-attendee created with `add_self_attendee`; plain self event → 400). `/api/calendar_rsvp` +
  detail 接受/暂定/拒绝 buttons + `self_attendee_status`; API E2E TENTATIVE→ACCEPT→DECLINE; UI smoke 70 includes RSVP
  actions/tentative/accept/cleanup. Evidence: `evidence/calendar-rsvp-success.json`.
- **Mail archive / unarchive** (same day): 3505 `isArchived:true` → labels UNREAD,ARCHIVED,IMPORTANT (leaves INBOX),
  `isArchived:false` restores UNREAD,INBOX,IMPORTANT exactly. UI 归档/取消归档 + CLI `mail-status archive|unarchive`;
  UI smoke 70 includes archive via UI / unarchive button / unarchive via UI. Evidence: `evidence/mail-archive-success.json`.
- **Calendar create/move** (same day): 1001004 `calendarweb.CreateCalendarRequest` requires `creatorUserId` (else 500
  invalid creator calendar id) and returns empty (find new id by list); 1001005 soft-deletes (`isDeleted:true`).
  1010044 `SwitchEventCalendarRequest` with **uid=uniqueKey** works when destination is writable (new OWNER calendar;
  previously permission denied on read-only OTHER calendars). `/api/calendar_create|calendar_delete|calendar_event_move`
  + CLI `calendar-new|calendar-delete-calendar|calendar-move`. `/api/calendars` now filters isDeleted; `/api/calendar_events`
  filters tombstones (all=1: 2083 active / 2467 raw, complete). UI detail also has #calmovepick + 移动 and calendar dialog
  新建日历/删除当前日历 buttons (smoke 70); evidence `calendar-create-move-success.json`, `calendar-move-ui-success.json`,
  `calendar-ui-create-delete-success.json`.
- **Server search categories** (same day): 11021 entityItems extends beyond messages: contacts USER(1), group chats(3), docs WIKI(7; real docs; DOC 6=0), apps(8), all; `/api/search_server?types=`, CLI --types, UI #searchscope; smoke 70. Evidence: `search-universal-success.json`.
- **Task uncomplete** (same day): 1050103 `isCompleted:false` **without `todoOperationType`** + `assigneeIds:[self]` → NOT_STARTED (any op enum → 500); `/api/todo_complete {guid,completed:false}`, CLI `todo-uncomplete`, UI completed row 标记未完成 button; smoke 70. Evidence: `todo-uncomplete-success.json`.
- **Mail send via 3507 draftSend** (same day): gateway 3507 `MAIL_ADD_CHANGE` with `change.draftSend.draft` (MailMessageFull) → `draftSendSummary` SENT/DELIVERED/DELIVERING + smtpMessageId. `/api/mail_send` (from via pullUserProfile self), UI 写邮件 `#mailcomposedlg` (to/cc/bcc/subject/body) + CLI `mail-send`; verified template, API, UI, CLI; UI smoke 70 incl compose/send via UI. Mail list summaries chunk 20 ids fixes 3791 400. 8 test mails moved to TRASH (permanent clear still pending). Evidence: `mail-send-success.json`.
- **Task title edit via 1050032** (same day): 1050032 UpdateTaskByCommits `TODO_RICH_SUMMARY` (BYTES RichContent, source preserved) applied on existing DOCX tasks (29/81 `can_edit_title`, per-task canEditCommitKeys17; one MESSENGER refused, another allowed). `/api/todo_update` + UI 编辑 + CLI `todo-edit`; `/api/todos` prefers richSummary.OriginText. Existing tasks restored after probing; UI smoke 70. Evidence: `todo-edit-success.json`.
- **Calendar event description** (same day): 1002006 MGetEventsWithIds response.events is a map and returns description; 1010048 list does not. `/api/calendar_event_detail?ref_id=`; UI `#calnewdesc` + detail `#caldesc` + edit prefill; create/update persist verified; UI smoke 70. Evidence: `calendar-description-success.json`.
- **Cloud doc content + tables via client_vars mode=7** (same day): correct param is `id=<obj_token>&mode=7&limit=239&cursor=` (not token); wiki token resolves via `/space/api/wiki/v2/tree/m_get_node/?wiki_tokens=`. **mode=7 includes table_cell blocks** (mode=1 omits them): 10 pages 2330 blocks incl. 648 table_cell → 34123 chars; **46/46 tables reconstructed as Markdown** via rows_id×columns_id→cell_set.block_id→cell child text (214 rows). `/api/doc_content?token=`; UI 查看正文 `#doccontentdlg`; CLI doc-content; UI smoke 70. Evidence: `doc-table-content-success.json` (supersedes old `doc-content-success.json`).
- **Service desk detail** (same day): `13008 oncall.PullOncallsByIDs` → businessHoursPeriodsMs/en/i18n; `/api/oncalls` enriched + `/api/oncall_detail?id=`; 工作台 oncall row → `#oncalldlg`; CLI `oncall-detail`; UI smoke 70. Evidence: `oncall-detail-success.json`.
- **Instant meeting create** (same day): 2205 CREATE_VIDEO_CHAT self-only MEET (request `videochat.CreateVideoChatRequest`, decode response `videoconference.v1.CreateVideoChatResponse`) → meetNumber 732728349/769956064; 2315 FORCE_LEAVE → 89208 history `MEETING_END`. `/api/vchat_create|vchat_leave`, UI meet dialog `#newmeetbtn/#newmeetleavebtn` (auto-leave on close), CLI `vchat-create|vchat-leave`; UI smoke 70. Evidence: `vchat-create-success.json`. Join URL: `89301 GetMeetingURLInfo` → `meeting_url` `https://vc.feishu.cn/j/<no>`, UI `#newmeetjoinurl`; evidence `vchat-meeting-url-success.json`.
- **Permanent empty TRASH** (same day): 3507 `MultiThreadsPermanentlyDelete` needs **isFromRpc:true** and all messageBizIds; 13→8→0, then endpoint 1→0. `/api/mail_empty_trash`, UI `#mailemptytrashbtn` 清空已删除, CLI `mail-empty-trash`; TRASH now 0; UI smoke 70. Evidence: `mail-empty-trash-success.json`.
- **DOCX title rename** (same day): POST `/space/api/doc.v2/update_title` {token,obj_type:22,title} (obj_type required); `/api/doc_title_update` resolves wiki token via m_get_node; UI `#doccrenamebtn` 改名; CLI `doc-rename`; 知识问答→临时名→树/client_vars title=临时名→还原 知识问答; UI smoke 70. Evidence: `doc-title-edit-success.json`.
- **Service desk entry** (same day): 13002 `oncall.PutOncallChatRequest {userId:self,oncallId}` → chatId 7295990999992696836 (`jiazhendong's 石头百事通`, GROUP 2). `/api/oncall_enter`, UI `#oncallenterbtn` 进入服务台 → auto-switch main message view via switchMainToChat, CLI `oncall-enter`; UI smoke 70 (adds `oncall entry switches main chat`; first oncall IT Support chat 7538727867912503300). Evidence: `oncall-entry-success.json`.
- **Alpha.10 automated re-check (2026-12-27, same day — Day 3 not claimed)**: read-only `smoke-test` **14/14** and
  `smoke-alpha5` **25/25**; SSE push confirmed at position 302; Frontier test-hook close → frontier_closed →
  frontier_connected(reconnect:true) → push after reconnect at position 303. Both test messages recalled (status DELETED,
  text empty). UI smoke **70/70** same build. Evidence: `evidence/trial-recheck-alpha10.json`.
- Day 3 multi-day trial and explicit user confirmation remain pending before plugins; SSE/reconnect re-check passed on alpha.10.

## Issue template

```
- Date / commit:
- What I did:
- Expected:
- Actual:
- Severity: blocker / major / minor
- Evidence (no secrets):
```

## Exit criteria before plugins

- [x] 3 consecutive daily trial logs with no blocker/major unresolved issue (Days 1–3: 2026-12-27..29;
  Day 4 added 2026-12-31 on alpha.34; minor issues found during the trial were fixed and released
  as alpha.35–alpha.37 on 2026-12-31, with no blocker/major regression)
- [x] smoke + SSE + SSE reconnect tests pass on the trial build (alpha.37 packaged smoke 14/14 +
  25/25 and runtime `loggedIn=true` + `frontier_connected`; SSE push/reconnect last exercised on
  Day 4 alpha.34: pos 314/315, auto-recalled and DELETED; UI smoke 72/72 on alpha.37)
- [x] known gaps documented in README (server search now has UI load-more; Emacs media rendering and
  the deferred advanced gaps remain documented)
- [x] no credentials / chat text in tracked files — `npm run secret-scan` PASS (current 251 files,
  0 findings, trackedSensitive=0 historySensitive=0; cookie names are field names/examples only);
  earlier hygiene evidence `credential-hygiene-audit.json`; no private chat excerpts in tracked
  files (manual)
- [ ] user explicitly confirms the trial looks good (the user chose to continue trialing alpha.37 on
  2026-12-31; explicit plugin-phase confirmation remains pending)

## Final-build trial log (alpha.20 → alpha.37)

Started 2026-12-27 on the feature-complete build. Old Day 1/Day 2 rows above were pre-feature builds; original Day 3 remains blank.
Current build for subsequent trial days: **alpha.37** (2026-12-31); next step is Day 5 on the next calendar day.

- **Final-build Day 1 — 2026-12-27 — commit da86c6a (alpha.20 target 1cf8a95)**: UI smoke **70/70**; read-only smoke-test **14/14**; smoke-alpha5 **25/25**; 14 offline tests; secret-scan PASS (202 files at Day1; current 205); **SSE pos304 + reconnect pos305 pass** (manual recall); after auto-recall fix rerun pos306/307 recall 200→DELETED; TRASH 0 / INBOX self-test hits 0; CI 52103033583 success. Checked: mail send/empty trash, task edit, calendar description, cloud doc mode7 content + 46/46 markdown tables + DOCX rename, service desk detail/entry, instant meeting create/leave/join URL. Evidence: `trial-final-build-day1-alpha20.json`.
- **Final-build Day 2 — 2026-12-28 — build alpha.27 (target cbdd756, main 27946aa)**: read-only smoke-test **14/14**, smoke-alpha5 **25/25**; UI smoke **70/70** (after fixing mail-full check to pick longest INBOX row — day roll changed first mail to short 学习提醒通知); SSE **pos308** + reconnect **pos309**, auto-recall 200 → both DELETED; last3 307/308/309 DELETED; chats160 muted3; TRASH0/INBOX0. Evidence: `trial-final-build-day2-alpha27.json`. No blocker/major issue.
- **Final-build Day 3 — 2026-12-29 — build alpha.32 + Frontier fix (a3a48ed, released as alpha.33)**: read-only smoke-test **14/14** (178 chats; file download 41,039,875 B; guarded send/recall 403); smoke-alpha5 **25/25**; UI smoke **70/70** (temporary `allowSend` copy, removed); 14 offline tests; secret-scan PASS (239 files). SSE push **pos 311** + reconnect **pos 312** pass after the Frontier fix, auto-recall 200 → both DELETED; positions 307–312 all DELETED; UI self-test mail permanently removed from TRASH; TRASH 0 / INBOX self-test hits 0. Desktop app was logged out during earlier research; restored via QR with **记住我的登录状态** checked, verified auto-login after quit+relaunch, and the desktop session was re-imported. Evidence: `frontier-desktop-push-fix.json`, `release-alpha33-success.json`.
- **Continued trial decision (2026-12-29)**: the user chose to keep trialing alpha.33 for a few more days; record further trial days on subsequent calendar days (Day 4 recorded on alpha.34, 2026-12-31). The plugin phase is deferred until a later explicit confirmation.
- **Final-build Day 4 — 2026-12-31 — build alpha.34 (`dc38a0b`, released as alpha.34)**: source read-only smoke-test **14/14** (198 chats) and smoke-alpha5 **25/25**; packaged dist alpha.34 **14/14** (197 chats; known-file download **41,039,875 B**) and **25/25**; packaged dist runtime check `/api/status` `loggedIn=true` and `/api/events` `hello` + `frontier_connected` on temp port 38230 (stopped afterwards); UI smoke **70/70** (temporary allowSend copy removed); offline tests **16/16**; secret-scan PASS (241 files). SSE push **pos 314** and reconnect **pos 315** both confirmed via SSE, auto-recall 200 → history status **DELETED**; UI-smoke test mail verified as `UI mail_send 自测正文。` and permanently emptied; **TRASH 0**. Remote helper loopback simulation: direct 403/321001 → helper 200 `application/zip` 27,631,588 B, SHA-256 `27adfc…96759`, `x-feishu-download-fallback: remote-helper`; missing/wrong token 401. Native activation research: independent web session reached registered state but download remained 403/321001 by tenant login-method policy (no policy bypass). Official desktop remained signed in. Evidence: `trial-final-build-day4-alpha34.json`, `release-alpha34-success.json`. No blocker/major regression found on alpha.34.
- **Build alpha.35 released 2026-12-31 (same day; no new trial day claimed)**: ships the helper JSON-attachment fix + 7 offline helper tests (`npm test` 23/23). Packaged alpha.35 read-only smoke **14/14** (199 chats at run time) and smoke-alpha5 **25/25**; separate known-file download **HTTP 200 / 41,039,875 B**; runtime `/api/status` `loggedIn=true`, `/api/events` `hello` + `frontier_connected`. alpha.36 followed later that day. Evidence: `release-alpha35-success.json`.
- **Build alpha.36 released 2026-12-31 (same day; no new trial day claimed)**: UI message search **加载更多** via `end_time` cursor with cross-page dedupe; `next_end_time` now returned for `fetchAll` too. Source UI smoke **71/71** (load-more 169 → 336 unique; temporary allowSend copy removed; TRASH 0); packaged smoke **14/14** (195 chats) + **25/25**; known-file download **HTTP 200 / 41,039,875 B**; packaged runtime `loggedIn=true` + `frontier_connected`; packaged search cursor 169 → 337 unique. alpha.37 followed later that day. Evidence: `release-alpha36-success.json`, `search-load-more-ui-success.json`.
- **Build alpha.37 released 2026-12-31 (same day; no new trial day claimed)**: service-desk synthetic sidebar row is cached and merged across in-page `loadChats()` reloads, staying selected; server row replaces it if `/api/chats` later includes the chat (page-session cache only). Source UI smoke **72/72** (new `oncall synthetic row survives chat reload` passes; load-more 169 → 337 unique; temp allowSend removed; TRASH 0); packaged smoke **14/14** (196 chats; known-file download **HTTP 200 / 41,039,875 B**) + **25/25**; packaged runtime `loggedIn=true` + `frontier_connected`. Next trial day should use alpha.37. Evidence: `release-alpha37-success.json`, `oncall-row-persistence-ui-success.json`.
- **Continued trial decision (2026-12-31, 20:17 local)**: at the trial/next-step prompt the user chose **继续试用 alpha.37**; the plugin phase remains deferred. Evening read-only check on the alpha.37 dist: smoke-test **14/14** (195 chats) and smoke-alpha5 **25/25**, VERSION `0.1.0-alpha.37`, official Feishu signed in (14 processes; main window 飞书). Day 5 is not claimed because it is still 2026-12-31; record **Day 5 on alpha.37 on the next calendar day**. Evidence: `trial-continuation-alpha37-2026-12-31.json`.

- **Final-build Day 1 follow-up (same day, alpha.21/alpha.22)** — service desk auto-switch main view + temporary highlighted sidebar row from /api/chat_info; SSE tests now auto-recall. UI smoke **70/70** on alpha.22 code (`398ed35`); read-only 14/14 + 25/25 on unchanged server. Still Day 1; Day 2 not claimed (clock 2026-12-27).
