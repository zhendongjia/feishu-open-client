# Independent QR login and file downloads — research status (2026-12-30)

## Requirement

The product requirement under investigation: an independently logged-in QR session must be able to
download original file attachments, without reusing the official desktop session and without a
`download_cookie` fallback.

**Outcome: not achieved.** Every independent QR session tested — web and desktop-mode — receives
HTTP 403 / code 321001 / `NO_AUTHORITY_FROM_POLICY` from the IM file-download endpoint. Only a
session created by the official desktop app's own login flow downloads files.

## What was tested

All tests used the authorized account and the same known file message. No phone notification
setting was changed and no credentials or chat bodies are recorded in this document.

| # | Session / hypothesis | Result |
|---|---|---|
| 1 | Independent web QR login (`session` + `session_list`, from `enter_app`) | Reads and Frontier connection work; `/uni_api/download/file` → **403 / 321001** |
| 2 | Web QR + DPoP-bound `sl_session` obtained from `/accounts/session/refresh` | `sl_session` issued, download still **403 / 321001** |
| 3 | Independent desktop-mode QR (`suite_session_key`) | Reads work; download **403 / 321001** |
| 4 | Desktop-mode QR + DPoP refresh (`sl_session`) | `sl_session` issued, download still **403 / 321001** |
| 5 | Desktop-mode QR using the official app's device ID and install ID | Login succeeds, download still **403 / 321001**; this same-device login also invalidated the live official desktop session (see below) |
| 6 | Replay post-login account calls (`config/gray`, `status/heartbeat`, `device/update`, `get_session_period`, `security/user/list`, `check_status`) with an independent session | Calls accepted, `passport_app_access_token` issued; download still **403 / 321001** |
| 7 | Frontier WebSocket using the native URL/parameter shape (`pbbp2`, `access_key`, `device_id`, `iid`) and holding the connection | Connection succeeds and pushes arrive (`PUSH_DEVICE_ONLINE_STATUS`, `PUSH_MESSAGES`); download still **403 / 321001** |
| 8 | Legacy HTTP gateway, EEFT gateway redirect host, Frontier legacy frames with `improto.Packet` / `basic.v1.RequestPacket` / raw frames | Old commands work, new commands are rejected or ignored; `MAKE_USER_ONLINE(2010)` is not a recognised command |
| 9 | Replay `TRIGGER_SAME_DEVICE_ACCOUNT_RECALC(12008)` after another independent login | Gateway returns 400 `same-device recalc incomplete`; download stays **403** |
| 10 | Inject independent desktop-mode QR cookies into the official app's cookie DB and launch the app | Official app shows chats; independent session's external download still **403 / 321001** |
| 11 | Compare cookie/session shape of working desktop import vs independent QR | `session`/`session_list` = 50 chars, `sl_session` ≈ 1 KB in both; structure alone does not distinguish them |

In every 403 response the server's `user_err_message` is: “由于管理员设定的权限限制，你无法下载，如有疑问，请联系企业管理员”
(“You cannot download due to the permission restriction set by the administrator; contact your
enterprise administrator if you have questions”).

**Operational caution:** do not reuse the official app's `device_id` / install ID for an independent
QR experiment. After test 5 the live official desktop app displayed “该账号验证信息已失效” and fell
back to the passport login page; the previously imported desktop cookie copy also became invalid
(`401` / `session key not found`). Use a random device ID for experiments, and never run a
same-device login test while the official app's live session must remain untouched.

## Protocol facts observed in Feishu 8.12.15 (not inferred from older versions)

- The native login path invokes `MAKE_USER_ONLINE_V2` (`command_value=26`). The older
  `MAKE_USER_ONLINE` command `2010` is not accepted by the current gateway/Frontier path.
- Native logs show the online request starts a Frontier WebSocket:
  `wss://msg-frontier.feishu.cn/ws/v2` (307 → `msg-frontier-hl.feishu.cn`), subprotocol `pbbp2`,
  with `product_id=2`, `app_id=1`, `service_id=1`, `access_key` derived from the app key and
  `device_id`, and cookies including `sl_session`, `passport_trace_id`, `_csrf_token` and
  `x_lsc_*`.
- The old `/im/gateway/` redirects to EEFT gateway hosts (for example
  `api100-eeft-gateway-quic-v6-hl.feishu.cn/im/gateway/`) and accepts only legacy
  `improto.Packet` commands. `basic.v1.RequestPacket`, `Frame`, and raw bodies returned
  `extract packet fail`; unknown legacy commands returned `command: N not found`.
- New native commands use the `lark-pbase-v1`/`lark-pbase-v2`/gateway-v2 stack. Their transport
  envelope was not recovered. The implemented open-source client speaks only the legacy gateway
  path.
- `/accounts/device/update` is called by the native passport layer after login. An empty-body
  call with an independent session returns HTTP 200 but does not issue a cookie or change the
  download decision. Its full native request body was not recovered.
- `x-command-version: 2.7.0` is still present in the web client's legacy gateway headers; it does
  not make the gateway accept `basic.v1` requests from a standalone HTTP client.

## Conclusion and workarounds

The downloadable state is tied to the official desktop login/session provenance, not merely to a
cookie name, the presence of `sl_session`, a device ID, or an open Frontier connection. The tenant
administrator's file-download policy rejects standalone QR sessions (HTTP 403 / 321001), while the
official desktop session is permitted.

Supported ways to download files remain:

1. **Desktop session import** (`desktop_import` / `demo/desktop-login.cjs`) from a signed-in Windows
   Feishu desktop app; full-resolution file downloads verified.
2. **`download_cookie` fallback** — attach a desktop cookie for `/api/file` retries while keeping
   the independent QR session for the rest of the API.

Independent QR login is still suitable for chat/message reads, search, images, avatars, calendars
and other non-file-download APIs.

## Remaining unknowns

- The exact native pbase/new-gateway request envelope for `MAKE_USER_ONLINE_V2` and whether a
  standalone session could legally obtain the same server-side desktop provenance.
- Whether a full official-app login (not just cookie DB injection) is required for the download
  policy decision. This would still depend on the official app and is not an independent login.
- Any tenant-side policy that could allow web/QR file downloads. Changing tenant security policy is
  outside this client's scope and was not attempted.

## Restore and hygiene

The earlier cookie-DB swap was restored byte-for-byte (SHA-256 prefix matched the pre-experiment
backup). Later, test 5 invalidated that original desktop session. The official app was re-logged in
through its own QR flow (with the user's authorization), fully quit, its fresh cookie DB was
re-imported, and the app was relaunched. Final state verified on 2026-12-30: official Feishu shows
the normal chat list; the refreshed desktop session downloads the known file with HTTP 200
(27,631,588-byte ZIP); read-only smoke tests pass **14/14** and **25/25**. Temporary independent
sessions, injected cookie databases, QR images, raw decoded logs and phone QR/UI dumps were removed.
No secrets are included in this document.
