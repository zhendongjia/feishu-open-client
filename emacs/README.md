# Emacs thin client for the standalone Feishu demo

`feishu-demo.el` is a small, dependency-free Emacs UI over the local Demo HTTP API.
It is intentionally a thin client: all protobuf/cookie/gateway logic stays in Node.

## Requirements

- GNU Emacs 29+ (built-in `json.el`, `url.el`, `button.el`; tested with GNU Emacs 30.1)
- the Demo server running:

```powershell
node demo/server.cjs
```

- a valid `demo/session.local.json` (set `auth.allowSend: true` only if you want `s`/`r` send).

## Load

```elisp
(add-to-list 'load-path "/path/to/feishu-open-client/emacs")
(require 'feishu-demo)
;; optional: (setq feishu-demo-base-url "http://127.0.0.1:3377")
M-x feishu-demo-open
```

## Keys

### Chat list (`*Feishu chats*`)

- `RET` open the chat under point (full history via `/api/messages`)
- `g` reload chat list
- `q` close window

### Chat buffer (`*Feishu: <title>*`)

- `g` reload full history
- `s` send a text message (needs `auth.allowSend: true`)
- `r` reply to the message at point (`root_id`; server also fills `parentId`)
- `/` search current chat's full history (`/api/search`)
- `a` toggle 5s auto-refresh (poll `/api/position`; reload when last position grows)
- `m` mark current chat read (`/api/read`)
- `d` recall the message at point (`/api/recall`, confirmed)
- `q` quit window

## Verified in batch mode (Emacs 30.1)

- Loaded `feishu-demo.el`, called `/api/status` → `loggedIn: true`
- `/api/chats` → 164 chats; chat list buffer rendered (9,944 chars)
- Opened a chat → `feishu-demo-messages-mode`; full history = 343 messages (51,673 chars)
- Self chat opened: 279 messages; `feishu-demo-search "协议复刻"` → scanned 279, count 1
- `feishu-demo-send` sent one self message (id `7723594749176745256`, position 279) and refreshed history
- `feishu-demo-mark-read` returned `max_position=279`; auto-refresh toggle and poll path tested
- `feishu-demo-reply-at-point` and `feishu-demo-recall-at-point` commands defined

## Not in the Emacs client yet

- inline image/file rendering (use the web demo or `/api/image`, `/api/file`)
- attachment upload
