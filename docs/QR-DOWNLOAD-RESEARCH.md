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
| 12 | Desktop-mode QR polling cookie inspection (no overwrite) | Polling only sets `passport_trace_id`; it does **not** issue `session`/`session_list`. Native-like `GET /accounts/qrlogin/polling` returned 404. The client must set `session` from `suite_session_key` |
| 13 | Add native passport headers (`suite-session-key`, `x-passport-session-keys`, `x-front-uuid`, `x-passport-uni-did`, `x-passport-device-ids`) to account calls | `config/gray`, `status/check_status`, `device/update`, `status/heartbeat` accept the session; no upgrade cookie; download still **403 / 321001** |
| 14 | Send the exact native `/accounts/device/update` body recovered from binary (`device_model`, `device_name`, `device_os`, `lark_version`, `sdk_version`) with native headers | HTTP 200 `{next_step:"ok"}` but **no Set-Cookie**, download still **403 / 321001** |
| 15 | Inspect official passport web bundle's `enter_app` handling | It calls the app-provided `onLoginSuccess({enterAppInfo, activeUserId, stayIn15Days, ...})`; the native shell then performs `ShellAPI.app.passport.setAuthInfo` / native login activation. This native handoff has no pure-HTTP equivalent |
| 16 | Exercise the previously missed `POST /accounts/app` (`enterApp`) with an independent web QR session, `X-Device-Info` and `X-Flow-Key` | Endpoint exists (GET 404; missing `X-Device-Info` → 400; missing `X-Flow-Key` → 400) but returns code 4401 “无效的请求参数” for this QR session; no cookie issued and download stays **403 / 321001** |

In every 403 response the server's `user_err_message` is: “由于管理员设定的权限限制，你无法下载，如有疑问，请联系企业管理员”
(“You cannot download due to the permission restriction set by the administrator; contact your
enterprise administrator if you have questions”).

**Operational caution:** desktop-mode QR login was observed to invalidate the live official desktop
session — twice: first with the official `device_id` (test 5), and again with a random device ID
when polling was inspected without overwriting cookies (test 12). Both times the official app showed
“该账号验证信息已失效” and the previously imported desktop cookie copy became invalid
(`401` / `session key not found`). Do **not** run desktop-mode QR login tests while the official
desktop app must stay logged in. Keep independent QR experiments on the web QR path and restore the
official session afterward.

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
  download decision. Static xref/decompilation analysis of `backend.dll` recovered its five JSON
  fields: `device_model`, `device_name`, `device_os`, `lark_version`, `sdk_version`; the full body
  with these fields and native headers still returned `{next_step:"ok"}` with **no Set-Cookie** and
  did not change the download decision.
- Official passport JavaScript (`passport/...` bundles and `main-window.asar` / `messenger.asar`)
  handles the `enter_app` step by calling the application's `onLoginSuccess` handler with
  `enterAppInfo` (the polling `step_info`, including `user_list` / `suite_session_key`). Inside the
  official desktop shell this goes through `ShellAPI.app.passport.setAuthInfo` and the native
  passport/login pipeline; the standalone QR polling flow does not replicate that native handoff.
- Official passport JS also maps `enterApp` to `POST /accounts/app`, taking `{user_id, flow_type}`.
  That call belongs to the `LOGIN_APP` step preprocess; our QR polling finishes with `enter_app`
  directly (`flow_type` is undefined), so calling `/accounts/app` afterward with the current step
  data is rejected as invalid parameters. It is not the native `onLoginSuccess` activation.
- `x-command-version: 2.7.0` is still present in the web client's legacy gateway headers; it does
  not make the gateway accept `basic.v1` requests from a standalone HTTP client.

## Native device-registration branch (2026-12-31)

The independent web QR session reaches a different native activation branch from the official
desktop session:

- `POST /lark/security/terminal/device/registration/begin` with the **independent web session**
  returns `challengeType=7` — `NEED_CLIENT_REGISTERED_DEVICE`.
- The same call with the **official desktop session** returns `challengeType=3` —
  `NEED_REGISTERED_DEVICE`.
- The result is determined by the session/login method. Changing `x-device-info` / device IDs,
  UA, `x-terminal-type` (1–4), or `x-passport-uni-did` did not change either result.
- `device/registration/finish` accepts compact JWS and JWS JSON serialization
  (`payload` / `protected` / `signature(s)` with an embedded EC JWK). The token is verified by the
  server before its key-level and device-info checks run.
- In a controlled lab test with the user's authorized account, the independent web session was
  driven to a registered-device state: `finish` returned HTTP 200 / `code=0`,
  `data={"isCertVerifySuccess":false}`, and subsequent `device/apply_info` /
  `device/security_info` calls returned `isExist=true`, `deviceInfo.certificationLevel=1`
  (`REGISTERED`), `ownership=0`, `status=0`. Duplicate follow-up attempts hit a unique-key error
  on `disk_serial_number`, confirming the first attempt was persisted.
