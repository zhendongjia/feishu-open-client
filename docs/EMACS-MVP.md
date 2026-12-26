# 飞书 Emacs 客户端：只读 MVP 落地方案（v0.3，multipipe 读路径已打通）

> 基于报告 `REPORT.md` 的协议结论（Feishu desktop 8.12.0.28）。
> **2026-12-26 晚更新**：原版假设 `GET_CHAT_MESSAGES` 走 `/im/gateway/`，该结论已撤回。
> 实际 1020 重号（`im.v1.GetChatMessagesRequest` 与 `feed.PullFeedGroupsRequest`），且运行时点击触发的
> GET_CHAT_MESSAGES 从本地 DB/预加载数据返回，没有发出 gateway 请求。详见 REPORT §5.8。
> **后续进展**：已用 gateway 70007 PullChangeLists → 70006 PullMultiPipePackets 成功拉到并解码
> `messages.PushMessagesRequest` 的 `entities.Message`。详见 REPORT §5.10 与
> `evidence/runtime-multipipe-read-path.json`。1020 本身仍不是 gateway 命令。
> 目标仍是：在 Emacs 里只读看会话/消息并接收通知；不发送、不自动回复，不保存 token 或聊天正文副本。

## 1. MVP 范围

**做**

- 会话列表（名称、未读、最后一条时间）
- 打开一个会话，按位置向前/向后翻页查看历史消息（multipipe 70007/70006 已打通，历史分页待完善）
- 收到新消息时通知（先计划用 `PUSH_MESSAGES_V2` 5065；若推流不可得，需确认可用的同步接口）
- 标记已读可以选择不做；如做，只调 `UPDATE_MESSAGES_ME_READ` 1021（需先确认其真实传输通道）

**先不做**

- 发消息/回复/转发、文件上传、搜索、日历、会议、机器人
- 任何群发、自动回复、绕过权限或风控逻辑

## 2. 架构：本地 bridge + 薄 Elisp UI

```
┌──────────── Emacs (elisp) ────────────┐
│ feishu-chat-mode buffer  │ 会话列表  │
│ 调用 json-rpc 客户端 (JSON lines)      │
└──────────┬────────────────────────────┘
           │ stdin/stdout JSON lines（或 127.0.0.1 随机端口）
┌──────────▼────────────────────────────┐
│ feishu-bridge (Node 24)               │
│ - protobufjs codec (本目录 prototype)│
│ - cookie/session adapter              │
│ - multipipe 只读适配器（70007/70006）  │
│ - gateway（仅已确认命令；写操作先不做）│
│ - 缓存（只放内存）                    │
└──────────┬────────────────────────────┘
            ▼
┌────────────────────────────────────────┐
│ gateway 70007 PullChangeLists           │
│  → 70006 PullMultiPipePackets           │
│  → messages.PushMessagesRequest          │
│  → entities.Message（只读样本已解码）   │
└────────────────────────────────────────┘
```

### 为什么不用纯 Elisp

- Elisp 做 protobuf（描述符、varint、bytes）很费事，Node 的 protobufjs 已能直接复用。
- 需要长连接/推送、重连、gzip、protobuf 编解码、错误重试和 cookie 会话；本地 Node 进程更方便调试。
- Emacs 只负责 UI/键位/缓冲区，不把协议 JSON 结构散进 UI。

### JSON 协议（v0.1）

Bridge 从 stdin 读 JSON lines，向 stdout 写 JSON lines。stdout 不混日志（日志走 stderr 或文件）。

```json
{"id":1,"method":"list_chats","params":{"limit":50}}
{"id":2,"method":"get_messages","params":{"chat_id":"<id>","count":20,"position":1234,"scene":4}}
{"id":3,"method":"mark_read","params":{"chat_id":"<id>","max_position":1234}}
```

返回：

```json
{"id":2,"result":{"chat_id":"<id>","messages":[...],"data_complete":true,"missing_positions":[]}}
{"id":2,"error":{"code":"...","message":"..."}}
```

事件（无 id 的通知）：

```json
{"event":"message_push","params":{"chat_id":"<id>","message_ids":["..."],"positions":[1235]}}
{"event":"connection_state","params":{"state":"connected|reconnecting|logged_out"}}
```

## 3. 协议层：截至 2026-12-26 晚

### 3.1 已确认

