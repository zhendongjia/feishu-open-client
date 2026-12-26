# Revised plan (user direction, round 1)

User direction: finish all missing features first; make an **open-source complete client**; put the
code on GitHub; trial it for several days until it is solid; only then build plugins.

## Gate 0 — Protocol completeness

Known gaps to close before calling the client complete:

- [ ] Server-side message search (search.v2 via `lark_sdk_invoke_v2` / bridge or another route;
      current search is local full-history filtering)
- [x] IMAGE send reusing an existing ImageV2 image_key: `Content.imageKey` + wire field 10 set to
      imageKey (descriptor: `cryptoToken`; reference plugin: `thumbnailKey`). Verified self
      positions 282 and 283, type IMAGE, readback crypto/imageKeys; /api/send_image + UI button.
- [ ] Image upload from a local file / obtaining a brand-new image_key (gateway upload commands
      1070014/31 returned `command not found`; reference uses Official API app credentials)
- [x] FILE send reusing an existing file_key: `Content.fileKey` + `fileName` via PUT_MESSAGE(5).
      Verified self positions 284 and 285; /api/send_file + UI 再次发送文件.
- [ ] File upload from a local file / obtaining a brand-new file_key
- [ ] Avatar fetch/render (avatar urls use p*.pstatp.com which did not resolve in the test env)
- [ ] Message coverage: CARD, complex POST, thread fields, edited/deleted states, replies etc.
- [x] Reaction write (`PUT_REACTION` / `DELETE_REACTION`) and UI display (THUMBSUP toggle;
      arbitrary emoji picker pending)
- [ ] Calendar event continuation beyond FIRST_SCREEN
- [ ] Push reconnect/resume and coverage of other push commands besides PUSH_MESSAGES
- [ ] Login: expiry handling, logout, refresh, multiple accounts

## Gate 1 — Complete open-source client

- [ ] Stable login screen + session persistence (never commit credentials)
- [ ] Chat list / unread / search / filters
- [ ] Message timeline with full type rendering, images, files, links
- [ ] Compose: text, @ picker, reply, mention, recall, reactions, attachments
- [ ] Read/unread UX, notifications, error/retry states
- [ ] Contacts/profile, calendar, settings
- [ ] Desktop shell/packaging (after the Node + local web UI is stable)
- [ ] Tests, docs, CI, release notes, license/security check

## Gate 2 — GitHub release

- [x] Clean repository skeleton + local initial commit (`d8dbdbb`)
- [ ] Confirm GitHub owner/repo + public visibility + license with user
- [ ] Authenticate GitHub CLI and push; add topics/description
- [ ] Confirm no credentials / chat text in tracked files
- [ ] Publish first pre-release

## Gate 3 — Multi-day trial

- [ ] Use daily for several days; record issues in a local trial log
- [ ] Fix regressions; rerun smoke + SSE tests
- [ ] Ask user to confirm before calling it stable

## Gate 4 — Plugins

- [ ] Only after trial sign-off: define plugin API / extension points
