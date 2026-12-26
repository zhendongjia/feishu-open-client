# v0.1.0-alpha.4 — full emoji picker, thread view, desktop shell, CI

Fourth public pre-alpha snapshot. **Unofficial / for personal trial use only.**

## Changes since v0.1.0-alpha.3

- **All 182 official reaction emoji** in a shared picker dialog (official images; all 182 image
  URLs HTTP 200). Replaced per-message 31-option selects with a `＋回应` button.
- **Thread drill-down**: `GET /api/thread_messages`, CLI `thread-messages`, and UI topic view
  (回复 N / 话题 → 话题视图 → 返回会话). Verified root replyCount=21 → 22 members.
- **Message editing wired** via `messages.EditMessageRequest` cmd 900010 (`/api/edit`,
  MultipipeClient.editTextMessage, UI 编辑, CLI edit). Gateway accepts the command but the test
  tenant rejects with `管理员已设置不允许编辑消息`; live success is not verified. No edit-history
  protocol found; editVersion/editTimeMs/is_edited metadata is surfaced.
- **Desktop shell**: `npm run desktop` / `desktop.cmd` starts the local server and opens a
  dedicated Chrome/Edge `--app` window; closing the window stops the server (lifecycle verified).
- **GitHub Actions CI enabled** at `.github/workflows/ci.yml` (Ubuntu, Node 24, npm ci + npm test);
  first run 51982438187 completed successfully. `workflow` scope added to the GitHub CLI token.
- Offline tests: 14 passed (added rich-text edit payload fixture).
- README Chinese UTF-8 restored and verified after a PowerShell encoding roundtrip; tracked-file
  mojibake scan returned 0.

## Known limitations

- QR-only web sessions still get HTTP 403/321001 for original FILE downloads under the test
  tenant's admin policy; optional `download_cookie` fallback or desktop-cookie login works.
- Message editing is tenant-admin gated (test tenant rejects); edit-history view has no protocol
  found.
- No signed installer yet: desktop shell is a zero-dependency Chrome/Edge app-window launcher.
- Multi-day trial: Day 1–2 logged; Day 3 and user confirmation still pending.