- 当前主窗口的历史消息调用是 Rust SDK：`[call:rust] call start GET_CHAT_MESSAGES(1020)`。
- **数值 1020 重号**：
  - `basic.v1.Command` / api-registry：1020 = `GET_CHAT_MESSAGES` → `im.v1.GetChatMessagesRequest/Response`
  - `improto.Command`：1020 = `PULL_FEED_GROUPS`（feed 的 `feed.PullFeedGroupsRequest/Response` 也在这个号上）
- 点击触发的那次 `GET_CHAT_MESSAGES`（09:36:42.592Z → .714Z，129ms）在 larksdk 日志中显示：
  `GCM0_Start Get Chat Messages` → `GCM0_After From Database And Preload Success` → `Invoke Lark SDK ... end ... command GET_CHAT_MESSAGES`。
  该调用窗口里的 gateway 请求是 70006、70007、1060015 等，没有 1020。
- TTNet 日志中 `command=1020` 到 `/im/gateway/` 的记录，larksdk 的 `[im-gateway] fetch start` 里带
  `invoke_chain Some("[FrontierOpen, FeedSync]")`，属于 feed sync，不是 GET_CHAT_MESSAGES。
- 直接用本人 cookie + 实际 larksdk trace 中的 gateway headers，向 `/im/gateway/` 发
  `improto.Packet{cmd:1020,payload:GetChatMessagesRequest}` → HTTP 400 `PullFeedGroups invalid request`。
  说明不能在 gateway 上按 1020 重放读消息。
- `im.v1.GetChatMessagesRequest` 的字段/枚举已从 `pb.desc` 确认；
  `prototype/codec.cjs` 可 offline encode/decode（请求 36B；包进 `improto.Packet` 55B 只是编码示例，**不是 wire 证据**）。
- gateway 的真实 Rust 请求头（larksdk trace）：`x-appid=1161`、`x-lgw-terminal-type=1`、`x-lgw-os-type=1`、
  `x-lgw-req-sdk-type=1`、`x-auth-user`、`x-request-id` 等；没有旧 JS gateway 的 x-web-version/x-command-version/x-source。
  实际 body 大小由 `body Some(57)` 可知，但该 57B 对应的是 feed 的 1020，**不能用于 GET_CHAT_MESSAGES**。

### 3.2 已打通：multipipe 只读读路径（2026-12-26 晚实测）

用本人 cookie + larksdk trace 头直接 POST `/im/gateway/`，成功走通：

1. `command=70007` + `multipipe.PullChangeListsRequest`
   `{infos:[{changeListIdentity:{changeListType:"CHAT"},cursor:0}]}`
   → 1 个 changeList；`subChangeListLastCursor` 里有
   `{changeListType:"MESSAGE", belongType:"CHAT", belongId:<chatId>}`。
2. 对目标 chat 再发 70007，identity 用上面的 MESSAGE/CHAT，cursor 0：
   → `changeList.pipeLastSid` 14 项（messageId → sid）。
3. `command=70006` + `multipipe.PullMultiPipePacketsRequest`
   `{pipeInfos:[{pipeEntity:{type:"MESSAGE",id:<messageId>},cursorSid:0}, ...]}` (14 项)
   → HTTP 200；23 个 `improto.Packet`：20 个 `PUSH_MESSAGES`（cmd 6）+ 3 个
   `PUSH_THREAD_REPLY_COUNT`。20 个 payload 都能用 `messages.PushMessagesRequest` 解码，
   其中 `messages` 是 `map<string, entities.Message>`，字段有 id/type/fromId/createTime/content/chatId/position 等。

**更新（§5.11）**：14 只是某个 chat 的结果，不是上限。用 CHAT changeList 的全部 165 个 MESSAGE 子 identity 批量查，单 chat 可到 79/77/66… 个 pipe；对 79 pipe 按 `hasMore`+`lastSid` 继续，2 页拿到 147 packet、53 条 entities.Message。`pullAllPackets` 已实现翻页。变更列表数量每次会变，完整 231 条历史仍未确认。
旧 cmd 7 `PULL_CHAT_MESSAGES` 在 gateway 直接返回 `command: 7 not found`，不能用。

### 3.3 当前命令/路径状态表

