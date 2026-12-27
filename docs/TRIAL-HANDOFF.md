# Trial handoff — latest build v0.1.0-alpha.12

Status: **automated checks green; multi-day trial / explicit user confirmation still pending; plugins not started.**

## Trial build

- Release: <https://github.com/zhendongjia/feishu-open-client/releases/tag/v0.1.0-alpha.12>
- Target commit: `3a3956408803f9f1aaccc0eca0ad7c6881f03645` (see `evidence/release-alpha12-success.json`)
- Run from the repo (needs a valid local session; session files are ignored and never committed):
  - `npm start` → http://127.0.0.1:3377
  - headless UI regression: `npm run ui-smoke` (50 checks, needs allowSend=true session)
  - read-only regression: `node demo/smoke-test.cjs` (14), `node demo/smoke-alpha5.cjs` (25)
  - push: `node demo/test-sse.cjs`, `node demo/test-sse-reconnect.cjs`

## Last automated results (2026-12-27, same day — Day 3 NOT claimed)

- UI smoke **59/59** (`evidence/ui-smoke-success.json`)
- smoke-test **14/14**, smoke-alpha5 **25/25** (read-only)
- SSE push confirmed (pos 302); Frontier reconnect → push confirmed (pos 303); both test messages recalled
- `evidence/trial-recheck-alpha10.json`; latest UI smoke includes:
  calendars (write/RSVP/move/create/delete UI), mail status writes/restore/archive, server search categories
  (user/group/wiki/app), tasks uncomplete button, plus earlier modules.
- 14 offline tests; secret-scan PASS (177 files, 0 findings).

## What is still needed from the user

1. Actually use the client for a few days (Day 3 is blank in `docs/TRIAL.md`; current clock is still 2026-12-27, so it cannot be claimed yet).
2. Report issues with the template in `docs/TRIAL.md` (no credentials/chat正文 in reports).
3. Explicit confirmation that the trial looks good → only then start the plugin phase.

## Known blockers / pending (documented, not claimed)

- Client-side mail send is now implemented via gateway 3507 `change.draftSend` (MailMessageFull) with `/api/mail_send`, UI 写邮件, CLI `mail-send`; UI smoke 59. 8 self-test mails remain in own TRASH (permanent empty still pending).
- Task title edit now via 1050032 TODO_RICH_SUMMARY (1050100 still blocked); calendar description works via 1002006 map; cloud doc body works via client_vars (tables [表格]); 豆包工作 API still blocked.
- Day 3 multi-day trial + explicit user confirmation pending.