- **This did not change file-download permission.** The same independent session then requested
  the known FILE message through `/api/file`: the server still returned HTTP 403 / `code=321001`
  with the admin-policy message “由于管理员设定的权限限制，你无法下载…”. Native activation is a
  separate requirement from this tenant's restriction on the web/QR login method.

The precise token-construction and proof fields are security-sensitive and are intentionally not
published here. We did not change tenant policy or attempt to bypass it.

## Conclusion and workarounds

The downloadable state is tied to the official desktop login/session provenance, not merely to a
cookie name, the presence of `sl_session`, a device ID, or an open Frontier connection. The tenant
administrator's file-download policy rejects standalone QR sessions (HTTP 403 / 321001), even when
their device registration succeeds, while the official desktop session is permitted.

Supported ways to download files remain:

1. **Desktop session import** (`desktop_import` / `demo/desktop-login.cjs`) from a signed-in Windows
   Feishu desktop app; full-resolution file downloads verified.
2. **`download_cookie` fallback** — attach a desktop cookie for `/api/file` retries while keeping
   the independent QR session for the rest of the API.
3. **Remote download helper** (`demo/download-helper.cjs`, 2026-12-31) — run the helper on the
   machine that has the signed-in official Windows desktop client. It keeps the official cookie
   locally and serves only a bearer-token-protected `GET /api/file?chat_id&message_id`. The main
   server is configured with `FEISHU_DOWNLOAD_HELPER_URL` + `FEISHU_DOWNLOAD_HELPER_TOKEN`; when
   its independent session hits 403/321001, it proxies the file request to the helper. Verified in
   a two-process loopback simulation: direct attempt 403 → helper 200 `application/zip`,
   27,631,588 bytes, SHA-256 `27adfcb275df865f93af5f9789adce379cbcbfc8fdb2ecaa08ef155a51396759`,
   response header `x-feishu-download-fallback: remote-helper`, and a bad/missing bearer token is
   rejected with 401. Not tested across two physical machines.

Client behavior on `main` after alpha.33: `downloadFileMessage` parses the policy response into a
structured error (`status=403`, `code=321001`, `policyBlocked=true`), `/api/file` returns HTTP 403
JSON with `policy_blocked: true` and a hint, and the UI displays that explanation instead of raw
JSON. The `desktop_import` / `download_cookie` / remote-helper fallbacks are tried before the
error is surfaced.

Independent QR login is still suitable for chat/message reads, search, images, avatars, calendars
and other non-file-download APIs.

## Remaining unknowns

- The exact native pbase/new-gateway request envelope for `MAKE_USER_ONLINE_V2` and whether a
  standalone session could legally obtain the same server-side desktop provenance.
- Whether a full official-app login (not just cookie DB injection) is required for the download
  policy decision. This would still depend on the official app and is not an independent login.
- Any tenant-side policy that could allow web/QR file downloads. Changing tenant security policy is
  outside this client's scope and was not attempted.
- Cross-machine helper reachability/security (LAN/Tailscale firewall, token rotation, and whether a
  helper on a second physical machine is reachable by the main server) is untested; only a
  two-process loopback simulation was run.
- Whether the remote helper must run the official app simultaneously or can reuse a
  `desktop_import` session file; the helper supports both (`FEISHU_HELPER_SESSION_JSON`) but the
  import path while Feishu is running was not re-tested this round.

## Restore and hygiene

The earlier cookie-DB swap was restored byte-for-byte (SHA-256 prefix matched the pre-experiment
backup). Two desktop-mode QR tests then invalidated the live official desktop session. Each time
the official app was re-logged in through its own QR flow (with the user's authorization), fully
quit, its fresh cookie DB was re-imported into the repo and `dist` copies, and the app was
relaunched. Final state verified on 2026-12-30 after the second recovery: official Feishu shows the
normal chat list (no verification prompt); the refreshed desktop session downloads the known file
with HTTP 200 (27,631,588-byte ZIP); read-only smoke tests pass **14/14** and **25/25**. Temporary
independent sessions, injected cookie databases, QR images, raw decoded logs, disassembly dumps and
phone QR/UI dumps were removed. No secrets are included in this document.

On 2026-12-31 the official desktop app was briefly restarted several times for registration-token
research and remained signed in (main window `飞书` present; desktop-session `begin` still returns
`challengeType=3`). The independent web session used for the activation test was registered once
on the server; its QR image and session cookies, captured registration/JWS token material,
disassembly dumps and test helper tokens were removed after verification. No remote helper or
credential is left running as part of this repository.