| 操作 | 入口 | 状态 |
|---|---|---|
| 历史消息 | multipipe 70007→70006 | **已打通只读样本**：14 pipe / 20 条 entities.Message；完整历史分页待确认 |
| 会话列表 | `MGET_CHATS(2)` 等 | 日志确认出现过；需区分是本地 DB 还是 gateway 路径 |
| 新消息通知 | `PUSH_MESSAGES_V2(5065)` | 运行时看到 `[push:rust]` receive；推流传输细节待确认 |
| 已读状态 | `UPDATE_MESSAGES_ME_READ(1021)` | 日志出现过；1021 也可能有重号，先别假设 gateway |
| 订阅 chat 事件 | `SUBSCRIBE_CHAT_EVENT(1100)` | 日志见过；参数待补 |
| gateway 写操作 | 例如 5 PUT_MESSAGE 等 | larkit 有实测；不属于本只读 MVP，不动 |

### 3.4 分页语义（GetChatMessages，编码层面）

- `scene`：1 FIRST_SCREEN / 2 SPECIFIED_POSITION / 3 PREVIOUS_PAGE / 4 NEXT_PAGE
- `strategy`：1 IGNORE_LOCAL_DATA / 2 RETURN_LOCAL_DATA / 3 SYNC_SERVER_DATA
- `position` + `count` + `scene` 做窗口分页；响应为 message_items[] + invalid/missing_positions[]
- 真实日志样例：`scene=4, count=10, position=262, strategy=3, redundancyCount=0, subscribChatEvent=false, needResponse=true`
- 这些字段可用于 codec/UI 数据模型，但获取数据时仍需底层本地 DB 或同步接口。

## 4. Emacs UI 的最小设计

- `feishu-chat-list-mode`：*Feishu Chats* buffer；每行一个会话；RET 打开
- `feishu-chat-mode`：*Feishu: <name>* buffer；`n/p` 下一条/上一条；`M-p/M-n` 翻页；`g` 刷新；`q` 退出
- `feishu-notify`：收到 `message_push` 时 `message` 或 `notifications-notify`
- 启动：
  - `M-x feishu-login`：只显示当前 bridge 登录状态（不通过 Emacs 输入密码/扫码；扫码在官方 App 或授权页）
  - bridge 自己负责 cookie/session
- 关键 Elisp：
  - `make-process` + `process-filter` 按 JSON 行解析
  - `json-parse-string` / `json-serialize`
  - `comint` 可有可无；建议 buffer 用 `text-property` 标记 message_id，便于刷新

## 5. 实施顺序与验收标准

1. **Codec（已完成）**：`prototype/smoke.cjs` roundtrip 成功（request 36B / packet 55B）。
2. **纠错（已完成）**：撤回“GET_CHAT_MESSAGES 走 gateway”的假设；不再向 gateway 重放 1020。
3. **Auth adapter（部分完成）**：已用临时 VSS 快照读取 Chromium Cookies（DPAPI + AES-GCM），
   得到 `.feishu.cn` 的 session/sl_session 等 cookie（只放内存/临时文件，已清理），
   并用实际 trace header 访问 gateway，返回业务 HTTP 400 `PullFeedGroups invalid request`。
   cookie 能用于 gateway，但 GET_CHAT_MESSAGES 需要寻找真正读通道。
4. **读数据源（初版已打通）**：已成功用 gateway 70007（PullChangeLists）→ 70006（PullMultiPipePackets）
   拉取并解码 `entities.Message` 样本。接下来要解决 cursor 0 只有 14 个 message pipe / `hasMore=false`
   的完整历史分页问题（试 `isInitialScene`、cursorSid 翻页、其他 cursor 语义）。
5. **本地 bridge**：实现 `list_chats` / `get_messages`；错误、超时、重连状态有 JSON 错误码。
6. **Emacs UI**：会话列表 + 聊天 buffer 显示（只读）；输入框不提供发送。
7. **Push**：multipipe 路径已经可轮询；先用轮询，推流细节（Frontier push / 5065）确认后再切事件。

## 6. 风险与注意

- 非官方客户端是服务条款灰区，账号有风险；仅限本人授权账号，不做批量操作。
- cookie、token、chat 内容绝不写入报告或 git 仓库；bridge 日志只写调用名/耗时/错误码。
- 8.12 的命令号/chunk 会随更新变化，且**数字可能在不同命名空间重号**，必须连同 request 类型一起校验。
- 之前用系统代理没看到 1020 请求，是因为该次调用从本地 DB 返回（不是“Rust 一定不走代理”的结论）。
- 如果只想走合规路线，唯一稳定方向仍是官方 Open Platform（需要管理员建企业自建应用）。
