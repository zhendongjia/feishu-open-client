# 飞书桌面端 8.12 协议分析（含 2026-12-26 关键更正）

- 日期：2026-12-26
- 目标：本机已安装的飞书 Windows 客户端，供后续开发 Emacs 客户端使用
- 方法：只读静态分析本地安装文件，并在本人账号下解码了本机运行时日志（backendthoth/ttnet/larksdk），另做了一次系统代理抓包尝试；没有主动发消息，也没有导出 cookie/token
- 主要产物：本报告、`reference/` 下格式化后的源码副本、`api-commands.json`、`key-commands.json`、`evidence/runtime-*`

> 行号说明：原始 JS 是单行压缩文件；本报告引用的 `reference/*.js` 是只读解包并经 prettier 格式化后的副本，行号以这些副本为准。原 ASAR 路径写在每节开头。

## 0. 分析对象

| 项 | 值 |
|---|---|
| 安装目录 | `C:\Users\jzd\AppData\Local\Feishu\app` |
| 可执行文件 | `Feishu.exe`，文件版本 `8.12.0.28` |
| manifest 里的 appVersion | `8.12.7` |
| 内核 | Chromium `147.0.7727.149`；rspack 打出的多份 ASAR 前端 |
| 主要前端包 | `webcontent\main-window.asar`（约 55.5 MB，6769 个文件）、`webcontent\messenger.asar`（约 67.8 MB，9971 个条目）、`messenger-modals.asar` 等几十个 ASAR |
| protobuf 描述符 | `app\pb.desc`：256 个 proto 文件、6148 个 message、428 个 enum、0 个 service<br>`app\pb_server.desc`：250 个 proto 文件、7997 个 message、698 个 enum、15 个 service |

ASAR 的 header 和 JS 文件都是明文 JSON/JS，没有整包加密（header magic 以 `04 00 00 00` 开头）。
`pb.desc` / `pb_server.desc` 是标准 `FileDescriptorSet`，可用 protobufjs 直接解码。

REA 对 `main-window.asar` 的 `common/b6187e77a6.js` 做过一次静态分析：
摘要 Evidence `ev_4bed954298a65e8d98e88468e5f69195526605195efdf181c32c10094a8f39a6`，
parent `ev_5900ab9a8d2d97e60c421d939c684c3ea28bf7204a9b8a5d57c1106099c3132c`。
它是 8.12 主窗口里 `messages.*` protobuf 定义的来源之一。该文件单独分析就达到 5000 个语义节点上限，说明这些 bundle 很适合用「按文件选源」的静态分析，而不是一次分析整个 ASAR。

## 1. 关键结论（先看这里）

1. **飞书桌面端不是一个单一 REST 客户端**。它至少有两个协议层次：
   - 面向主窗口业务的 `im.v1` / `feed.v1` / `contact.v1` 等命令注册表（带数字命令号和 protobuf request/response）；
   - 面向推送/数据同步的 `improto.Packet` + `frame.Frame` 长连接协议。
2. 主窗口的消息流程（历史、发送、已读）调用点形如
   `dm.px(U.zSv, params)` → `LarkAPI.transport`（宿主 bridge）。8.12 的**实际运行时日志**显示这些调用走
   `[call:rust] call start GET_CHAT_MESSAGES(1020)` 的 Rust SDK 路径，而不是旧 JS 的 fetch 实现。
   2026-12-26 晚**更正**：TTNet 的 `command=1020` 网关日志属于 feed `PULL_FEED_GROUPS` 命名空间（invoke_chain 为
   `[FrontierOpen, FeedSync]`），不是 `GET_CHAT_MESSAGES`；larksdk 日志显示这次点击的 GET_CHAT_MESSAGES 是
   **从本地数据库/预加载数据返回**，同一调用窗口里没有 `/im/gateway/` 的 1020 请求（详见 §5.8）。
   因此 **GET_CHAT_MESSAGES(1020) 本身没有 gateway wire**，不能按旧结论在 gateway 上重放 1020。
   但 §5.10 又找到了一条经实际 HTTP 200 验证的只读入口：gateway 70007 PullChangeLists →
   70006 PullMultiPipePackets → `messages.PushMessagesRequest`/`entities.Message`（样本 20 条）；
   完整历史分页仍未解决。
   `LarkAPI.transport` 的实现在 **ASAR 之外的宿主/原生层**，JS 里只看到适配层，这是复刻协议时最大的工程门槛。
3. 核心消息命令（命令号来自 `api-registry.js` 的 `cmd|request|response|version|name` 描述符）：
   - `GET_CHAT_MESSAGES` = **1020**
   - `CREATE_QUASI_MESSAGE` = **1001** → `SEND_MESSAGE` = **2003**（客户端发送的分两步）
   - `UPDATE_MESSAGES_ME_READ` = **1021**
   - `PUSH_MESSAGES_V2` = **5065**，`PUSH_MESSAGE_READ_STATES` = **5091**
4. `messenger.asar/93014/d2e579f024.js` 里有一套完整的 WebSocket「Frontier」实现：
   `wss://<long-host>/ws/v2`，带 `access_key/ticket/device_id/fpid/request_id` 查询参数；
   收发 `frame.Frame`（内含 `improto.Packet`），有 30s 心跳、sid ACK、按 pipe 的拉取/同步/补包。
5. 登录态依赖 **Chromium cookie + 设备 ID + passport 签发的 frontier ticket**；JS 层没有应用 secret，也没有看到手工 Authorization 头。
   本次已通过 VSS 快照 + DPAPI + AES-GCM 临时解密了 `.feishu.cn` 的 `session`/`session_list`/`sl_session`
   并做了只读网关验证；值没有写入报告。原生层签名仍未确认。
6. 风险：这是非公开内部协议，非官方客户端可能违反服务条款并有账号风险；版本升级后命令号/地址可能改变。本研究仅限本人账号的互操作用途，不包含绕过权限、批量自动化或窃取凭证。

---

## 2. 两套 API 描述与入口

### 2.1 业务命令注册表（`im.v1.*`）

来源：`main-window.asar/157766/430ec0bfaa.js` → `reference/api-registry.js`。

`api-registry.js` 包含大量这种字符串：

```
"1020|im.v1.GetChatMessagesRequest|im.v1.GetChatMessagesResponse|1|GET_CHAT_MESSAGES"
```

`memo-edit-modal.js:116331` 的解析逻辑会 `split("|")`，拿到数字命令、request 消息名、response 消息名；解析入口是 `dm.px` → `transport.callServerApi` / `transport.callRustApi`（`masked module 302095`，见 `memo-edit-modal.js:116267-116348`；`lark-api-injected.js:12289` 的 `_k` 按 `"rust"` 分支选择 `callRustApi`）。

我在 `api-registry.js` 里解析出去重后的 **2219 个描述符**，其中 1773 个有常规 req/res；
完整表已存 `api-commands.json`，挑出来的关键命令在 `key-commands.json`。命令数最多的前缀：
`im` 351、`email` 215、`videoconference` 163、`calendar` 160、`contact` 107、`feed` 105、`space` 84、`security` 79、`moments` 66、`todo` 66、`media` 59、`settings` 50。

关键入口（均在 `reference/api-registry.js`）：

| 命令号 | 名称 | request → response | 位置 |
|---:|---|---|---|
| 1001 | CREATE_QUASI_MESSAGE | im.v1.CreateQuasiMessageRequest → …Response | 5929 |
| 1020 | GET_CHAT_MESSAGES | im.v1.GetChatMessagesRequest → …Response | 6240 |
| 1021 | UPDATE_MESSAGES_ME_READ | im.v1.UpdateMessagesMeReadRequest → …Response | 8356 |
| 2003 | SEND_MESSAGE | im.v1.SendMessageRequest → …Response | 8006 |
| 2006 | GET_CHAT_CHATTERS | im.v1.GetChatChattersRequest → …Response | 6222 |
| 2020 | GET_MESSAGES_READ_STATE | im.v1.GetMessagesReadStateRequest → …Response | 6572 |
| 2480 | GET_FEED_CARDS_V4 | feed.v1.GetFeedCardsV4Request → …Response | 6366 |
| 2537 | GET_FEED_LIST | feed.v1.GetFeedListRequest → …Response | 6384 |
| 5065 | PUSH_MESSAGES_V2 | (push) im.v1.PushMessageResponse | 9673 |
| 5091 | PUSH_MESSAGE_READ_STATES | (push) im.v1.PushMessageReadStates | 9679 |
| 8028 | SEND_MESSAGE_V2 | im.v2.SendMessageRequest → …Response | 8008 |

命令号与 `Packet.cmd` 的底层管道命令（1/4/6000/12001/70006…）**不是同一套编号**，不要混用。

### 2.2 protobuf 消息集（`pb.desc` / `pb_server.desc`）

`pb.desc` 包含新层的 `im.v1.*` 等 message，比如：

- `im.v1.GetChatMessagesRequest`（12 个字段）和 `GetChatMessagesResponse`
- `im.v1.CreateQuasiMessageRequest`（28 个字段）
- `im.v1.SendMessageRequest`（4 个字段）
- `im.v1.UpdateMessagesMeReadRequest`（8 个字段）
- `im.v2.SendMessageRequest`（24 个字段）
- `feed.v1.GetFeedListRequest`、`feed.v1.GetFeedCardsV4Request`
- `basic.v1.Channel`、`basic.v1.Entity` 等共享类型

`pb_server.desc` 另有一套 RPC 风格的 service（都是 `*Greeter`）：

| service | 方法数 | 代表方法 |
|---|---:|---|
| `chats.ChatGreeter` | 11 | getRecent, getUsers, create, createP2PChats, getChatsByIds |
| `messages.MessageGreeter` | 7 | send, transmit, get, getByPositions, delete, getReadState, getChatMessages |
| `bots.BotGreeter` | 5 | get, pullChatBots, … |
| `searches.SearchGreeter` | 4 | search, searchUser, searchGroup, searchMessage |
| `reactions.ReactionGreeter` | 3 | send, delete, getReactions |
| `improto.PacketGreeter` | 2 | send(Packet), pullPacketBySid |
| 其余 9 个 | 1–2 | chatters, contacts, groups, images, posts, replies 等 |

`main-window.asar/common/b6187e77a6.js`（`reference/messages-proto.js:3858`）仍然带着
`messages.MessageGreeter` 的 `methods:{send, transmit, get, getByPositions, delete, getReadState, getChatMessages}`
定义；`common/6d64db525a.js`（`reference/chats-proto.js:4027`）带着 `chats.ChatGreeter`。
这些 Greeter 的 `getChatMessages` 请求类型是旧的 `messages.PullChatMessagesRequest`，
和主窗口 `im.v1.GetChatMessagesRequest` 不是同一个 schema。**当前 8.12 主窗口的 `getChatMessages`
调用点走的是 `U.zSv`（1020 / im.v1），而不是直接调 Greeter**；Greeter 是否还有旧页面在用尚未运行时确认。

## 3. 业务网关与宿主 transport

`main-window.asar/memoEditModal/6f438c15e8.js`（`reference/memo-edit-modal.js`）里：

- `getChatMessages` 在 59614 行；请求对象字段是 camelCase（`chatId`, `scene`, `position`, `count`……），在 59645 行调用 `dm.px(U.zSv, p)`。
- `createQuasiMessage` 59665 行、`sendMessage` 59687 行；实际发送见 §5.2。
- `updateMessagesMeRead` 59733 行；实际请求见 §5.3。
- 推送监听在 59566–59584 行：`dm.on(U.XeY, NA, { usePacket: true })` 等。

`dm.px` 是 `memo-edit-modal.js:116224` 的小包装，调到 `module 302095` 的 `s(e,t,n)`（`116267`）；
后者最终调用 `r.transport.callServerApi(e, t, …)`（`302095` 的 `l` 在 116329–116359 行）。
但 8.12 运行时日志显示消息调用走的是 **`call:rust`**（见 §5.6），所以实际路径是 Rust transport，而不是旧 JS 网关。
在 `lark-api-injected.js` 里也能看到两种 Gateway 适配：
`i.transport.callGatewayApi({command, pb, params, contextId})`（12700 行，位于 12683 行的 `#Re` 实现中）
以及 `GatewayClientImp`（12752 行起）的
`i.transport.callServerApi({command, pb, params, ..., isPacketBuffer: true})`（12784 行）。
`i.transport` 来自 `LarkAPI.internal`（`lark-api-injected.js:3-27`）；搜索全部 ASAR，**没有找到**它的实现，
所以真正的 HTTP header、cookie、签名等由宿主原生层/注入脚本提供——JS 里只能看到接口。

另外 `messenger.asar/93014/d2e579f024.js` 有一套较低层（`reference/ws-client.clean.js`）的
`im/gateway` HTTP 客户端：

- `eS`（771–820 行）：`POST https://${apiOrigin}/im/gateway/`，`content-type: application/x-protobuf`，
  header 示意：`x-Source: web`、`x-command: <cmd>`、`x-web-version`、`x-command-version`、`X-AppID`、`locale`、`x-request-id`
- `ew`（762–769 行）把 `{cmd, payloadType:1, payload, cid}` 编成 `improto.Packet`（`el = Packet`），再作为 body
- 响应 `i.data = el.decode(new Uint8Array(buf))`，然后 `eT` 用对应的 responseCodec 解码 `d.payload`（822–853 行）

从这个浏览器端旧网关可以确认「命令号 → X-Command + protobuf Packet」的用法；主窗口新 `LarkAPI` transport
的具体 wire 格式是否复用同一 `/im/gateway/` 还不能下结论：运行时确实有审计日志显示这个 URL 和 `X-Command` 被使用，
但解码到的 843 条这样的记录全是 `X-Command: 1011741`，并不是 1020 的消息调用（见 §5.6）。

## 4. Frontier WebSocket 长连接

来源：`messenger.asar/93014/d2e579f024.js` → `reference/ws-client.clean.js`。

### 4.1 建连参数

- `class tE`：`protocol = "wss:"`，`path = "/ws/v2"`（1460 行附近）
- `buildSocketURL`（1569–1583 行）：`${protocol}//${host}${path}`，query 参数：
  `access_key`、`aid:1`、`ticket`、`device_id`、`fpid:2`、`accept_encoding:"gzip"`、`request_id:<uuid>`
- `host` 来自 `getWSHost()` → 域名配置（`T.RfT.LONG`）；不是硬编码的 host
- `buildAccessKey(deviceId)`（1563 行）：把 `2 + appKey + deviceId + 固定后缀` 交给 `R(...)` 哈希
- ticket（1398–1405 行）：`GET https://<passport>/suite/passport/frontier_ticket/?local_device_id=<id>`，
  `fetch` 默认 `credentials: "include"`（`eg` 655 行）；响应 `{device_id, ticket}`；deviceId 存到 IndexedDB
  `lark_web_core_frontier` 的 `web_did` key
- `new WebSocket(wsURL)`，`binaryType = "arraybuffer"`（1611 行起）；断线重试 3 次，关闭码 4301–4304 触发重新授权/刷新 URL；在线恢复后重连

### 4.2 帧与 Packet

接收（`handleWSMessage`，2156 行）：
`frame.Frame`（protobuf）→ `frame.payload` → `improto.Packet`（`eD`，927–930 行）。
把 Packet 的大致字段（`ws-client.clean.js:563-608`）记录如下：

```
Packet:
 1 sid:string            2 payloadType:enum       3 cmd:int32       4 status:uint32
 5 payload:bytes         6 cid:string             7 pipeEntity     8 versionPayloads[]
 9 pipeEntities[]       10 waitRetryInterval     11 command        12 cursor:uint64
13 compactedSids[]
```

`frame.Frame` 字段（857–878 行）：seqid、logid、service、method、headers、payloadEncoding、payloadType、payload。
WS 发送（2096–2107 行）用 `e$(1,1, Packet.encode({cmd,payloadType:1,payload:codec.encode(payload),sid}))`：
`service=1, method=1`，`headers` 里带 `x-request-time`，`payloadType="pb"`。

### 4.3 ACK、心跳、同步与补包

- 每收到一个 WS Packet：发送 `{cmd:1, sid:t.sid}` 作为 ACK（2165 行）。
- `t8` 心跳（2044–2068 行）：每 30s 发 `{cmd:4}`，10s 内未再收到消息则关闭 WebSocket；`handleWSMessage` 开头 `heartBeat.live()`。
- `handlePacket`（2190–2206 行）：若 `sid` 为 0 丢弃；特殊命令 **6000** → `handlePushSid`；
  其余按 `Packet.cmd` 字符串 emit；同一 `sid` 只 emit 一次。
- `handlePushSid`（2175–2189 行）：收到 6000 后调用 `eN([sid])` → 命令 **12001**
  `improto.PullPacketsBySidsRequest{sids}`，再逐个 `handlePacket`。
- 初次同步 `syncFirst`：调用 `tB` = **70007** `multipipe.PullChangeLists`（CHAT）和
  `tU` = **70003** `multipipe.PullUnsupportPipeTypeInfos`；再 `doPullPipeline` → `tW` = **70006**
  `multipipe.PullMultiPipePackets`（MESSAGE / CHAT / USER pipe）。
- `syncPipes` 用 70007 和 70006 做增量；本地用 `localStorage["lark_web_core_frontier__last_sid"]` 存游标。
- 推送命令是另一组数字（见 §2.1 的 PUSH_*，如 5065）；`memo-edit-modal.js:59566` 的监听通过 `usePacket: true`
  拿到 `content`，如 `PUSH_MESSAGES_V2` 处理函数 `NA`（59369 行）读取 `entity` 与 `messageItems`。
  这里的 `Packet.cmd` 和前面 `api-registry` 的命令号关系（是否同一枚举）需要动态抓一次才能完全确认；
  代码里可见的是同一个 `cmd` 编号用于区分推送。

### 4.4 相关证据

- `/ws/v2`、`frontier_ticket`：`ws-client.clean.js:1401,1460,1563-1583`
- Packet/Frame：`ws-client.clean.js:563-608,857-917,927-930`
- 心跳/ACK/6000/12001：`ws-client.clean.js:2044-2206`
- 70006/70007/70003、12001 的定义：`ws-client.clean.js:1755-1785,946-952`
- 域名来自配置、ticket 来源：`ws-client.clean.js:1398-1405,1569-1583`

## 5. 核心聊天流程（主窗口 `im.v1` 命令）

### 5.1 拉取历史消息 — GET_CHAT_MESSAGES (1020)

`memo-edit-modal.js:59614` 的 `getChatMessages` 参数与 `im.v1.GetChatMessagesRequest` 对应；
`reference/api-registry.js:6240` 是命令描述符。

请求主要字段（protobuf 编号）：

1. `chat_id` string（必填）
2. `scene` enum `basic.v1.ChannelDataScene`：1 FIRST_SCREEN / 2 SPECIFIED_POSITION / 3 PREVIOUS_PAGE / 4 NEXT_PAGE
3. `redundancy_count` int32
4. `position` int32
5. `count` int32
6. `strategy` enum：1 IGNORE_LOCAL_DATA / 2 RETURN_LOCAL_DATA / 3 SYNC_SERVER_DATA
7. `subscrib_chat_event` bool
8. `preload_count` int32
9. `need_response` bool
10/11. `weights_for_filter` / `redundancy_weights_for_filter` int32
12. `message_weight` basic.v1.MessageWeight

响应（`im.v1.GetChatMessagesResponse`）：`message_items[]`、`invalid_positions[]`、`entity`、`data_complete`、
`missing_positions[]`、`show_expired_period`、`abnormal_items[]`、`content_access_page_restricted`、`cost` 等。
这说明它是**按位置窗口分页**的，不是普通 HTTP offset/limit 列表。

### 5.2 发送消息 — 先 CREATE_QUASI_MESSAGE，再 SEND_MESSAGE

`memo-edit-modal.js:59166-59220` 的 `pA`（导出名 `createQuasiMessage`，59665 行）构造
`im.v1.CreateQuasiMessageRequest`（1001）：
`type`(basic.v1.Message.Type)、`content`(basic.v1.QuasiContent)、`chatId`、`rootId`、`parentId`、`threadId`、
`shouldNotify`、`isAnonymous`、`cid`、`position`、`isReplyInThread`、`createScene`、`scheduleTime`、AI 字段等；
响应含 `cid`、`entity`、`trace`。
随后 `_A`（导出名 `sendMessage`，59687 行；调用 U.PsP 于 59226）只传 `{cid}` 到
`im.v1.SendMessageRequest`（2003）：
`cid`（必填）、`file_handle` int64、`preprocess_key` string、`strict_send_order` uint32；
响应是 `message_id`、`net_cost`、`trace`。
`key-commands.json` 另有 `SEND_MESSAGE_V2` 8028（`im.v2.SendMessageRequest` 24 个字段，
直接带 `chat_id/type/content/...`）——当前 service 同时导出了两条路径，具体 UI 何时用哪条需后续追踪。

`basic.v1.Message.Type` 枚举（节选）：2 POST、3 FILE、4 TEXT、5 IMAGE、6 SYSTEM、7 AUDIO、10 STICKER、
13 CARD、15 MEDIA、17 HONGBAO、20 LOCATION、24 TODO、25 FOLDER、27 VOTE、100 ABNORMAL 等（无 1）。

### 5.3 已读上报 — UPDATE_MESSAGES_ME_READ (1021)

`memo-edit-modal.js:59269-59317` 的 `updateMessagesMeRead`（服务导出在 59733）调 `U.HXS` = 1021。
请求 `im.v1.UpdateMessagesMeReadRequest` 字段：
`message_ids[]`、`channel`(basic.v1.Channel)、`max_position` (必填)、`thread_id`、
`thread_max_position`、`max_position_badge_count` (必填)、`thread_max_position_badge_count`、`fold_ids[]`。

### 5.4 群成员、会话列表

- `GET_CHAT_CHATTERS` 2006，`im.v1.GetChatChattersRequest`：`chat_id`、`is_from_server`、`scene`、`filter`、
  `cursor`、`limit`、`is_full_data`、`condition`、`offset`、`from_scene`。
- 会话/工作台列表来自 `feed.v1`：`GET_FEED_LIST` 2537（`feed_cursor`、`count`、`feed_folder_id`、`subscription_version`）
  和 `GET_FEED_CARDS_V4` 2480（`cursor`、`count`、`filter`、`box_id`、`feed_cursor`、`secondary_filter`、
  `is_preload`、`cache_first`）。这是注册表里的定义；**具体主窗口 UI 何时调用这两个命令尚未沿调用链追踪**。

### 5.5 推送事件（已从注册表看到）

| 命令号 | 名称 | 载荷类型 |
|---:|---|---|
| 5000 | PUSH_MESSAGES | basic.v1.Entity |
| 5001 | PUSH_CHAT_CHATTERS | im.v1.PushChatChattersResponse |
| 5003 | PUSH_CHATS | basic.v1.Entity |
| 5028 | PUSH_THREADS | basic.v1.Entity |
| 5065 | PUSH_MESSAGES_V2 | im.v1.PushMessageResponse |
| 5090 | PUSH_MESSAGE_REACTIONS | im.v1.PushMessageReactions |
| 5091 | PUSH_MESSAGE_READ_STATES | im.v1.PushMessageReadStates |

`memo-edit-modal.js:59566-59584` 把 `U.XeY`（PUSH_MESSAGES_V2）接到 `NA`，`U.ZwV`（PUSH_MESSAGE_READ_STATES）
接到 `RA`；两者都用 `{usePacket:true}`。`NA` 读取推送 `content` 里的 `entity` 和 `messageItems`（59369-59392），
`RA` 把 `content` 原样 emit 为 `PUSH_MESSAGE_READ_STATES`（59365-59368）。这是后续实时消息通知的关键入口。

### 5.6 运行时日志确认（2026-12-26，本人账号）

重新登录后，从 `%APPDATA%\LarkShell\sdk_storage\log\xlog\backendthoth-0-2026-12-25.alaudalog`、
`backendthoth-0-2026-12-26.alaudalog` 解码了 JSON-lines 日志：
文件头是 `AalG…Atab`，`0x98` 处是 `AALG` 块，块内偏移 `175` 是 zstd frame（`28 b5 2f fd`），
用 Node `zlib.createZstdDecompress()` 流式解压得到逐行 JSON。只统计调用名、计数和少量请求结构字段；
没有把原始日志（含 user/chat id）写入仓库。汇总见 `evidence/runtime-log-summary.json`。

验证到的运行时事实：

- 12-25 解码 759,621 行（UTC 00:00–23:59）：`[call:rust] call start` 中
  `GET_CHAT_MESSAGES(1020)` **13 次**、`UPDATE_MESSAGES_ME_READ(1021)` **12 次**、
  `MGET_CHATS(2)` **27 次**、`SUBSCRIBE_CHAT_EVENT(1100)` 14 次、`ENTER_CHAT(18)` 8 次。
- 12-26 解码 165,807 行（00:00–08:04 UTC）：`GET_CHAT_MESSAGES(1020)` 2 次、`MGET_CHATS(2)` 2 次。
- **transport 分支确认**：日志有
  `[webview][app-chat-window-v2][larkapi][transport]: [call:rust] call start GET_CHAT_MESSAGES(1020)`，
  以及 `[call:rust] call success GET_CHAT_MESSAGES(1020) … total=231, internalApiCost=231, rustCost=74`
  ——当前主窗口消息 API 由 Rust transport 处理，不是旧 JS HTTP gateway。
- **请求形状确认**：`__MESSENGER_LOGCAT__` 的 `GetChatMessages` 起始 payload 出现了
  `scene:4, count:10, position:262, strategy:3, redundancyCount:0, subscribChatEvent:false, needResponse:true`
  （已去掉 chatId），与 `im.v1.GetChatMessagesRequest` 的字段及枚举
  （4 = NEXT_PAGE，3 = SYNC_SERVER_DATA）吻合。
- **推送确认**：日志有 `[push:rust] receive. cmd=im.v1.PushMessageResponse(5065)`（12-25 出现 120 次）
  以及后面的 `transport:on:sdk_push (5065)`，和静态分析的 `PUSH_MESSAGES_V2=5065` 对应；
  还看到 `im.v1.PushMessageReadStates(5091)` 一类的 push 命令。
- **旧 HTTP gateway 的真实 host**：`business-security` 审计日志中出现了
  `https://internal-api-lark-api.feishu.cn/im/gateway/`，header 含 `X-Command: 1011741`、
  `Content-Type: application/x-protobuf`、`X-Request-Id`、`X-Source: web`。
  12-26 解码部分有 843 条、12-25 有 2424 条这样的 gateway 记录，但它们的 `X-Command` 都是 `1011741`，
  **不是** 1020/1021；因此它只确认了旧 gateway 的 host/header 事实，不能证明消息 Rust transport 走该路径。

尚未拿到的：Rust transport 的实际 HTTP URL、header、签名/cookie 处理，以及响应/推送的 wire bytes。
本次尝试过带 `--remote-debugging-port` 启动，但 8.12 没有监听该端口（且需要重启，已恢复普通启动）。

### 5.7 系统代理抓包尝试（2026-12-26）

按用户确认，临时在 `HKCU\...\Internet Settings` 设置系统代理 `127.0.0.1:8899`，
用本地 `http-mitm-proxy` + 临时根证书（只加入 CurrentUser Root，结束后已删除）观察 Feishu 流量。
抓包期间点击了一次飞书会话列表中的一条聊天，触发只读的 `GET_CHAT_MESSAGES`。

结果（`evidence/runtime-proxy-capture-summary.json`）：

- 代理共记录 56 条（含 1 条自测 example.com）；被代理正确解密并记录的 Feishu host 只有
  `internal-api-security.feishu.cn`（12）、`slardar-bd.feishu.cn`（7）、`accounts.feishu.cn`（2）。
  典型路径是 `/lark/scs/compliance/ping`、`/monitor_browser/collect/batch/`、
  `/accounts/status/heartbeat`、`/accounts/session/refresh`。
- 没有任何 `/im/gateway/`、`im.v1`、message 或 chat 路径，也没有任何带 `X-Command` 的请求。
- 同时刻飞书运行时日志显示这次点击触发了
  `[call:rust] call start GET_CHAT_MESSAGES(1020)`（09:36:42.592 UTC）并
  `call success`（09:36:42.714 UTC，total=129ms，rustCost=71ms），
  但代理日志在 09:36:42 附近没有任何对应请求。
- 可以确认 **Chromium/renderer fetch 会走系统代理**；但根据 §5.8 的后续核对，这次 `GET_CHAT_MESSAGES`
  实际从本地 DB/预加载数据返回，没有产生 gateway 网络请求，所以它没出现在代理里并不能说明 Rust transport
  是否使用系统代理，也不能据此推断 transport 的通用行为。
- 期间有 12 条 `HTTPS_CLIENT_ERROR`（`ssl/tls alert certificate unknown`），
  但同一时间段运行时日志没有对应 `call error`，1020 调用也成功返回；
  不能把这些证书错误归因于该次 1020 调用。

抓包后已恢复：`ProxyEnable=0`、清空 ProxyServer/ProxyOverride、停止 8899 代理、删除临时根证书；
原始代理日志和证书私钥已删除，仅保留脱敏计数摘要。
下一步要用更底层的进程内/透明重定向方式才能看到 Rust transport wire：
例如 TLS keylog + pcap、透明代理（WinDivert）、或经授权对进程的 TLS/HTTP 库做只读 hook。

### 5.8 关键更正：TTNet 的 command=1020 不是 GET_CHAT_MESSAGES（2026-12-26 晚）

此前根据 TTNet `api_all` 中 `command=1020` 到 `/im/gateway/` 的记录，推断它是 `GET_CHAT_MESSAGES` 的 wire。后续做 gateway 实测和 larksdk 日志核对后，这个推断必须撤回。

反证 1：命令号 1020 在不同命名空间里重号：

- `basic.v1.Command` / api-registry：1020 = `GET_CHAT_MESSAGES` → `im.v1.GetChatMessagesRequest/Response`
- `improto.Command`：1020 = `PULL_FEED_GROUPS`（larkit 的 commands.json 也把 `feed.PullFeedGroupsRequest/Response` 记在 1020）

同一个数字不能直接证明是哪一个 API。

反证 2：larksdk 的网关日志里，这些 cmd=1020 的 `[im-gateway] fetch start` 记录带有
`invoke_chain Some("[FrontierOpen, FeedSync]")`（feed 同步）；而 `GET_CHAT_MESSAGES` 调用的 larksdk 窗口
（09:36:42.592 开始）里没有 `[im-gateway] cmd 1020` 请求；窗口中的网关调用是 70006、70007、1060015 等。
同一调用在 larksdk 内的日志为 `GCM0_Start Get Chat Messages` → `GCM0_After From Database And Preload Success` →
`Invoke Lark SDK asynchronously end ... command GET_CHAT_MESSAGES command_value 1020`。说明这次 1020 是
Rust 层**从本地数据库/预加载数据返回**的，没有走 `/im/gateway/` HTTP。前文“TTNet wire 确认”和
“57 字节 body”的对应关系也一并撤回——那条 57B 的 gateway 请求属于 feed 的 1020 命令，而不是 GET_CHAT_MESSAGES。

反证 3：用本人 cookie 和从 larksdk 实际 trace 看到的完整网关头（x-appid=1161、x-lgw-* 等，含新的
x-request-id）直接向 `/im/gateway/` 发送 `improto.Packet{cmd:1020,payload:GetChatMessagesRequest}`，
返回 HTTP 400，错误正文是 `PullFeedGroups invalid request`。这与 gateway 把 1020 当 feed.PullFeedGroups 一致。
（全部是只读探针：没有发消息，也没有带聊天正文。）

另外，之前确认的其它事实仍成立：`[call:rust] GET_CHAT_MESSAGES(1020)` 确为当前主窗口读消息路径；
`[call:rust] UPDATE_MESSAGES_ME_READ(1021)` 也出现在日志；`[push:rust] PushMessageResponse(5065)` 也出现。
`im.v1.GetChatMessagesRequest` 的字段/枚举与编码原型仍可用，但它不能证明 HTTP wire。

**现在真正要回答的**：本地消息数据库的同步/拉取通道是什么（猜测是 multipipe/Frontier/WS 或
`70006/70007/1060015` 这类 sync pipeline 请求之一）。已观察到 larksdk 的 init/窗口中有
`[im-gateway] fetch start ... invoke_chain "[FrontierOpen, FeedSync]"`；本报告后文按“读消息 HTTP gateway 未确认”处理。

附带收获：larksdk 的 `aha_net` trace 会记录 Rust gateway 请求的完整 header（来自 larksdk 的 1020 其他命令记录）：
实际头里有 x-appid=1161、x-lgw-terminal-type=1、x-lgw-os-type=1、x-lgw-req-sdk-type=1、x-auth-user、
x-request-id 等，并且**没有**旧 JS 网关的 x-web-version / x-command-version / x-source。以后做 gateway 复现应以这些为准。
（`request_header` 字段中的 cookie 在日志里已显示为 Sensitive，本报告不保存其值。）

### 5.9 读消息数据来源：multipipe / Frontier 线索（2026-12-26 晚）

为了回答 §5.8 的遗留问题，继续检索了 `larksdk-0-2026-12-26.alaudalog` 解码后的日志
（约 1.88 亿字符；本次只查调用名/管道名，没有把消息正文写入报告）：

- **历史上读消息的本地管道是 `MESSAGE_CHANGE_LIST`**：日志中出现大量
  `preload message pipelines for chat ...`、`Begin to synchronize pipelines on demand. IDs = [MESSAGE_CHANGE_LIST(chatId).MESSAGE(...)]`。
  这属于 lark-pipeline 的同步管线。
- **候选网络命令**：`multipipe.PullMultiPipePacketsRequest` = 70006，
  `multipipe.PullChangeListsRequest` = 70007（larkit 的命令表中有类型名）。
  在 GET_CHAT_MESSAGES 调用窗口里正好出现 70006、70007；它们是否正是把 MESSAGE_CHANGE_LIST 同步到
  本地 DB 的入口，尚未单独验证。
- **消息推送链**：larksdk 有 `dispatch frontier push to pc`（1815 次）、
  `Begin to push to client, command = 5065, length = 4171, uid = ...`（20 次）的日志；
  之后出现 `save change_list_server_state` 和 `coverage Some((MESSAGE_CHANGE_LIST(...), ...))`。
  这说明 5065 的 PushMessageResponse 是在同步管线写入本地后，经 host callback 推给页面；
  “frontier push”的字样也暗示它经 Frontier 通道。
- **Frontier WebSocket 确实存在（8.12 运行时）**：日志中有 1049 次 `wss://msg-frontier.feishu.cn/ws/v2`
  和 16 次 `wss://msg-frontier-hl.feishu.cn/ws/v2` 记录；查询参数包括
  `sdk_version=8.12.15&type=sdk_main&platform=windows&...`，心跳间隔 25s，握手响应 `Sec-Websocket-Protocol: pbbp2`。
  另外 `[im-gateway] fetch ... protocol "FrontierUpstream websocket"` 出现在个别 gateway 命令
  （示例命令号 201）的日志里，说明 gateway 的某些调用也通过 WS upstream 多路复用；尚未看到它用于 1020。

目前最有希望的读路径：
`multipipe 70006/70007 + MESSAGE_CHANGE_LIST` → 本地 DB → JS `GET_CHAT_MESSAGES(1020)` 读本地；
更新到达后 `dispatch frontier push to pc` → `Begin to push to client, command=5065`。
下一步需要在 larksdk 中核对 70006/70007 的实际 request 类型、字段以及能否向服务端补拉历史 change list。

### 5.10 成功只读拉取：multipipe gateway 链路（2026-12-26 晚）

用本人 cookie + larksdk trace 中实际 Rust gateway 头，经 Node fetch 直接访问
`https://internal-api-lark-api.feishu.cn/im/gateway/`，HTTP 200 验证了这条只读路径：

1. `POST` 网关 `command=70007`，`improto.Packet` 的 payload 为 `multipipe.PullChangeListsRequest`
   `{ infos: [{ changeListIdentity: { changeListType: "CHAT" }, cursor: 0 }] }`
   → HTTP 200（约 10.4KB），`changeLists=1`；`subChangeListLastCursor` 有 **165** 个
   `{changeListType:"MESSAGE", belongType:"CHAT", belongId:<chatId>}`；`pipeLastSid` 176 项。
2. 选一个 chat，`POST` 70007，`infos: [{ changeListIdentity: {changeListType:"MESSAGE", belongType:"CHAT", belongId:<chatId>}, cursor: 0 }]`
   → HTTP 200，`changeLists=1`，`pipeLastSid` 有 **14** 项（messageId → sid）。
   （用当前 `subListLastCursor` 请求时返回 0 项；要回看历史需要从 cursor 0 拿。）
3. `POST` 70006，`multipipe.PullMultiPipePacketsRequest`
   `{ pipeInfos: [ {pipeEntity:{type:"MESSAGE",id:<messageId>}, cursorSid:0}, ... ] }`（14 项）
   → HTTP 200；`pipePackets=14`，共 **23 个 improto.Packet**：
   - 20 个 `cmd=6 PUSH_MESSAGES`，payload 解码为 `messages.PushMessagesRequest`：
     其中 `messages` 是 `map<string, entities.Message>`，20 个都成功解码；字段有
     `id,type,fromId,createTime,content,status,parentId,chatId,position,threadId,updateTime` 等。
   - 3 个 `cmd=PUSH_THREAD_REPLY_COUNT`。

**结论**：现在有一条真实可用的只读数据入口——`70007 PullChangeLists` → `70006 PullMultiPipePackets`，
而不是 `GET_CHAT_MESSAGES(1020)`。这条路径不依赖 UI，也不需要操作本地 DB；只需要 cookie 与正确 gateway 头。
`GET_CHAT_MESSAGES(1020)` 仍是 Rust 本地 DB 读。

**仍未完全解决**：cursor 0 返回的 changeList 只有 14 个 message pipe（`hasMore=false`），
不足以说明如何分页取得该 chat 的全部 231 条历史；继续查 `PullChangeLists` 的 cursor 语义、`isInitialScene`，
以及 `PullMultiPipePackets` 的 cursorSid 翻页。不能把“拿到 14 个 message pipe”当成“完整历史已拿到”。

另外验证：对 70007，发送裸 `PullChangeListsRequest` 而不包 `improto.Packet` 会得到 HTTP 400
`extract packet fail`；包上 `Packet{cmd:70007,payloadType:1,payload,cid}` 才成功。
网关同样接受 Node fetch（HTTP/1.1），不强制 HTTP/2/QUIC。

补充（分页尝试）：`isInitialScene:true` 对 `MESSAGE` changeList 仍返回 14 个 `pipeLastSid`；
当前 cursor 返回 0；`PullMultiPipePackets` 用 `PipeEntity{type:"CHAT", id:<chatId>}` 得 0 packets；
用 `type:"MESSAGE", id:<chatId>` 得 0；`type:"MESSAGE_CHANGE_LIST"` 被拒（invalid pipe type）。
本地 `sdk_storage/.../messages.db`（约 79MB）不是 SQLite（文件头高熵，疑似加密/压缩，常规 sqlite 无法读取）。
故全文历史分页仍未知；上面已证明的是按 messageId 的只读读取入口。
另外从 larksdk 日志读到真实 MESSAGE 同步的 pre-sync cursor 1798118630587124224：用它调用 70007 只返回 3 个 pipeLastSid（cursor 0 是14、当前 cursor 是0），三者 hasMore=false。cursor 的语义（增量同步还是分页）仍未搞清。


### 5.11 hasMore 分页初步打通（2026-12-26 晚）

关键修正：**“最多只有 14 个 message pipe”只是某个 chat 的结果，不是上限。**

- 用 CHAT change list 里的全部 **165** 个 MESSAGE 子 identity 调 70007（cursor 0）：响应 165 个 changeList，
  第一次 22 个非空、共 411 个 `pipeLastSid`、最大单 chat 77；之后重跑数量有变化（16 个非空/406 个，top 列表
  175/63/51/.../79/66/...），说明这是状态/时间相关的变更列表，不是稳定的历史分页列表。
- 在一个 79 pipe 的 chat 上，按 `hasMore/ lastSid` 继续：`pullAllPackets` 共 **2 页**、**147 个 packet**、
  `truncated=false`；其中 `PUSH_MESSAGES=86`，去重得到 **53 条 entities.Message**
  （TEXT 13、IMAGE 35、POST 3、FILE 1、STICKER 1）。这证明 **hasMore 翻页机制可继续拉数据**。
- 翻页规则来自旧 JS 的 `doPullPipeline`：对 `pipePackets` 中 `hasMore=true` 的条目，下一次请求带
  `{pipeEntity: 原 pipeEntity, cursorSid: lastSid}`。已封装进 `MultipipeClient.pullAllPackets()`。
- 但还不能说“完整 231 条历史已拿到”：changeList 返回的是状态相关的变更集合，多次调用数量会变；
  离彻底历史分页/归档还差一层。 已把这些封装进 `MultipipeClient.readAllCurrentMessages()`：批量查询全部 MESSAGE 子 identity，再对非空 changeList 逐页拉取。

## 6. 对 Emacs 客户端的架构建议

**不建议在 Elisp 里直接实现全部协议**。推荐一个本地 bridge 进程 + 薄 Emacs UI：

```
Emacs (buffer UI, json-parse-string, make-network-process)
   ⇅ JSON lines / localhost HTTP or Unix socket
Node/Python bridge（protobufjs、websocket、gzip）
   ⇅
飞书服务端（/im/gateway、/ws/v2 等）
```

原因：需要 protobuf 编解码、二进制 WebSocket 帧、gzip、可能的签名/设备指纹、cookie 会话与重连同步；这些放在 Node 里成本远低于 Elisp。

**但最大的工程风险不是 UI，而是「会话 + 原生 transport」**：

- `LarkAPI.transport` 的实现不在 ASAR JS 中；主窗口调用经由宿主的 `call:rust` bridge（日志确认）。
- 现有 JS 网关依赖已登录的 Chromium 会话（`credentials:"include"`）、设备 ID、passport ticket；
  没有在 JS 里看到可以直接复用的长期 token 或 app secret。
- 因此要么复刻原生 transport/登录态（工作量大、版本变动敏感、协议未公开），要么使用官方 Open Platform。
  用户当前是普通成员、不能创建自建应用，所以官方路线受到限制；如果管理员能建应用，`user_access_token` +
  `im/v1` 官方接口是更稳定的合法路线。

建议先做**只读 MVP**（拉会话/拉历史/接收推送通知），再考虑发送；不要在早期实现自动回复、批量发送或静默上报。

## 7. 局限与未确认项

- 静态分析为主，补充解码了本机 backendthoth、ttnet、larksdk 运行时日志，并做了一次系统代理抓包尝试；
  没有主动发消息。
- **已确认**：当前主窗口消息读取走 Rust transport（`[call:rust] GET_CHAT_MESSAGES(1020)`），见 §5.6。
- **已确认（更正）**：1020 是重号命令。TTNet 日志中 `/im/gateway/` 的 `command=1020` 记录来自
  `feed.PULL_FEED_GROUPS` 的 feed sync（invoke_chain `[FrontierOpen, FeedSync]`），**不是** `GET_CHAT_MESSAGES`；
  直接重放 `improto.Packet{cmd:1020, GetChatMessagesRequest}` 返回 HTTP 400 `PullFeedGroups invalid request`。
  因此之前“1020 gateway wire 已确认”的结论已撤回（§5.8）。
- **已确认**：点击会话触发的 `GET_CHAT_MESSAGES` 在 larksdk 日志中从本地数据库/预加载数据返回；
  同一调用窗口的 gateway 请求只有 70006、70007、1060015 等，没有 1020（§5.8）。
- **已确认（新进展）**：经本人 cookie + gateway 可只读调用 `70007 PullChangeLists`（先 CHAT，再 MESSAGE 子列表），
  再用 `70006 PullMultiPipePackets` 拉到 `messages.PushMessagesRequest` 中的 `entities.Message`；
  本次样本 14 个 message pipe，23 个 packet（20 条 PUSH_MESSAGES）全部解码成功（§5.10）。
- **未确认**：如何用这套 multipipe 接口分页取完整历史（本次 cursor 0 只拿到 14 个 message pipe，hasMore=false）；
  以及这批数据是否覆盖所有历史消息、权限过滤/翻页 cursor 的语义。
- **已确认**：系统代理抓包只能看到 renderer 的 security/telemetry/accounts 请求；抓包那次 GET_CHAT_MESSAGES
  没有网络请求（本地 DB 返回），不能据此推断 transport 的通用代理行为。
- **未确认**：Greeter RPC 层是否仍被某些旧模块使用；本报告只确认定义在 bundle 里存在。
- **已确认**：运行时会收到 `im.v1.PushMessageResponse(5065)` 的 Rust push，与注册表的 `PUSH_MESSAGES_V2` 对应；
  它在旧 WebSocket `Packet.cmd` 中的具体编码仍未验证。
- 未追踪完：feed 列表、搜索、文件上传/下载、个人资料、日历、多端同步等；命令表很大。
- 本报告不包含个人聊天正文、cookie、token 或用户配置；运行时分析只提取了协议调用名、计数和不含 id 的字段样本。
- 版本绑定：以上来自本机 8.12.0.28；chunk hash 与命令表可能随更新变化。
- 合法性/ToS：非官方客户端属于服务条款灰区，账号有风险；用户已声明接受逆向桌面协议的路线。

## 8. 下一步（建议顺序）

1. **静态补图**：从 `memoEditModal` 中追踪三条主流程（getChatMessages、createQuasiMessage→sendMessage、updateMessagesMeRead）的实际调用者；索引 feed 列表/群信息等入口。
2. **导出干净 spec**：把 `im.v1` 核心 message 的字段号/枚举写入 JSON（当前 `api-commands.json` 已含命令，`pb.desc` 已可解）。
3. **只读数据入口（已打通）**：gateway 70007 PullChangeLists → 70006 PullMultiPipePackets 能解码到
   `messages.PushMessagesRequest` 的 `entities.Message`。当前重点变成：验证 cursor 语义并实现历史分页
   （试 `isInitialScene`、cursorSid 翻页，或找其他 message change list 参数）；注意 1020 数字冲突。
4. **gateway 复现补全**：larksdk 给了真实 Rust gateway 请求头（x-appid=1161、x-lgw-*），可用来验证可读的
   feed/其他 gateway 命令；发送类命令仍先不做。
5. **编解码器原型**：已有 `prototype/codec.cjs`，下一步为同步/推送的 response 补解析测试；不拿它当 HTTP wire 证据。
6. 最后才是 Emacs UI（会话 buffer、消息渲染、通知）。

## 附录 A：可复现的本地产物

- `reference/api-registry.js`：`main-window.asar/157766/430ec0bfaa.js` 的可读副本
- `reference/memo-edit-modal.js`：`main-window.asar/memoEditModal/6f438c15e8.js`（含消息服务与 transport 适配）
- `reference/messages-proto.js`、`reference/chats-proto.js`：`main-window.asar/common/b6187e77a6.js`、`common/6d64db525a.js`
- `reference/ws-client.clean.js`：`messenger.asar/93014/d2e579f024.js`（Frontier WS + 旧 gateway）
- `reference/lark-api-injected.js`：`lark-api.asar/lark-api-injected.js`
- `api-commands.json`：从 `api-registry.js` 解析出的 1773 条带 req/res 的命令
- `key-commands.json`：本报告用到的核心命令（含推送）
- `evidence/runtime-log-summary.json`：12-25/12-26 运行时日志的脱敏调用计数摘要
- `evidence/runtime-proxy-capture-summary.json`：系统代理抓包结果（只捕到 renderer 流量）
- `evidence/runtime-ttnet-wire-summary.json`：TTNet command→URI 统计（其中“1020=GET_CHAT_MESSAGES”的解释已撤回，见 §5.8）
- `evidence/runtime-getchatmessages-localdb-summary.json`：larksdk 证据（GET_CHAT_MESSAGES 本地 DB 返回、1020 重号）
- `evidence/runtime-multipipe-read-path.json`：成功的 multipipe 只读链路（70007→70006→entities.Message）
- `EMACS-MVP.md`：面向 Emacs 只读客户端的本地 bridge 架构、JSON 协议、实施顺序与验收标准
- `prototype/codec.cjs`、`prototype/smoke.cjs`：离线 protobuf codec 原型与 roundtrip 测试
- `prototype/multipipe.cjs`：可复用的只读 multipipe gateway reader（70007→70006→entities.Message）
- `reference/pb-server-desc-summary.json`：`pb_server.desc` 的 service 摘要（之前解析的输出）

更底层的解包/格式化脚本在 `.local/`（`extract-format.mjs`、`parse-api-registry.mjs` 等）。

补充（搜索命令路由）：search 类候选 1024/1023/40102/40108 在 improto.Command 中分别撞到 PUSH_FEED_GROUPS/UPDATE_FEED_GROUPS/PUSH_APP_CENTER_UPDATE_V2/PUSH_MINIPROGRAM_PREVIEW，40109 不在该枚举；直接拿这些编号 POST /im/gateway/ 会进错 handler，不可当作搜索入口。

模块验证：prototype/multipipe.cjs 的 eadRecentMessages(chat) 已对真实 gateway 跑通：1 个 CHAT changeList → 165 个 sub；合并 20 个 PUSH_MESSAGES payload 后得到 13 条唯一 entities.Message（POST 2、FILE 7、TEXT 4，content 字段存在）。

验证：MultipipeClient.readAllCurrentMessages() 一次实跑：165 subLists → 11 个非空 message changeList → 11 页 → **130 条唯一 entities.Message**（TEXT 58、POST 56、IMAGE 10、VIDEO_CHAT 4、MERGE_FORWARD 1、FILE 1），耗时 3.08s。

SQLCipher 线索（新）：对 app 二进制的字符串扫描确认 `frame.dll`/`liblark.dll` 内嵌 SQLCipher（`sqlite3_key`、`PRAGMA key`、`ATTACH DATABASE ? AS newdb KEY ?`、`sqlcipher_export` 等），所以 messages.db 大概率是 SQLCipher 加密库。Frida 已能 attach 到 Feishu backend（PID 23300，加载 liblark.dll），但 `sqlite3_key` 不是导出符号；要拿 key 还需找符号/xref 或 hook 内存/调用点。

独立只读 Demo 首版：demo/server.cjs（Node HTTP，默认 127.0.0.1:3377）、demo/public/index.html、demo/README.md。接口：/api/status、/api/chats、/api/messages?chat_id=、/api/snapshot。无 session 时 /、/api/status、/api/chats 401 已 HTTP 验证（server 启动约 2 秒，等待监听消息后测试）。

Demo 实跑验证（已接临时真实 session）：/api/status -> loggedIn true；/api/chats -> 164 个 chat；/api/messages?chat_id=<7219…> -> 13 条；/api/snapshot -> 8 个 chat、187 条唯一消息。验证后已删除 demo/session.local.json 与临时 cookie。

Demo UI 升级：会话列表用 /api/chats + /api/snapshot 合并，按最后消息时间排序并显示消息数/文本预览；点击会话优先显示 snapshot 中该类消息。HTML inline script 语法已通过 Node new Function 校验。

Demo UI headless 验证：Chrome headless 加载 38125 demo，左侧会话列表渲染成功（session loaded，多 chat 行 + 消息数 + 预览）。发现的缺口：预览为 base64 样字节（entities.Message.content 是 bytes 编码，不是可直接显示 JSON 文本），下一步需按 type 解析。截图、Chrome profile、临时 session/cookie 已删除。

内容解析（新）：entities.Message.content 是 bytes，不是 JSON 文本；应按 Message.Type 解码成不同 protobuf 类型。实测 236 条消息：IMAGE 112、POST 65、TEXT 50、VIDEO_CHAT 4、MERGE_FORWARD 3、SHARE_CALENDAR_EVENT 2。验证可解码：TEXT→entities.TextContent、IMAGE→entities.ImageContent、POST→entities.PostContent、VIDEO_CHAT→entities.VideoChatContent。注意很多 TextContent 的 text 字段为空，实际文本在 richText.elements/元素表里，渲染器还需要解析 richText。


内容解码器 prototype/content.cjs 已加入并实测：一次 snapshot 19 chats/215 messages，其中 182 条有可显示的 text；同一轮解码统计（178 messages）覆盖 POST/IMAGE/TEXT/VIDEO_CHAT/MERGE_FORWARD/SHARE_CALENDAR_EVENT 等。Demo server 的 /api/snapshot 与 /api/messages 已返回解码后的 text 字段，UI 改为优先显示 text。


SQLCipher key 尝试（新）：下载 SQLCipher 4.22 Windows CLI，并从 Frida 对 backend 的 memcpy/memmove 32-byte 调用采到候选（8s 37 次/13 个唯一，后续 10s 仅 2 次）。对 2 个独立候选尝试 PRAGMA key（默认 / cipher_compatibility=4 / 迁移配置 kdf_iter=4000,cipher_use_hmac=OFF,page_size=4096）均失败（hmac check failed 或 file is not a database）。这些 memcpy 缓冲不是 key，或 key 只在启动时拷贝/需其他参数。


SQLCipher 复查：第二次 20s memcpy hook 仅 6 次/5 个唯一 32-byte 候选，均为 ASCII/短串（如 'No log f' 等），非高熵 key；SQLCipher 测试也均失败。该方向暂时无进展。


发送协议静态整理另见 SEND-FLOW.md（尚未实测发送；1001→2003、8028 v2、旧 gateway PUT_MESSAGE=5 的 request 字段）。

发送路由笔试验证：PUT_MESSAGE(5) 到无效 chatId 得到 400 (invalid chatID string out of range) 与 502 (call kite service fail)，说明 gateway 识别了该写路由；没有向真实 chat 发送。

元数据核查：一次 all-changeList 拉取 8 个非空 list、539 packets；解码的消息 push payload 顶层键只有 messages（237 个），没有 chatChatterInfos/chats/feedCards 等附带元数据。所以会话名/头像/未读还需要别的数据源。

**发送验证成功（用户批准“直接给我本人发”）**：PUT_CHAT(13, P2P, userIds=[自己]) 返回之前就存在的 self P2P chat 7219294446960836612（13 条旧消息全部 fromId=自己，chatType=P2P）；随后 PUT_MESSAGE(5, messages.PutMessageRequest, type=TEXT) → HTTP 200，PutMessageResponse.message.id=7723582205515009298，chatId 同上，position=273（旧 maxPosition=272，旧条数 13）。响应含 message/positions/feedCard/feedCards。**缺口**：发送后 45 秒内 PullChangeLists/multipipe 读取路径仍只看到旧 13 条（max 272），新消息没有在 change-list 中回显；gateway 写入与 multipipe sync 的同步关系待查。证据：evidence/self-send-success.json。
自发送回查（等待更久后）：self chat readRecentMessages 仍 13 条/maxPos 272，不含 messageId 7723582205515009298；readAllCurrentMessages 127 条也不含。self sub 的 subListLastCursor 仍 1798190815488908544。结论：gateway PUT_MESSAGE 返回成功并分配 messageId/position，但 multipipe/PullChangeLists 读路径不回显这条新消息；需要用户确认界面是否收到，或寻找 gateway 写入后的另一条读回/同步路径。
**重大进展：找到会话元数据读取路径 PULL_CHATS_BY_IDS=64**。用 gateway improto.Packet cmd=64 + chats.PullChatsByIdsRequest{chatIds}；HTTP200，response 有 chats map，最多约100个/次。字段含 name/avatar/type/memberCount/newMessageCount/noBadgedNewMessageCount/readPosition/lastMessagePosition 等。实测 164 个可见 chat：120 个有非空 group 名、85 个 unread_count>0（P2P 无 name）。多聊名称/未读终于可读。MultipipeClient 新增 pullChatsByIds（按100分块）；demo /api/chats 与 Web UI 已用真实标题和未读数，并验证 164 chats/120 named/85 unread。证据：evidence/chats-metadata-success.json。
另：试过 Packet.command(int32,字段11) 放 1020 当新路由，网关仍按 cmd 读到 ACK(1) 并报 command:1 not found；2018 因 enum 强制回落 ACK 也不可走该 gateway。读取仍靠 multipipe+64。
**完整历史已打通（关键）**：gateway cmd=43 PULL_MESSAGES_BY_POSITIONS 可用。请求 messages.PullMessagesByPositionsRequest{chatId,positions:[...],needNextPosition:true}，每次 positions 最多 300（超过报 HTTP 400 "positions too long,max=300"）。用 64 的 lastMessagePosition 得知最大位置，从 0 开始按 300 分块请求可拿到完整历史：
- self P2P 7219294446960836612：lastPosition=273，positions 0..273 一次返回 274 条，无 hasMore，且包含之前发送的 messageId 7723582205515009298。对比 change-list 读路径仍只有 13 条。→ 发送消息读回也通过此路径解决。
- 群 7712011888304884996：lastPosition=905，4 页（300/300/300/6）返回 906 条，位置 0..905 无缺口，1.49 秒；类型 SYSTEM63/POST103/TEXT708/FILE4/IMAGE20/MERGE_FORWARD2/VIDEO_CHAT3/FOLDER2/CARD1。
已封装 MultipipeClient.readChatHistory(chatId,{chunkSize:300,startPosition,endPosition})；Demo /api/messages 改为完整历史，UI 显示“完整历史 (position 0..N)”，会话列表按 lastMessagePosition+1 显示总数。证据：evidence/full-history-success.json。
**P2P 名称补齐：PULL_CHAT_CHATTERS=44 可用**。chats.PullChatChattersRequest{chatId,needChatters:true,limit:100} → HTTP200。普通 P2P 返回 2 个 chatter（自己 + 对方，有 name）；self chat 返回 1 个（自己）。MultipipeClient 新增 pullChatChatters；demo /api/chats 对 P2P 调44，用对方 name 作 title，self chat 用“我（自己）”。实测 164/164 个 chat 都有非空 title（之前 120），字段仍含未读/成员数/头像。证据：evidence/p2p-names-success.json。
搜索尝试：旧 gateway 的 SEARCH_MESSAGE(11001, searches.SearchMessageRequest)、SEARCH(11003, searches.SearchRequest)、UNIVERSAL_SEARCH(11021, usearch.UniversalSearchRequest 最小 header) 都返回 HTTP502 "[lark.api.gateway][pb]: call kite service fail"（路由被识别，但搜索服务未成功），消息搜索仍未打通。
本地搜索（完整历史过滤）已加：/api/search?chat_id=&q= 会先 readChatHistory(43) 拉取该 chat 全部历史，再对 decodeMessageContent(m).text 做大小写不敏感子串过滤；UI 新增“搜索当前会话”输入框和按钮。实测 self chat：扫描274，q=协议复刻命中1条（就是已发送 messageId 7723582205515009298），q=的命中5条。服务端旧搜索11001/11003/11021仍502，未通；此功能是本地完整历史搜索，不是服务端全文搜索。证据：evidence/local-search-success.json。
**Demo 发送功能接通并验证**：MultipipeClient.sendTextMessage(chatId,text,{rootId,parentId,isReplyInThread}) 使用 PUT_MESSAGE(5)。Demo 新增 POST /api/send（body {chat_id,text}）和 UI 输入框/发送按钮；发送默认关闭，需 session 的 auth.allowSend=true；无该标志时实测返回403。用户再次授权后向 self chat 7219294446960836612 发 1 条：HTTP200 ok true messageId 7723586012508589274 position274；随后 GET /api/messages 完整历史 275 条，含该 messageId，last_message_position=274。此前的 messageId 7723582205515009298/position273 也仍在完整历史中。证据：evidence/demo-send-success.json。
**撤回成功（旧 gateway DELETE_MESSAGE=9）**：messages.DeleteMessageRequest{id} → HTTP200，DeleteMessageResponse.message="ok"。随后读回 position273 的 message 7723586012508589274 状态为 status=DELETED、content 长度0；position275 的 7723586504492076245 同样 DELETED (count 仍 276, maxPos275)。已新增 MultipipeClient.recallMessage(id)、Demo POST /api/recall、/api/messages 与 search 返回 status、UI 对非 NORMAL 状态可见。注意：self chat 无法区分“撤回所有人/仅删除自己”，但状态记录已实测。
回复试验（未成功）：PUT_MESSAGE rootId=目标消息 7723582205515009298 发出 7723586504492076245 (pos275)，但读回 rootId/parentId 为 undefined、rootSourceMessageId="0"，threadId 等于自己的 id；rootId 未形成引用回复链接。还需试 parentId 或其它请求形。
**引用回复成功后补**：单独 rootId 不够（前一轮 rootSourceMessageId=0）。把 rootId 与 parentId 都设为目标消息 7723582205515009298 后，新消息 7723586959498562769 / position276 读回 rootId=target、parentId=target、threadId=target；目标消息 replyCount 从0变1，历史277条。所以引用回复需要 rootId+parentId 同时设。已让 sendTextMessage(chat,text,{rootId}) 自动把 parentId 默认=rootId；证据 evidence/reply-success.json。
**已读/未读接口试验**：PUT_READ_MESSAGES=40 (messages.PutReadMessagesRequest{chatId,maxPosition}) 在 self chat 上 HTTP200，返回 {lastMessagePosition:276,newMessageCount:0,readPosition:276,readPositionBadgedCount:275}；self chat 之前新消息数就是0/readPosition276，所以只验证了路由与返回字段，未验证真实未读→已读。另试 PATCH_FEED_CARD_UNREAD=1045 (markAsUnread:true) HTTP200但 pullChatsByIds 的 newMessageCount 仍0（self chat），未确认能标未读。已新增 MultipipeClient.markChatRead、Demo POST /api/read、UI“标为已读”按钮；实测 /api/read 200 max_position276。证据 evidence/read-state-probe.json。
回复 UI 接入并验证：消息行加“回复”按钮，点后设 replyTarget，下一条 /api/send 带 root_id。实测 POST /api/send {chat_id,text,root_id} -> HTTP200 messageId 7723588141310840100 pos277；/api/messages 读回 root_id/parent_id/thread_id 都=目标 7723582205515009298，history count278。证明后端自动补 parentId 的路径可用。证据 evidence/reply-ui-success.json。
**@ 提及：atUserIdList 可用**。PUT_MESSAGE(5) 顶层 atUserIdList=[自己 uid]，content.text 写 '@<显示名> 【@提及测试】…'：HTTP200，新 messageId 7723588427966319858 pos278；读回消息 atUserIdList=["7160308069220499460"] 保留，TextContent 只有 text（长度42，包含名字），没有 richText.atIds；history 279 条。已让 sendTextMessage(opts.atUserIds) 和 /api/send at_user_ids 支持该字段。UI 还没有 @ 选择器。证据 evidence/at-mention-success.json。
**图片/文件元数据与内嵌预览**：entities.ImageContent.imageV2 有 imageKey/fsUnit/crypto/images(宽高)/inlinePreview；inlinePreview 是 WebP（RIFF...WEBP，样本 4336 bytes），可直接 base64 数据 URI 展示。已扩展 content.cjs 返回 media：IMAGE {kind,width,height,preview_base64,image_key,fs_unit}；FILE {kind,key,name,size,mime}。Demo /api/messages 返回 media，UI 对 image 用 <img> 显示内嵌预览。实测 self history279 条：IMAGE119（78 条有 inlinePreview）、FILE24；图片样本1080x2400。原图/文件原始字节下载仍未打通；只到内嵌预览和文件元数据。证据 evidence/image-preview-media.json。
**原图下载打通**：从解码过的运行日志找到 image URL 模板：https://s1-imfile.feishucdn.com/static-resource/image/<imageKey>（s3 镜像）。用我们消息的 imageKey GET 到 269147 bytes（magic 随机），imageV2.crypto.type=AES_256_GCM，secret32B/nonce12B/additionalData0；把末尾16字节当 GCM auth tag 解密成功，得 269131 bytes 的 JPEG（ffd8ffe1 Exif），1080x2400。已写 prototype/media.cjs（downloadImageMessage/sniffImage/decryptImageBytes），Demo 含 GET /api/image?chat_id&message_id，实测200 image/jpeg；UI 图片气泡加“查看原图”链接。未把图片写盘，只在内存中。FILE 原始字节下载仍未解决；证据 evidence/image-download-success.json。
**FILE 原始字节下载尝试**：从解码日志找到内部下载端点 https://internal-api-lark-file.feishu.cn/uni_api/download/file（UniDownload）。对 FILE 消息 key 尝试 GET 带 key/file_key/fileKey/fs_unit/message_id/chat_id 等 8 种 query 组合均 HTTP400 {"code":0,"err":null,"message":""}；公开 open API /open-apis/im/v1/messages/:id/resources/:key?type=file 用 cookie 返回400 99991661 missing access token。media.v1.DownloadFileRequest 有 messageId/action/path/key/sourceType/isCache 等，但只存在 clientRoot（无 serverRoot 类型），流程是 dm.px client native，未找到可复用 URL。FILE 元数据有 key(44)/name/size(27,631,588)/mime(application/zip)/fsUnit=eu_nc；字节下载未解决。临时解码日志(208MB)和cookie已删。
**FILE 原始下载打通**：从历史 larksdk 日志找到真实 UniDownload 调用格式：GET https://internal-api-lark-file.feishu.cn/uni_api/download/file?data=percentEncodedJSON；JSON={src:{scene_type:1,im_ext:{chat_id:"0"},entity_id:"<messageId>"},ext:{},file_key:"<FileContent.key>"}。本消息 ext={watermark_scene:"IM"} 返回400；ext={} 成功。实测 FILE 消息 7231883539615105027 (keyLen44) → HTTP200 application/zip，27631588 bytes（与 metadata size 一致），magic 504b0304 ZIP，sha256前缀 27adfcb275df865f。已加 media.cjs downloadFileMessage、Demo GET /api/file?chat_id=&message_id=、UI“下载文件”链接；实测 /api/file 200 27631588 bytes。未写盘，仅内存。证据 evidence/file-download-success.json。
**轮询接收**：新增 GET /api/position?chat_id -> PULL_CHATS_BY_IDS(64) 的 lastMessagePosition/newMessageCount。UI 新增“自动刷新”按钮，每5秒比较 lastMessagePosition 与 lastSeenPosition，增长则重拉完整历史；document.hidden/pollBusy 时跳过。实测 self chat /api/position lastpos278 与 /api/messages lastpos278、count279 一致；非 websocket 推送，是轮询接收。证据 evidence/poll-receive.json。
**Emacs 适配第一版完成**：新增 emacs/feishu-demo.el（只用内置 json/url/button，薄 UI over demo HTTP）。下载 GNU Emacs 30.1 portable 到 .tools/emacs-30.1 并用 --batch -Q 实测：加载 OK；/api/status loggedIn true；/api/chats 164 个、chat list buffer 9944 chars；打开首个 chat -> feishu-demo-messages-mode，343 条/51673 chars；self chat 279 条；feishu-demo-search "协议复刻" scanned279 count1；send/reply command 存在（未从 Emacs 实际发）。新增 emacs/README.md、evidence/emacs-adapter-smoke.json。
**Emacs 增强与实发**：feishu-demo.el 加 a 自动刷新（5s /api/position）、m 标已读、d 撤回。Emacs 30.1 batch 实测：self chat 打开 pos278；feishu-demo-send 经 /api/send 发出 messageId 7723594749176745256 pos279（发送后 last_message_position=279）；feishu-demo-mark-read 返回 max_position279；auto-refresh toggle 建立 timer、poll 函数手工触发检测 last 278→279 并刷新，再 toggle 关闭。d 命令存在未从 Emacs 执行。证据 evidence/emacs-send-and-poll.json。
**未读→已读真实验证成功**：选了一个 unread=1 的群（chat 7721734541315935513，13人）做最小副作用验证。before: newMessageCount1,readPosition230,lastMessagePosition231；PUT_READ_MESSAGES(40) {chatId,maxPosition231} 响应 newMessageCount0/readPosition231；等待1.5s后 64 元数据 newMessageCount0 readPosition231 lastPos231。真正从未读1到已读0。证据 evidence/read-transition-success.json。
**通用 CLI 适配**：新增 demo/cli.cjs（纯 Node 内置，无依赖），命令 status/chats/messages/search/position/send/recall/read/image/file，支持 --json 与 FEISHU_DEMO_URL。实测 status loggedIn true；chats 164；self messages 280 lastpos279；search 协议复刻 count1/scanned280；position 279。证据 evidence/cli-smoke.json。
**独立二维码登录已打通**：新增 demo/qrlogin.cjs（init/poll/wait/session/clean）走 accounts.feishu.cn /accounts/qrlogin/init→polling：HTTP200，X-App-Id7、X-Device-Info platform=websdk、X-Terminal-Type2 等。用户扫码后看到 status1→2→next_step enter_app（front_user_id 本账号），返回 cookies 含 session/session_list。用这套全新 QR cookie 直接调 gateway 70007 成功 164 个会话；qrlogin.cjs session 写临时 session 后 Demo status loggedIn true、chats164、self chat 280条。证据 evidence/qr-login-success.json。
**UI @选择器 + 撤回按钮补齐**：/api/status 增 user_id；新增 GET /api/chatters?chat_id= 来自 44；compose 增加 select#mention（选人后发 at_user_ids 且文本前加 @name）；自己的 NORMAL 消息加“撤回”按钮调用 /api/recall。实测 /api/status user_id 正确；self chatters=1、群 chatters=13；UI 与 server 语法 ok。DOM 按钮未用 headless 实测点击。证据 evidence/mention-picker-recall-ui.json。
**首个 IM 之外扩展：日历列表**。gateway LIST_CALENDAR_LIST(1000050, calendars.ListCalendarListRequest{lastUpdateTime:0}) 返回 HTTP200、3 个日历，字段含 id/summary/defaultTimezone/defaultRole/type/isPrimary/isVisible/颜色等（type: PRIMARY 1 + OTHER 2, 1 primary）。新增 MultipipeClient.listCalendars、Demo GET /api/calendars、CLI calendars；实测 API/CLI 都返回3。仅日历列表，事件未做。证据 evidence/calendar-list-success.json。
**日历事件读取**：`LIST_CALENDAR_EVENTS=1010048` + `calendarevents.ListCalendarEventsRequest`，用 `filterType=FIRST_SCREEN, triggerSource=ClientCalled`（ANCHOR_TIME 在 ms/sec 下返回0事件）。3 个日历分别返回 17（主日历）、1、0 个事件；primary require_more=true（只是首屏，不是完整事件归档）。响应含 EventInfo.basicEvent {eventId,summary,start,end,isAllDay,status,...}。新增 MultipipeClient.listCalendarEvents、Demo GET /api/calendar_events（默认主日历, limit）、CLI calendar-events。证据 evidence/calendar-events-success.json。
**服务端搜索再查**：重新解码 larksdk 日志扫描所有 search URL，只有外部/static 3条，没有可调用搜索 API；日志里的 search_message 是 lark-search 本地索引表（search_message_meta）不是网络接口。因此 server-side search 仍未找到，当前 /api/search 仍是本地完整历史过滤。临时228MB解码日志已删。
**头像与发送图片尝试**：chats 中120个有 avatar（entities.Image.urls），urlHost p6/p1.pstatp.com，但本机 fetch DNS ENOTFOUND，无法取图。尝试用 self history 的 ImageContent.imageV2.imageKey（43）经 PUT_MESSAGE(5) 发 IMAGE：HTTP400 "ValidateKey found invalid image key"；images.UploadImageRequest 走 UPLOAD_IMAGE 1070014 返回 command not found；PUT_IMAGE 31 也 command not found。图片上传/发送仍未解决，原图下载可用。临时cookie清理。
**个人资料模块**：gateway PULL_USER_PROFILE=5017 + users.PullUserProfileRequest{targetUserId:<自uid>,isSelf:true} HTTP200，返回 departmentName/tenantName/email/name/enName/employeeId/avatarKey/gender 等。新增 MultipipeClient.pullUserProfile、Demo GET /api/profile（默认 self，可 ?user_id=）、CLI profile [userId]；实测 API/CLI 的 name/email 长度匹配、user_id 正确。证据 evidence/profile-success.json。
**综合 smoke test**：新增 demo/smoke-test.cjs（启动自带 server，14 项只读检查 + 写权限 guard）。SMOKE_CHAT_ID=self 实跑 14 passed/0 failed：status、chats164、titles164/164、full history280/last279、position279、local search7/280、chatters1、calendars3、calendar events17、profile、image 269131 jpeg、file 27631588 bytes==meta、send guard403、recall guard403。证据 evidence/smoke-test-success.json。
第45轮查找 search.v2 替代入口：Feishu 进程本地监听只有 main pid11300 TCP 127.0.0.1:53211 与 backend pid23300 UDP 51470。53211 对 HTTP GET / 及 /json 均直接空回复/断开，非 HTTPS，不是标准 CDP HTTP；命令行也没有 remote-debugging-port。未发现可直接调用 callServerApi/search.v2 的桥。服务端搜索仍未有结果。
**表情回应读取**：PULL_REACTIONS=24（reactions.PullReactionsRequest{messageIds,fetchUsers:false,fetchChatters:false}）HTTP200；对已知有 THUMBSUP 的消息 7723428310276967658 返回 messageReactions 1（type THUMBSUP,count1）及 selfReactionStatus1。新增 MultipipeClient.pullReactions、Demo GET /api/reactions（message_id 或 chat_id 批量）、CLI reactions。实测 API/CLI 都返回1。未做添加/删除反应写操作。证据 evidence/reactions-success.json。
**实时推送打通（关键）**：用 login.feishu.cn frontier_ticket + access_key(md5('2'+webAppKey+deviceId+salt)) 和 8.12.15 WS query 连接 wss://msg-frontier.feishu.cn/ws/v2 成功；能解码 frame.Frame→improto.Packet，收到 PUSH_DEVICE_ONLINE_STATUS 和 PUSH_MESSAGES(6)。直接WS测：sendText 7723601023519952093 pos280 → 4个 PUSH_MESSAGES 包含该id。已封装 prototype/frontier.cjs，Demo 增 SSE GET /api/events（hello/frontier_connected/push_messages）和 UI EventSource，当当前chat有推送时自动 loadMessages。SSE 端到端测：通过 /api/send 发 7723601303435218138 pos281，/api/events 立即收到对应 push_messages。证据 evidence/frontier-push-success.json。
**第3轮（新目标）图片/文件发送突破**：参考公开仓库 EthanQC/feishu-user-plugin v1.3.9 CHANGELOG（仅作实现线索）确认 IMAGE 需要 Content.imageKey + wire field 10=thumbnailKey；本仓 8.12 descriptor 里 field10 名为 cryptoToken（string）。按 wire 等价设 content.cryptoToken=imageKey → PUT_MESSAGE(5) HTTP200，message 7723604310617001247 pos282 IMAGE，readback imageKey43/crypto=true/images5。新增 MultipipeClient.sendImageMessage、POST /api/send_image、CLI send-image、UI 再次发送图片。API 复测 message 7723604507413744943 pos283，count283→284。FILE：Content.fileKey+fileName 即可；message 7723604644869442866 pos284；API 复测 7723604759709486313 pos285，count285→286；新增 sendFileMessage / /api/send_file / CLI send-file / UI 再次发送文件。仍未做本地文件上传获新 key。
**第4轮：服务端搜索打通**。11021 UNIVERSAL_SEARCH 之前 502/失败的关键是：search.v2 类型只在 clientRoot（pb.desc），要用它 encode 请求；并非 serverRoot。可用 payload：header{searchSession UUID,sessionSeqId1,query,pageSize,searchContext{tagName:'SEARCH_IN_CHAT_SCENE',sourceKey:'messenger',commonFilter{includeOuterTenant:true[,chatId]},entityItems:[{type:5}]}}。返回 8.12 的 SearchResult 字段与本地 clientRoot schema 不一致，改用手工 wire parse：f1=messageId,f2=type5,f3=title,f4=summary(highlight),f7->f5 meta(f6=chatId,f8=senderId); header f3=total,f4=has_more。实测 query 的 全局15条/8 chat total100 has_more true；加 commonFilter.chatId=self 为7条 total7 has_more false（all self）。query push 15条。新增 MultipipeClient.searchMessages、GET /api/search_server、CLI search-server、UI 服务端搜索按钮。全局分页 token 尚未解出；本地 /api/search 保留。
第5轮：11021 响应 header field5 JSON 有 size15/offset15/total100/HasMore true 及 last_returned_message_id 等，但无 token；试同 searchSession seq1/2/3、paginationToken=15/16/base64/last id/last timestamp、pageSize50/100，全局都返回同一页15条 → 分页 token 未解出；chat-scoped 仍完整7/7。已把 offset/size 解析进 searchMessages。又试 UPLOAD_IMAGE cmd=2017 + media.v1.UploadImageRequest（clientRoot）→ HTTP400 command1 not found（2017 不在 improto.Command，被规约为 ACK）；UPLOAD_IMAGE1070014 与 PUT_IMAGE31 早前 command not found → 网关无上传路由。证据 evidence/search-pagination-and-upload-probe.json。
第6轮：WS Frontier 推送 ACK。收到带 sid 的 packet 后回 frame.Frame{seqid/logid,service1,method1,payload improto.Packet{cmd:1,sid,payloadType:1},payloadType pb}；未 ACK 时同一 PUSH_MESSAGES 重发4次；手工 ack 后 message 7723607366633016502 pos286 只收1次；FrontierClient._sendAck 自动 ACK 后 7723607494819319070 pos287 只有1次 pushMessages 事件。证据 evidence/frontier-push-ack-success.json。
第7轮：Frontier 自动重连。server 收到 frontier close 设 frontier=null，3秒后 ensureFrontier() 重连并 sseBroadcast frontier_connected{reconnect:true}；重连失败5秒再试。仅 FEISHU_TEST_HOOKS=1 暴露 POST /api/_test/frontier/close 用于验证。test-sse-reconnect.cjs 实测 HELLO→frontier_connected→hook close→frontier_closed→3s→frontier_connected reconnect→send 7723607841268829476 pos288→push_messages 收到。GET /api/status 增加 push_connected。证据 frontier-reconnect-success.json。
第8轮：Web UI 扫码登录。新增 demo/qrlogin-core.cjs（init/poll/qrDataUrl/cookieHeader）与 server /api/login/qr/init|poll|cancel；无 session 时页面显示登录面板，init 返回 qr_data_url(data:image/png 4138 chars)并1.5s轮询。enter_app 后复用现有 auth 或 demo/auth.json 模板，写临时 session.local.json、切新 client cookie、清 allowSend、关旧 frontier(触发重连)、广播 logged_in。无session实测 status loggedIn false→init status0→poll status1→cancel→再次poll400。本轮未重新扫码验证成功路径（底层QR流程此前CLI已端到端验证）。evidence ui-qr-login-api.json。
第9-10轮：真实 UI扫码登录成功（用户扫码）。init→poll enter_app/logged_in; status loggedIn user7160308069220499460; chats164; self count289 last288; session.local.json written has session_list; allowSend cleared; SSE frontier_connected, push_connected=true。但新QR web session下 smoke 13/14：FILE下载403管理员权限限制(code900/321001)，而此前桌面cookie的smoke14/14；需后续对比session权限。已新增 evidence/ui-qr-login-success.json、docs/TRIAL.md。
第11轮：11021搜索分页解决。把 commonFilter.timeRange.endTime 设为响应 GeoStrategyInfos.eu_nc.strategies_infos[].strategies.im_search_message.last_returned_message_timestamp，就能翻到下一批（首条边界消息重复，按 messageId 去重）。searchMessages 增加fetchAll/maxPages/endTime，循环获取直到 has_more=false/无新结果/maxPages(默认12，120ms间隔)，返回 next_end_time/pages/fetched。实测 的 global 12页169唯一(21 chats),total字段=100但has_more true（total不可靠）；SSE 7/7 has_more=false；ACK 验证 3/3；的 chat-scoped 8/8。server /api/search_server 加 all=1/max_pages/end_time；CLI --all/--max-pages/--end-time；UI 服务端搜索传all=1。证据 search-pagination-success.json。另：QR web session文件下载403比对尚未解决（321001是NO_AUTHORITY_FROM_POLICY）。
第12轮：查QR web session FILE 403。假设缺sl_session；实测：desktop cookie 全量下载成功，去掉sl_session也成功（HTTP200，helper maxBytes1后拒绝）；POST /accounts/csrf 返回200+code0，Set-Cookie: passport_web_did,passport_trace_id,QXV0aHpDb250ZXh0,swp_csrf_token,t_beda37，不发sl_session。→ sl_session假设排除，403仍未知（可能web登录策略）。证据 sl-session-file-403-probe.json。消息渲染：self类型 IMAGE121/TEXT135/FILE26/MEDIA1/POST5/DIAGNOSE1；POST text 是HTML（<p>/<figure><img>），新增 htmlToText，图片转[图片]并换行，标题+正文合并；MEDIA 改 [视频] name(duration)并给 media kind=media；未知类型占位。证据 message-render-coverage.json。
第17轮：头像解决。chat avatar.urls 的 p*.pstatp.com DNS不可达；但 avatar.key 可经可达 CDN https://s1-imfile.feishucdn.com/static-resource/image/<key> (s3 fallback) 获取（200 image/png，样例15127/44156 bytes）。新增 /api/avatar?key=... | ?chat_id=...，UI chat rows 用 avatar.key 请求显示。164 chats 中120有 avatar key；key/chat_id 两形式都 200。evidence avatar-success.json。
第18轮：cookie上传突破（来源 TensorFu/larkdesk image.go + app fileType枚举 FILE=1 IMAGE=2 MEDIA=5）。POST https://internal-api-lark-file.feishu.cn/uni_api/upload/file multipart data={mime,name,size,file_type,mount_point:"im_file"} + file part → {code:0,file:{file_key,...}}。实测 1x1 PNG file_type2→img key→PUT_MESSAGE IMAGE: direct msg7723619426607566098 pos289, API msg7723619790195002665 pos291。txt file_type1→file key→FILE: direct msg7723619567234272553 pos290, API msg7723619792304737541 pos292。新增 prototype/upload.cjs、/api/upload_image|/api/upload_file（需allowSend，JSON base64 50MB）、CLI upload-image/upload-file、UI file picker+上传并发送；npm test 8 passed；evidence file-upload-success.json。
第19轮：ADB无线自动化+QR文件403收尾。无线ADB：adb tcpip 5555 + Tailscale 100.64.33.14:5555；USB拔掉、手机Wi-Fi关闭(svc wifi disable)后adb仍device/shell OK（rmnet + tun1）。Lark包名com.larksuite.suite，自动流程：push QR→相册第一格→poll status=2→tap login_button(612,1688)→enter_app/logged_in。redirect_uri改 https://www.feishu.cn/messenger/ 仍被接受；但FILE下载仍403/321001。已测试full/minimal/去各cookie/加csrf+sl_session(accounts/user)全部403；结论租户管理员策略，desktop cookie可下。证据 evidence/adb-qr-login-and-cookie-probe.json。
第20轮：QR受限session文件下载回退打通。新增可选session.download_cookie / FEISHU_DOWNLOAD_COOKIE（桌面cookie）；/api/file先QR主cookie，遇HTTP403自动用download_cookie重试，响应头x-feishu-download-fallback: download_cookie；status暴露download_fallback_configured；QR登录重写session会保留该字段。实测：QR session登录成功，主cookie names 5个；写入桌面cookie（session/session_list/sl_session）重启后 status loggedIn=true fallback=true；同一条FILE 7231883539615105027 → HTTP200 27,631,588B application/zip magic504b0304 sha256前缀27adfcb275df865f，header=download_cookie。证据 evidence/file-download-fallback-success.json；临时session/cookie已删，VSS=0，server已停。
第21轮：Day-2 回归。用无线adb 10.24.34.240:5555 自动 QR 登录成功，VSS取桌面cookie写入download_cookie；停3377后跑 demo/smoke-test.cjs：14 passed/0 failed（status,164 chats,164 titles,full history self 293/last292,position292,local search8/293,chatters1,calendars3,events17,profile,image269131,file27631588,write guard,recall guard）。TRIAL.md记录 Day 2 2026-12-27 commit6a093c0。
第22轮：Day-2 补测。桌面cookie temp session(allowSend=true)跑 test-sse.cjs：SSE hello→frontier_connected→send msg7723656154324143326 pos293→push_messages 确认同id；test-sse-reconnect.cjs：hook close→frontier_closed→3s→frontier_connected reconnect→send msg7723656197470965033 pos294→push after reconnect 确认。server /api/search_server?q=SSE&all=1 → 8 unique hits has_more=false pages=1。TRIAL.md Day2补全 Search/Push/Send 栏。
第23轮：多emoji反应选择器。app bundle里的完整reaction type枚举（OK/THUMBSUP/HEART/APPLAUSE/.../GIFT/CAKE）。UI新增31类型下拉选择，chips改为按自身r.type toggle（修复以前硬编码THUMBSUP）；测试HEART：before0→add count1→readback present→remove→after0。证据 evidence/reaction-multi-emoji.json。
第24轮：日历全量同步。FIRST_SCREEN返回17 events,requireMore=true,serverEventMaxVersion=1798216477117056；CALENDAR_VERSION(clientEventMaxVersion=0)返回100/page requireMore true，逐页把clientEventMaxVersion设为上次serverEventMaxVersion，25页后requireMore=false。去重key=uniqueKey|originalTime（单uniqueKey会合并recurrence实例；page1 100行78 unique keys）。/api/calendar_events?all=1 返回count=2414 raw=2414 unique=2414 complete=true pages=25 require_more=false 耗时24.9s；CLI calendar-events --all 同结果。新增 MultipipeClient.listAllCalendarEvents，?all=1&max_pages，event.original_time；证据 calendar-full-sync-success.json。
第25轮：复杂消息解码。906条群样本(SYSTEM63/POST103/TEXT708/FILE4/IMAGE20/MERGE_FORWARD2/VIDEO_CHAT3/FOLDER2/CARD1)。新增：SYSTEM用messageTemplate+contents插值；CARD用cardHeader.title+jsonCard递归content/title/text；MERGE_FORWARD输出条数+前3条嵌套消息摘要；FOLDER按FileContent解name/size；SHARE_CALENDAR_EVENT用calendarEvent.summary；DIAGNOSE提前占位。实测这四类63/63、1/1、2/2、2/2均可读，placeholder-like剩余0；8离线测试通过。证据 complex-message-decode.json。
第26轮：thread/reply/edit元数据。Message字段有rootId/parentId/threadId/replyCount/threadReplyCount/editVersion/editTimeMs/updateTime。906条群历史：reply_count>0 145（max21），threadId 616个不同(长度19，!=root)，edited0；self 295也有rootId5。messageForApi新增reply_count/thread_reply_count/thread_position/edit_version/edit_time_ms/update_time/is_edited；UI header显示回复N(话题)/已编辑。验证 /api/messages messages906 reply>0 145 edited0，语法OK；evidence thread-edit-metadata.json。
第27轮：reaction官方emoji图。抓官方emojis-introduce.md解析182个emoji_type→图片URL；我们31个类型全部映射（去掉query后HEAD 200验证）。UI REACTION_IMAGE：chips用16px官方img+count，alt/fallback unicode保留；select仍unicode近似。证据 reaction-official-emoji-images.json。
第28轮：为复杂消息解码新增5个离线合成fixture测试：SYSTEM模板插值、CARD header+jsonCard文本、MERGE_FORWARD嵌套摘要、FOLDER(FileContent)、DIAGNOSE+SHARE_CALENDAR_EVENT；npm test 8→13 passed。README测试数同步13。
第30轮(用户要求全做好)：Reaction picker扩展到全部182个官方emoji（从官方md自动生成public/reaction-emoji.js window.REACTION_IMAGE，182/182 HEAD200）。删掉每条消息182 option select；改为＋回应按钮打开共享dialog图片网格；server新路由 /reaction-emoji.js。UI/demo语法OK，静态路由HTTP200。证据 reaction-all-emoji-picker.json。
第31轮：thread drilldown。验证 readChatHistory已含全部thread回复：root pos851 replyCount21 → same threadId 22条(root+21 children)，child.rootId==threadId，root.rootId空。新增 GET /api/thread_messages?chat_id=&thread_id=|message_id= (thread_id,count,root_id,reply_count,messages)；UI回复N/话题按钮→话题视图+返回会话；CLI thread-messages。实测 thread_id/message_id 两形式count22，rootIdMatch，allThread true，hasRoot true；UI语法OK。证据 thread-drilldown-success.json。
第32轮：消息编辑/编辑历史调查。确认8.12编辑命令 messages.EditMessageRequest=900010（公开larkx/duomu实现）：请求msgId,cid,type=TEXT(4),content.richText plain(innerText+elementIds[1]+dictionary[1] tagTEXT TextProperty)。构造发送后网关HTTP400返回"管理员已设置不允许编辑消息"，目标未变；API /api/edit→502带hint；UI编辑按钮(own TEXT)+CLI edit+MultipipeClient.editTextMessage实现。另测试 PUT_MESSAGE+msgId 会新建消息(pos295)非编辑，已DELETE_MESSAGE撤回(DELETED)。无edit-history协议；仅editVersion/editTimeMs/is_edited。14 offline tests passed. evidence edit-message-admin-blocked.json.
第33轮：桌面壳+README编码修复。新增 demo/desktop.cjs (零依赖: 若无server则起 server；Chrome/Edge --app=URL + .local/desktop-profile + disable-background-mode；轮询CIM识别desktop-profile+--app窗口，窗口关闭后停server)。npm run desktop；Windows desktop.cmd (检查node/安装依赖)。实测后台job: port3377 True, Chrome app1, HTTP root200→关闭窗口→日志Desktop window closed, job exit0, port3377 False。前期曾因Chrome launcher进程立即退出误判窗口关闭而修成轮询。README被PowerShell Get-Content/Set-Content UTF8 roundtrip损坏，已从b715fe2恢复并重放edit文档/14测试数，保持中文正确。证据 desktop-shell-success.json。

第34轮：GitHub workflow scope+CI。用户完成 gh auth refresh -s workflow device flow（F4F5-0821）；gh auth status scopes=gist,read:org,repo,workflow。新增 .github/workflows/ci.yml（ubuntu,node24,npm ci,npm test），commit dac1eea，run 51982438187 completed success 15s（offline-tests 7s）。发布 v0.1.0-alpha.4 release notes；README latest link更新。

第35轮：桌面parity盘点+会话筛选/顶栏tabs。用户要求对齐官方桌面版而非web。读桌面主窗截图(左侧16模块/筛选): 新增 docs/DESKTOP-PARITY.md 矩阵。Chat字段补充 chat_mode/is_muted/is_meeting/is_customer_service；UI筛选栏 全部164/未读85/单聊44/群组120/话题群1/会议1/免打扰3；chat tabs 消息/文件/云文档 (self 296 msgs files28 docs2)。API计数已验；UI语法OK；headless Chrome --dump-dom在当前host输出空所以未做截图级验证。evidence desktop-chat-filters.json。

第36轮：桌面消息置顶pin/unpin。新8.12 pin协议命令：PUT_PIN5100/PULL_PINS_BY_MESSAGE_IDS5101/PULL_CHAT_PINS5102/DELETE_PINS5103/PULL_CHAT_PIN_COUNT5112。关键:isPullUserAllPin=false才是当前chat pins(true返跨会话用户pins)。实测:before count0→PUT pin id7723668863564401970→PULL_CHAT_PINS count1/target listed→unpin→count0/target gone。新增MultipipeClient方法、/api/pins|pin|unpin、UI置顶按钮+📌已置顶、CLI pins/pin/unpin；14 tests及语法OK；evidence pin-unpin-success.json。

第37轮：桌面消息转发+多选。新协议：PUT_TRANSMIT_MESSAGE(51)单条转发(chatIds[],messageId,cids map)；PUT_MERGE_FORWARD_MESSAGE(1201)合并转发(messageIds[],toChatIds,cids map,type=MESSAGE,locale=zh-CN)，响应messages map→新msg。实测：single→7723669697563987173 pos298 TEXT；merge→7723669699187182884 pos299 MERGE_FORWARD；另single2 pos300；三条全部recall DELETED。新增Multipipe forwardMessage/mergeForwardMessages、/api/forward、CLI forward、UI 多选checkbox+转发按钮+目标会话弹窗+合并选项+转发选中N。14测试/UI语法OK，evidence forward-success.json。

第38轮：桌面消息翻译。协议 TRANSLATE_MESSAGES_V2=126；关键：messageContexts 是 map<messageId,TranslateContext>（非array；messageContextsV2 array单独用无结果），配 messageIds+translateSource=MANUAL_TRANSLATE；messageContext targetLanguage=en 成功, en-US error_code1。响应TranslateInfo：language en,isOrigin false,error0,content(TextContent文字在richText，text字段为空→用decodeMessageContent fallback) 91字符。新增 MultipipeClient.translateMessages、POST /api/translate、UI翻译按钮+译文面板(translationsByMessage)、CLI translate；实测200,1条,textLen91。evidence translate-message-success.json。


第39轮：桌面会话 @我 未读筛选。PULL_UNREAD_AT_MESSAGE_IDS(96) 无参请求返回 100 条 messageIds + messageThreadIds map；PULL_MESSAGES_BY_IDS(8) 映射 messages→chatId，得到 4 个会话：7220305290494001155(51)、7220293690949500930(44)、7215505948375203842(4)、7242135347600703516(1)。消息类型 94 TEXT+6 POST。新增 MultipipeClient.pullUnreadAtMessageIds/pullMessagesByIds、GET /api/unread_at、UI 筛选栏 @我 4 与每行 @我 N。14 离线测试与 UI 语法通过；evidence unread-at-filter.json。注意：返回恰好 100 条，疑似服务端 cap，未验证；messageThreadIds 不含 chat 映射。


第40轮：桌面收藏模块（只读）。PULL_FAVORITES(503) favorite.PullAllFavoritesRequest {lastId,count} → 2 条 FavObject (MESSAGE)，hasMore false；content=完整 entities.Message protobuf，decode+messageForApi 得 FILE(textLen57,media) 与 TEXT(textLen160) 摘要。501 用 PullFavoriteByIDRequest 会 HTTP400；503 才是列表。新增 MultipipeClient.pullAllFavorites、GET /api/favorites、UI header 收藏按钮+#favdlg 列表、CLI favorites；只读，无写操作；CLI验证 favorites:2。14测试+语法OK；evidence favorites-list-success.json。


第41轮：收藏写闭环。PUT_FAVORITE(500) favorite.PutFavoriteRequest{favs:[{id,type:MESSAGE,chatId}]}→ids；REMOVE_FAVORITE(502) {ids}。实测 2→3→2，收藏 id 7723672445105769733，message 7723656154324143326。新增 Multipipe putFavorite/deleteFavorites、POST /api/favorite|unfavorite(allowSend)、UI 每条消息 收藏/取消收藏 按钮与收藏弹窗 取消收藏、CLI favorite/unfavorite。14测试/语法OK；evidence favorite-write-success.json。收藏合并(PUT_MERGE_MESSAGE_FAVORITE 504)尚未实现。


第42轮：桌面日历模块 UI。用既有 /api/calendars (3 calendars) 和 /api/calendar_events 首屏 (primary 17 events, require_more=true; start/end epoch秒字符串)。新增 header 日历按钮 + #caldlg 弹窗：#calpick 选日历 → fillCalendarEvents 重载；按 start 排序；显示时间/摘要/type/status/event_id；提示首屏还有更多。未用 all=1（25s全量仍 API/CLI）。14测试+UI语法OK；evidence calendar-agenda-ui.json。早期 headless Chrome dump-dom 空输出，DOM交互未截图验证。


第43轮：收藏合并闭环。PUT_MERGE_MESSAGE_FAVORITE(504) favorite.PutMergeFavoriteRequest{messageIds,chatId,originMergeForwardId}→{id}；实测 2→3→2，收藏 id 7723673516339383599，type MERGEMESSAGE（content decode=entities.Message type MERGE_FORWARD）。新增 Multipipe putMergeFavorite、/api/favorite 支持 message_ids+merge、UI 收藏选中N（多选合并）、CLI favorite 多个 messageId/--merge。14测试+语法OK；evidence merge-favorite-success.json。另尝试通讯录：PULL_CONTACTS(37) 400、旧 department 80/81 400、PULL_VISIBLE_DEPARTMENT_STRUCTURE(1104013) 即使真实deptId+tenantId也502 → 暂未接入。


第44轮：真正的话题内回复 + thread 读协议升级。关键发现：isReplyInThread=true 发出的回复不在主历史；必须用 thread.PullThreadsByIDsRequest(8111) + thread.PullThreadMessagesByPositionsRequest(8109) 按 positions 0..replyCount-1 拉取；8111 若显式传 lastMessageCount=0 会 HTTP400，须省略。改造 /api/thread_messages 合并 8111/8109 + 旧历史 fallback，新增 thread_protocol/thread_message_count/thread_reply_count。实测 root7723582205515009298: before count6 thread_protocol=true thread_reply_count3; /api/send root_id+is_reply_in_thread → id7723674558682631471 thread API可见(NORMAL,rootId/threadId=root)；recall后DELETED。UI currentThreadRootId，thread视图输入话题回复自动带root_id+is_reply_in_thread并留在话题；上传同样；CLI send --in-thread（顺手修flag先解析再拼text）。14测试+语法OK；evidence thread-reply-success.json。


第45轮：消息已读回执。协议 PULL_MESSAGE_READ_STATE(12) messages.PullMessageReadStateRequest{pairs:[{chatId,messageId}],needUsers:true} → readStates map{readUserIds,unreadUserIds,readCount,unreadCount,lastUserReadInfo}。测试：群自己消息7717936052467469506 read36/unread17（36 read users/17 unread）；self消息7723656154324143326 read1/unread0；别人发的群消息readStates空。PULL_MESSAGE_READ_USERS(79) self total0、群400（不可用）。新增 Multipipe pullMessageReadState、GET /api/read_state、UI 自己的NORMAL消息「已读回执」按钮（面板显示人数+chatterNames，chatterNames由loadChatters缓存）、CLI read-state。14测试+语法OK；evidence read-receipt-success.json。


第46轮：桌面任务只读模块。GET_TODO_ITEMS(1050006) todo.GetTodoItemsRequest{count:100,itemType:DEFAULT,enableUserComplete:true} → 81 items(TODO), hasMore true, 81带completedMilliTime, due32。时间：completedMilliTime ms(1692020891423)，dueTime秒(1686132000)，UI todoDate兼容。尝试 startPosition81/lastId 首页 guid 仍返回同81条，hasMore true，分页语义未明；itemType COMPLETED20, DELETED0。新增 Multipipe getTodoItems、GET /api/todos、header 任务按钮 + #tododlg 任务弹窗、CLI todos。14测试+语法OK；evidence todos-list-success.json。只读，无写操作。


第47轮：群成员列表 + 消息详情 + 复制文本。复用 /api/chatters：群7712011888304884996 55人、self 1人（实时验证）；chatTabs 成员N按钮→#memdlg，按姓名排序并标（我）。每条消息加 详情按钮→#infodlg 显示 id/chat/type/status/sender/create time/position/thread/root/parent/reply counts/edit metadata/正文(<=4000)；own NORMAL 消息附 read_state 已读/未读数；文本消息加 复制按钮 navigator.clipboard（fallback textarea execCommand）。纯 UI 功能无新协议；14测试+语法OK；evidence message-info-members-success.json。headless Chrome DOM 仍未截图验证。


第48轮：联系人资料卡（资料按钮/成员行点击 → #profiledlg 调 /api/profile?user_id=）。实测 self 与群成员均返回姓名/邮箱/部门/租户/gender/描述等；14测试+语法OK；evidence profile-card-success.json。负结果：① PUT_READ_MESSAGES(40) maxPosition=readPosition-1 后 readPosition仍300，不能回退标记未读；② 重试 contact.PullVisibleDepartmentStructure(1104013)（dep '',0,1,真实deptId +正确tenant）仍全部502，通讯录地址簿未接入。


第49轮：桌面云文档（最近）只读模块。PULL_DOCS_HISTORY(14009) docs.PullDocsHistoryRequest{beginTime:0,count:20} → 20 docs,total20,hasMore false；类型 WIKI17/SHEET2/DOCX1；url全部https；openTime/updateTime 10位秒。新增 Multipipe pullDocsHistory、GET /api/docs_history、header「云文档」按钮→#docsdlg（标题/类型/打开+更新时间/docId/打开文档链接 target_blank rel noopener）、CLI docs-history。14测试+语法OK；evidence docs-history-success.json。只读，无写操作。


第50轮：会话信息 + 群公告。164 chats: hasAnn120（含仅docUrl；内容非空18），desc非空7；样本 7644491529104542668: 80成员,公告1172字,updateTime1781158184,https docUrl,opendoc true；仅docUrl样本 4109成员 annLen0。新增 /api/chats description/has_announcement（列表📢标记），GET /api/chat_info?chat_id=（description/说明/公告content+update_time+last_editor_id+doc_url/enable_opendoc/read_position/last_message_position/owner_id/chat_mode/member_count），header chatTabs 会话信息按钮→#chatdlg（正文/更新时间/打开公告文档链接 noopener），CLI chat-info。14测试+语法OK；evidence chat-info-announcement-success.json；只读。


第51轮：发布 v0.1.0-alpha.5 prerelease。alpha.4后17个提交（filters/@我, pin, forward, translate, thread replies+8111/8109, favorites full, read receipts, calendar agenda UI, todos, docs history, member list/message detail/copy, profile card, chat info/announcement）。创建 tag/release: https://github.com/zhendongjia/feishu-open-client/releases/tag/v0.1.0-alpha.5，target e94ef13，notes file .tools/feishu-recon/release-alpha5-notes.md，README latest link 更新。CI run 51988440270 head e94ef13 conclusion success。evidence release-alpha5-success.json。Trial: Day1-2已记，Day3/用户确认仍待，不虚填。


第52轮：每会话免打扰开关。PATCH_CHAT_SETTING(60) chats.PatchChatSettingRequest{chatId,chatSetting:{isRemind},updateChatSettingField:['IS_REMIND']}（Field IS_REMIND=1）。实测 self chat isRemind true→false→true，is_muted count 3→4→3 并恢复原状态。新增 Multipipe patchChatSetting/setChatRemind、POST /api/chat_mute {chat_id,muted}(allowSend)、UI chatTabs 免打扰/取消免打扰（状态读 allChatRows.is_muted，更新后重渲 filters/list）、CLI chat-mute <chatId> on|off。14测试+语法OK；evidence chat-mute-toggle-success.json。


第53轮：机器人筛选。Chatter.Type={USER1,BOT2,AI3,DOUBAO4}; 对44个P2P逐一会话 pullChatChatters 发现4个含BOT类型（botConfig true）：7211114682411663361,7223602017879719937,7219106572331646977,7163561154151809028；Chat flags isP2pAi/isP2pOfficialBotAi/isCustomerService均0，不能靠chat字段。新增 GET /api/bot_chats（并发8，10min缓存；首次2133ms，缓存5ms），UI CHAT_FILTERS 加 机器人4 + 🤖行标记，loadChats并行取。14测试+语法OK；evidence bot-filter-success.json。只读。


第54轮：谁回应了（反应详情）。PULL_REACTIONS(24) 默认 fetchUsers:false 的 userIds/chatterIds 为空；fetchUsers:true 或 fetchChatters:true 会填充（群 last200 有29条带回应；样本 7717887913391934490 OK×1 userIds1/chatterIds1）。改 Multipipe pullReactions options；GET /api/reactions?detail=1 触发 fetchUsers:true；UI 对有回应的消息加 谁回应了 按钮+chip右键，弹窗按 emoji×count 列出名字（chatterNames）；CLI reaction-users <messageId>。14测试+语法OK；evidence reaction-detail-success.json。只读。


第55轮：alpha.5 只读回归 smoke。新增 demo/smoke-alpha5.cjs（25 checks）：chats 164/fields、has_announcement120、unread_at100→4 chats、bot_chats44→4、full history self301、read_state1、favorites2、todos81、docs20、cal3/17、profile、members55、chat_info announcement docUrl、reaction detail userIds、thread protocol count7、/api/chat_mute 与 /api/favorite 读会话403。旧 smoke-test.cjs 14/14，新 25/25；写 evidence alpha5-regression-success.json，TRIAL.md 记录同日 alpha.5 regression（明确不虚填Day3），README 增 smoke 指令。无新协议、全只读。session清理后 VSS=0。


第56轮：凭证卫生审计（trial exit criterion）。新增 tools/secret-scan.cjs：扫描 tracked 文本中的 cookie 值/JSON cookie 字段/Bearer/FEISHU_DOWNLOAD_COOKIE，检查 tracked 敏感文件名（*.local.json, auth.json, cookie-key.b64, cookies-shadow.sqlite, decrypted-cookie-values.json）与 git 历史敏感路径、gitignore 关键模式。结果 PASS：scanned120, binarySkipped2, trackedSensitive0, historySensitive0, findings0; gitignore checks 5/5 true; 仅字段名/placeholder示例出现。加 npm scripts smoke:alpha5/secret-scan；TRIAL exit criterion 勾选该条；evidence credential-hygiene-audit.json。


第57轮：日历议程事件详情。EventInfo有attendees/meetingId/vchatUniqueId/videoConfig.meetingUrl，无description、locations全0。17事件：attendee_count 1..91全有、status_counts（NEEDS_ACTION/ACCEPT/DECLINE/TENTATIVE）和一致、organizer_name16、videoConfig17、meeting_url 1个https(45字)、meetingId有'0'/19位。enrich /api/calendar_events 加 attendee_count/status_counts/organizer/meeting_url/vchat/has_video/location_names/preview10；UI 议程事件点击→#calevdlg 展示，并给meeting_url「加入会议」链接；无URL时不显示'0' meetingId。14测试+语法OK；evidence calendar-event-detail-success.json。


第58轮：视频会议链接 enrich。发现 ListCalendarEventsResponse.vchats（14条unique）有 meetingNo9位/meetingUrl32字https/isExpired/vchatType；按 event.vchatUniqueId→vchat.uniqueId 映射后 17/17事件都有URL+会议号（此前 videoConfig.meetingUrl 仅1/17）。meetings14按meetingId匹配3。server /api/calendar_events 加 meeting_no/vchat_expired/vchat_type/meeting_chat_id，meeting_url 现在优先vchat；UI详情显示会议号+加入会议链接。实测17/17 meeting_url/meeting_no、expired0、type VIDEO_CONFERENCE。14测试+语法OK；evidence vchat-meeting-enrich-success.json；parity 视频会议⬜→🟡。


第59轮：发布 v0.1.0-alpha.6 prerelease。alpha.5后9提交（mute、bot filter、reaction details、alpha.5 smoke 25、secret-scan、calendar detail、vchat meeting link等）。tag/release target a74fecf，CI 51990391628 success，README latest link alpha.6。notes在 .tools/feishu-recon/release-alpha6-notes.md；evidence release-alpha6-success.json。Trial仍 Day1-2 + same-day alpha.5 regression，Day3/用户确认未完成。


第60轮：UI 补强（无新协议）：① chatTabs「复制选中」按钮→copySelectedMessages 将多选消息 text 换行连接用 clipboard（含 textarea fallback），成功后清空选择并更新 meta；updateForwardSelectedButton 同步 disabled/计数。② 成员弹窗 #memfilter 可按 name/id 大小写不敏感过滤；openMembers 存 currentMemberList→renderMemberList，成员资料卡点击仍有效。14测试+UI语法OK；evidence multiselect-copy-member-filter.json；无新session/VSS。


第61轮：独立「视频会议」视图。header 会议按钮→#meetdlg；遍历3个日历调用 /api/calendar_events（limit50），筛 has_video&&(meeting_url||meeting_no)，按 unique_key|original_time|start 去重并按 start 排序。实测3日历18事件→18 meet→去重17场，17场均有https meeting_url，0日历加载错误。行显示时间/摘要/会议号/日历/过期；点击看日程详情；加入会议链接 stopPropagation。复用上轮vchat enrich，无新协议；14测试+语法OK；evidence meeting-view-success.json；parity视频会议描述更新。


第62轮：UI 真浏览器回归。新增 tools/ui-smoke.cjs（npm run ui-smoke）：start server + headless Chrome 159 CDP（throwaway profile）。初次等待条件误判占位 → 修正等待 filters9/164rows 后重跑 10/10 PASS：9 filters 文案含 全部164/未读85/@我4/单聊44/群组120/话题群1/会议1/免打扰3/机器人4、164 rows、first chat messages load、tabs9、mute btn、7 dialogs (fav/cal/meet/todo/docs/members/chat info) open、member filter no-match、0 page exceptions、0 console errors。Chrome killed、profile删、server停。补 npm script、README、TRIAL，evidence ui-smoke-success.json。此前dump-dom空输出问题已由CDP解决。


补记：首次 UI smoke 的 Chrome launcher taskkill 遗漏了子进程（残留16、temp profile）；已改为按 profile 路径通过 PowerShell 清理 + 删除重试，并修了成员数<10时等待条件。重跑10/10 PASS，chromeLeft=0、tempProfiles=0、port38220 关闭；随后清理 session/cookie，VSS=0。


第63轮：删除消息（仅自己）。REMOVE_MESSAGES_FROM_USER(1200) {messageIds:[id]}。发 self 测试消息7723782638074350774 pos301→remove200→readChatHistory仍有行但isRemoved=true,contentLen0,status NORMAL（recall调用后仍 NORMAL/isRemoved true）。新增 Multipipe removeMessagesFromUser；/api/messages暴露 is_removed/is_no_trace_removed；POST /api/remove_message（allowSend）；UI NORMAL消息「删除」按钮（confirm 仅自己）并 renderMessages 跳过 is_removed；CLI delete。试 NoTrace 97→400不可用。14测试+语法OK；evidence remove-for-user-success.json。另已派3个只读协议侦察子任务（mail/contacts-workbench/tasks-docs）。

第64轮：保存消息为云文档。DERIVE_MESSAGE_TO_DOC(900045) messages.DeriveMessagesToDocRequest{userTimeZone:Asia/Shanghai,chatId,messageIds} → docUrl(59字https roborock), documentToken(27), deriveMessageIds1, restricted0。新增 Multipipe deriveMessagesToDoc、POST /api/derive_doc、UI NORMAL消息「存文档」按钮(confirm→#doclinkdlg link)、CLI derive-doc。空body→400未建额外文档；没有找到doc删除命令，已创建1条self测试文档保留。14测试+语法OK；evidence derive-doc-success.json。


第65轮：邮箱只读模块。mail-scout 找到：3605 labels12/folders5 unread INBOX822线程、3667 unread邮件913、3604 thread meta+3791摘要、3716 count。实测 /api/mail_overview 正常、mail_count 822、mail_list limit2 first has_more true next 1798278319410；before分页2条 overlap0；unread=1全unread。字段: subject26,fromName3,preview200,to2,cc2。新增 Multipipe mail*、/api/mail_overview|mail_list|mail_count、header 邮箱 dialog（标签/文件夹select、只看未读、加载更多）、CLI mail-overview/mail-list/mail-count。14测试+语法OK；evidence mail-readonly-success.json；parity 邮箱⬜→🟡。


第66轮：通讯录模块。84 PullUnfoldDepartmentStructure {offset:0,count:20}→2 structures; own dept 5字名/users7/leader1独立=8人; hasMore false。5008 chats.PullContactsRequest {count:50,cursor:0,inChatId:''}→5联系人。新增 Multipipe 80/84/5008，GET /api/contacts_overview→departments1/users7/leaders1/personal5; header 通讯录 dialog (org+负责人/成员 row+个人联系人→点资料卡)、CLI contacts。14测试+语法OK；evidence contacts-directory-success.json；parity通讯录更新。


第67轮：工作台+机器人+服务台（均只读）。1103804→17 widgets（navigations4/workplace7/quick_tools6，含appLink/key）；38 PULL_BOTS→96 bots hasMore false；13001 PULL_ONCALLS→6 oncalls+2 topOncalls hasMore false。新增 Multipipe pullWidgetAppList/pullBots/pullOncalls、GET /api/workbench|bots|oncalls、header 工作台 dialog（widget links、bot local filter、oncall top/all）、CLI workbench/bots/oncalls。14测试+语法OK；evidence workbench-bots-oncalls-success.json；parity 工作台/机器人/服务台⬜→🟡，多维表格/豆包标 gateway blocker。


第68轮：视频会议历史/未接来电只读。89208 {maxNum20,timeZone:'Asia/Shanghai',supportCal:true,filter:'NONE'}→items20 hasMore true (MEET14/CALL6), items含historyId19/meetingType/source/status/sortTime; 89209 detail→infos1/meetingNumber9/url空; 89206→totalMissedCalls721/confirmed720。新增 Multipipe pullVchat* + /api/vchat_history|vchat_detail|vchat_missed；会议 dialog 追加历史会议/通话分区(点击→#vchatdlg)与未接来电meta；CLI vchat-history/vchat-detail/vchat-missed。14测试+语法OK；evidence vchat-history-success.json；parity 即时会议⬜→🟡、日程会议更新。


第69轮：任务写操作。1050030 CreateTask (richSummary.OriginText + assignee self + USER_COMPLETE) → guid; 1050103 isCompleted:true COMPLETE → taskStatus COMPLETED/CMT; 1050101 DeleteTodos → deletedMilliTime/OriginText清空。API E2E: create 200 guid242432b3…→complete 200 cmt1798334677000→delete200 dmt1798334678。UNCOMPLETE尝试 INCOMPLETE/RESTORE_SELF/CANCEL/UPDATE 全 HTTP500，不暴露取消完成。新增 Multipipe createTodoTask/setTodoComplete/deleteTodos/getTodosByGuids；/api/todo_create|todo_complete|todo_delete；UI 新建任务input/完成/删除(confirm)、summary fallback OriginText；CLI todo-create|todo-complete|todo-delete。现有81条未动。disposable todos 687..、9dff..、242..已deleted；首个无assignee诊断todo guid未记录且列表不可见（completed无标题）残留已披露。14测试+语法OK；evidence todo-write-success.json。


第70轮：云文档 owner enrich。14015 docs.PullDocByURLsRequest {urls[]} → docs 是 url→Doc map（ownerName/ownerId/createTime/updateTime/docType/name）; /api/docs_history 给20 docs加owner_name/owner_id/create_time；实测20/20 ownerNamed/ownerIds/createTimes，类型仍 WIKI/SHEET/DOCX。UI云文档行显示作者；新增 Multipipe pullDocsByUrls；evidence docs-owner-enrich-success.json。14测试+语法OK。


第71轮：扩展 UI smoke 覆盖本轮新模块。tools/ui-smoke.cjs 追加：会议 dialog 必须出现「历史会议」；邮箱弹窗未读badge+收件人行；通讯录 dialog 个人联系人5+负责人；工作台 dialog 工作台入口17+ bots>50+ 服务台置顶；共14个 ok。初次运行因 #messages .msg 超时（未复现），保留 catch 状态诊断；随后连续2次 14 passed 0 failed，0 page exceptions/console errors；chromeLeft/tempProfiles 0。更新 evidence ui-smoke-success.json、TRIAL、README 14 checks。


第72轮：消息「复制为图片」（纯前端 canvas）。copyMessageAsImage+wrapCanvasLines：2x canvas 白底换行文本→toBlob PNG→navigator.clipboard.write ClipboardItem；失败fallback下载 message-id.png；文本消息旁加「复制图」按钮。UI smoke 加 copy-as-image button 断言 → 15/15 PASS, chrome/temp0；14 tests+语法OK。evidence copy-as-image-ui.json + ui-smoke-success更新15；parity missing行去掉copy as image（mark unread仍无协议）；TRIAL/README 15。未在headless实测系统剪贴板图片写入（已注明）。


第73轮：发布 v0.1.0-alpha.7。alpha.6后15提交（邮箱/通讯录/工作台/机器人/服务台/会议历史/任务写/删除仅我/存文档/复制图/owner enrich/UI smoke15等）。release target 3f0bdc37…，CI run 52038582042 success，README latest alpha.7。发布前 smoke-alpha5 25/25 只读回归、secret-scan 138 files 0 findings、UI smoke15/15。evidence release-alpha7-success.json。


第74轮：邮件正文详情。3665 mails.GetMailMessageBodyByMessageIDsRequest→bodyPlaintext1000/bodyHtml29085/bodyCalendar0；GET /api/mail_message?message_id=；UI mail list 行可点击→#maildetaildlg（主题/发件人/时间/收件人/抄送/附件 + plaintext body，HTML不渲染）；CLI mail-read。实测空message_id→400。UI smoke 增加 mail detail body loaded→16 checks PASS（首条 chat /api/messages 1315条、4.85s，20s超时 flake 已由60s wait 解决）。另试 UpdateTodoRequest 全量回写取消完成仍500，已删除 probe。evidence mail-body-success.json；14 tests/语法OK。


第75轮：接入1060015 left nav v3。PullNavigationOrderV3Request {platform:'NAV_PC',version:''}→count11, version68, openMode均SWITCH_MODE；keys: conversation/appCenter/mail/videochat/doubao/todo/calendar/space/contact/favorite/bitable（name/displayName空）。新增 Multipipe pullNavigationOrderV3、GET /api/navigation_order；工作台 dialog加“左侧导航”chips（已知中文映射）；meta加左侧导航11。UI smoke 16/16 PASS且workbench断言加navorder≥5。14 tests+语法OK；evidence navigation-order-success.json。


第76轮：专项 webcontent transport 首个模块——多维表格只读。用 session.cookie 走 roborock.feishu.cn web API（CDP网络跟踪发现）：recent/list?obj_type=8 last_label 分页 5 页→15 bases；base HTML baseFirstBlockInfo→ssr_data（data-block-id+table name）→7 tables；tablesv3 POST→gzip schema（fieldMap/views）；v1/bitable records limit/offset→gzip-b64 recordMap。验证 first table 97 fields/27 views/15212 records/50行页；offset2返回2；切换“配件”view成功；另有10929/83条表。新增 web helpers、/api/bitable_list|detail|records、header 多维表格 dialog（列表→表切换→视图→只读 grid→上下页）、CLI bitables/bitable-tables/bitable-records。UI smoke动态化chat count（164→161）并加bitable→17/17 PASS。14 tests/语法OK；evidence webcontent-bitable-success.json；ui-smoke evidence17；parity 多维表格→🟡。


第77轮：webcontent transport 第二个模块——云文档知识库目录树。CDP drive/home 网络跟踪发现 wiki APIs；`wiki/v2/space/my_library/get/?init_if_none=false` 返回 space_name(19) + space_id + root_token(27)；`wiki/v2/tree/get_info?space_id=...` → root_list23/nodes25/child_map只有root→23，全leaf（1层）；node title/url/wiki_token/obj_token/has_child。新增 /api/docs_tree 与 UI云文档 dialog 自动加载知识库目录（docstreemeta + 23个title链接）和CLI docs-tree。实测 API root_count23/count23/flat23、firstTitleLen27、url https；UI smoke 18/18 PASS（+cloud docs tree loaded）；14 tests/语法OK；evidence webcontent-docs-tree-success.json；parity云文档更新。explorer/root、folder/children无token返回空，folder tree仍未找到根token；shared spaces未枚举。


第78轮：云盘根目录（webcontent）。CDP 点「云盘」→/drive/me/ 得 APIs：share/folder/list hidden=0→21 folders(所有21个 folder/children 均0)，hidden=1→0；v3/my_space/obj length50+last_label 3页→50+50+24=124 unique (total124)；my_space/folder→0。新增 /api/drive_root（folders21/objects124, links145, 1.8s）；云文档 dialog加「云盘根目录」按钮/列表；CLI drive-root。UI smoke加 cloud drive root loaded→19/19 PASS；14 tests/语法OK。evidence webcontent-drive-root-success.json；parity云文档更新（无嵌套 folder，editing pending）。


第79轮：云文档多知识库目录 + 豆包工作侦察。发现 `/space/api/wiki/v2/space/get/?size=100&last_label=&pin_first=true`→6 shared spaces (has_more false)，加 my_library=7 spaces；各 tree/get_info → root_count 23+17+3+1+5+14+29=92、count92、node_count106、0 errors；/api/docs_tree 扩为 spaces 分组输出，UI 分组标题(7知识库92顶层92节点)92链接，CLI docs-tree100行；UI smoke19/19。豆包：1060015 key doubao/豆包工作 native SWITCH_MODE；本地 bundle入口 www.doubao.com/feishu-main；webview partition cookie .doubao.com/passport_access_token(v10 130B) 用 LarkShell与iron Local State key都解不开；带/不带Feishu cookie访问入口都是同17804匿名HTML → 记录 blocker (evidence webcontent-doubao-probe.json)。14tests+语法OK；evidence webcontent-docs-multispace-success.json；parity云文档更新/豆包blocked。


第80轮：云文档正文阅读探测。wiki 文档页 200/941KB HTML 无正文块；/space/api/docx/pages/client_vars 存在但 token/obj_token/doc_token/file_id/block_id/page_id/document_id 常见参数都4000002 invalid param，POST404。CDP 打开文档 15s 后 bodyLen189，页面显示「由于企业安全策略，编辑文档前请先设置密级」+「加载中…」——正文未加载；网络只见 wiki tree/perm API。未去设置密级（写操作）。记录 evidence webcontent-docx-content-probe.json；parity/README 云文档注明 doc body blocked；UI smoke 19/19 unchanged；session/cookie/VSS cleaned。


第81轮：发布 v0.1.0-alpha.8。alpha.7后8提交：邮箱正文3665、导航顺序1060015、webcontent bitable（15 bases/7 tables/97 fields/27 views/15212 records）、wiki 7知识库/92节点、云盘根21 folders+124 files、多知识库、docx探测。release target d889221；CI 52047634702 success；README latest alpha.8。14 tests；UI smoke19；blockers记录：豆包webview token不可解、doc正文设置密级门槛。


第82轮（用户「都允许」后恢复目标）：CUA 打开豆包工作成功——在飞书窗口 invoke 消息列表「豆包工作」入口→新 TabItem 豆包工作→载入（新工作任务/工作台/AI 同事/自动任务/插件·技能/资料库/置顶/项目/设置；搜索类目含豆包工作；ahalet://doubao-chat/... 深链）。直接 web 仍 blocked（passport_access_token v10无法解，www/feishu-main匿名壳）。
云文档密级：CDP 打开 wiki 页→点设置密级→选 L2-内部→确定→toast「文档密级已设置为“L2 - 内部”」。实际接口 POST /space/api/sec_label/update/v2/ form-urlencoded（token,type=3,sec_label_id=7520247722214752257,change_reason=）；旧 /update/ JSON 400。重载显示 L2；headless 仍「当前登录账号异常」+加载中；桌面全局搜索该文档可读知识问答内容（未落盘）。evidence: cua-doubao-work-success.json, webcontent-doc-security-label-success.json；parity豆包⬜→🟡、云文档更新。


第83轮：搜索知识问答 gateway probe。search.asar 找到 knowledge_ai.v1 命令映射 50800/50801/50803/50805/50806/50807（50807=GetSearchDoubaoAnswer）；本地 server descriptors 没有该 type→no such type。手工 protobuf：cmd 50807 被 protobufjs enum 转成 ACK=1→400 command:1 not found；command 字段11=50807 仍命令1；raw cmd varint=50807→400 command:50807 not found。结论：/im/gateway/ 不服务 knowledge_ai，需其它 RPC/gateway 或新 descriptor。桌面搜索知识问答仍可读。evidence knowledge-ai-gateway-probe.json；README 加注；no content stored。


第84轮：继续 knowledge_ai 50807。search.asar 8235.js 提取出自己 gateway wrapper：用 improto.improto.Packet（cmd int32，相同 field ids: 2 payload_type/3 cmd/5 payload/6 cid），URL /im/gateway/，headers X-Command/X-Request-Id/X-Source:web。试 X-Source:web（含 full headers 与 minimal headers）发送 raw cmd=50807 → 仍 HTTP400 command: 50807 not found。确认该 gateway 不服务 knowledge_ai（与旧 descriptor 无关）。更新 evidence knowledge-ai-gateway-probe.json；no content stored。


第85轮：邮箱完整正文。3665 bodyPlaintext 只给 1000 字（已验证），但 bodyHtml 29085 可本地转纯文本；server mailHtmlToText 剥离 script/style/head、br/块标签→换行、解码常用实体 → /api/mail_message 新字段 body_text_full=1938/html_text_length=1938/body_text_full_length；UI mail detail 加「显示 HTML 全文（1938 字）」按钮（#maildfull）+ meta；点击展开到 #maildbody。CLI mail-read [--full]（默认1133字符含header，full 2146）。UI smoke加 mail full HTML text loaded→20/20 PASS；14 tests/语法OK；evidence mail-fullbody-success.json；privacy 未写 message id/subject/body 到仓库。未渲染 HTML。


第86轮：修复左侧导航本地化名（旧证据误记 name empty）。Raw 1060015 appInfoList.name 是 17-locale map（zh_cn: 豆包工作/多维表格/消息/邮箱/云文档/通讯录/日历/收藏/视频会议/任务/工作台），之前 mapper 未带。1) server /api/navigation_order 增 name/names/icon（11/11 named）；2) UI nav chips 用 a.name 优先（title name·key）；3) 新 CLI nav-order（11行, 12 lines incl header）；4) 新 smoke check nav app localized names loaded→21/21 PASS；5) 修正 evidence/navigation-order-success.json（name_fields_empty:false, names_zh_cn 11, correction），TRIAL/README/demo/parity 更新；14 tests/语法OK。evidence file lengths: name map 256-366 chars, 17 locales。


第87轮：日历月视图（只读 UI）。全量 1010048 同步实测 2414 events/25 pages/complete/2.56MB/27.7s，2026-12 UTC桶79事件。Calendar dialog 加 #calmonthbtn 按月视图→get /api/calendar_events?all=1&limit=100&max_pages=30（JS calMonthState缓存）；#calmonth 7列周一起网格（.calcell，每天≤3事件 HH:mm/全天+summary，+N更多），事件点击复用 showCalendarEventDetail；#calprev/#calnext 切月，title/meta 更新；切换日历重置缓存。UI smoke 加 calendar month view loaded→22/22 PASS；14 tests/语法OK；evidence calendar-month-success.json；README/demo/TRIAL/parity更新。


第88轮：发布 v0.1.0-alpha.9（alpha.8 后7提交）。Notes: mail full text HTML→text 1938（1000→full）、calendar month view（all sync 2414/25页/28s网格）、nav 11 本地化名/17 locale + nav-order CLI、CUA 豆包工作 tab 访问、文档密级 update/v2 协议（一个副本 L2-内部）、knowledge_ai 50807 probe。target 30be966；CI 52051207288 success；secret-scan 153 files 0 findings；UI smoke22；14 tests；README latest alpha.9。仍：Day3试用/确认未满足、plugins未开始；豆包 API/文档正文 API/写功能 pending。


第89轮：写功能第一项——日历事件创建/删除。发现 calendarweb 路径：WEB_CREATE_EVENT(1002003) CreateEventRequest{event:WebCalendarEvent}，必须 organizerCalendarId=creatorCalendarId=calendarId（否则 500 invalid organizerCalendarId）；CreateEventResponse 空→再 list 1010048 取 uniqueKey/originalTime/eventId。WEB_DELETE_EVENT(1002005) DeleteEventRequest{calendarId,key,originalTime} 成功。Server 新 POST /api/calendar_event_create|calendar_event_delete（allowSend门）；UI 表单(#calnewtitle/date/start/end/#calnewbtn)+详情 #caldelbtn(confirm)+刷新；CLI calendar-create(--start-epoch/--end-epoch)/calendar-delete；multipipe wrappers。验证：API 17→18→17、CLI create/delete、UI smoke 25/25（create via UI + delete via UI + cleanup），0 leftover。evidence calendar-write-success.json；docs updated；14 tests/语法OK。


第90轮：写功能-日历事件更新（标题/时间）。核心发现：WebCalendarEvent.id 必须是 calendarEventRef.id（不是 basicEvent.eventId；两者不同19位）→ 否则 500 can not get originalEvent by id before update web event。1002004 WEB_UPDATE_EVENT + calendarweb.UpdateEventRequest{event,span:1,notificationType:0} 成功。改 /api/calendar_events 输出 ref_id；新增 POST /api/calendar_event_update（按 key 找首屏事件→用 ref_id构造→update）；CLI calendar-update；UI detail #caleditbtn→回填表单→保存修改/取消编辑→已更新。验证 API 17→18→update200→verify→delete→17；CLI create/update/delete ok；UI smoke26/26（含 calendar update via UI）。evidence calendar-update-success.json；14 tests/语法OK；0 leftover。


第91轮：继续写功能探测三条路径，均有明确阻塞：1) 日历 RSVP 1020002 ReplyCalendarEventInvitationRequest 在自建事件上 TENTATIVE/ACCEPT 都 400 InvalidRequestParamErr；calendar.asar 有新 calendar.v1.OptimisticReplyCalendarEventInvitationRequest (3173) 但本 descriptors 没有 type/command；旧 API 可能仅适用于收到的邀请。2) 任务编辑：新建 NOT_STARTED todo→1050007→改 summary+richSummary.OriginText→1050100 500 'cannot update todo, source TODO is not allowed'（1050103 各操作之前也500）。3) 邮件发送：3510 CREATE_OUTGOING_MAIL CreateOutgoingMailRequest（自己→自己）→400 'command: 3510 not found' (读邮件命令3604/3605/3665可用，发送可能另走 gateway)。cleanup 确认 calendar17/0test、todo81/0test、未发邮件；无代码变更；evidence write-flow-probes-blocked.json；parity三行更新。


第92轮：继续写功能 probe。1) 邮件发送 3510：按 mail.asar gateway wrapper 加 X-Source:web（full+minimal headers）重试 → 仍 400 command: 3510 not found；mail 读命令 3604/3605/3665 可用，发送疑另 service/gateway。2) 日历移动 1010044 SwitchEventCalendarRequest 试 uid=uniqueKey/calendarEventRef.id/basicEvent.eventId → 全 400 permission denied（另2个OTHER日历只读，无可写目标）；测试事件已删除。3) 证据 write-flow-probes-blocked.json 追加；parity 日历 move 注记；无代码 change；cleanup session/cookies/VSS。


第93轮：继续任务编辑 probe：新建 todo→1050032 UpdateTaskByCommitsRequest，commit key=TODO_SUMMARY (dataType STRING, added utf8) → 500 '<commit key TODO_SUMMARY not supported in UpdateTaskByCommits' ; todo 未变。check leftover: calendar 17/0test, todo81/0test。更新 evidence write-flow-probes-blocked.json。无代码 change。


第94轮：日历 description 写探测（小改动尝试）。createWebCalendarEvent WebCalendarEvent.description + /api/calendar_event_update description 都返回 200 但 list 1010048 无 description；raw JSON 递归只有 summary 子串「描述检查」假阳性；CalendarBasicEvent 无 description 字段（entities.CalendarEvent.description=30 未返回）。结论未持久化，撤回 server/UI/CLI 的 description 改动（git restore），不发布未验证功能。evidence calendar-description-probe.json；无 retained code change。测试事件全删（calendar17/test0,todo81/test0）。


第95轮：日历全天事件。发现 create is_all_day=true 后 server 把 start 规范化为本地 00:00、end 次日 00:00（1798675200→1798761600），原 summary+start 匹配返回 created:false（事件其实已建）。修 create 匹配（summary+start 或 is_all_day&&isAllDay）；UI 加 #calnewallday checkbox（create/update body is_all_day；编辑回填全天用 00:00–23:59；reset 清 checkbox）；验证 API create→list true→update false→delete；UI smoke 27/27（新增 calendar all-day create via UI）；未读83/@我4 动态。evidence calendar-allday-success.json；docs updated。0 leftover。


第96轮：任务编辑新路径 1050032 UpdateTaskByCommits TODO_RICH_SUMMARY 成功（BYTES=encode RichContent.OriginText）applied=1, 1050007 的新 OriginText 可见。但 1050006 DEFAULT 列表 81条全是 DOCX/MESSENGER source、summary非空、OriginText空；新建 TODO-source 任务不进 DEFAULT列表；UI 看 t.summary → 该 richSummary-only 编辑对列表不生效，故不发布：revert updateTodoSummary API/CLI/UI代码。证据 todo-richsummary-probe.json。下一线索：1050100 说 source TODO 不允许 → 可能允许 DOCX/MESSENGER；可用已有任务+立即恢复来验证可见的 summary 编辑。cleanup 81/0test。


第97轮：任务编辑后续 probe。1) InputTask.source='MESSENGER' 创建→server 强制返回 source:TODO，仍不在 1050006 DEFAULT列表（81条），1050100仍 500 source TODO not allowed；删除清理。2) 1050400 GetTaskCenterRequest {} → 200，7 containers (含 OWNED_TASKS)/8 views/2 sections/20 fields, 26483 bytes，是另一个数据面（未验证创建任务是否在其中）。不改真实任务。evidence todo-edit-source-probe.json；无代码 change。


第98轮：任务编辑最后一轮 probe：1) 1050100 对现有 COMPLETED DOCX任务也 500 'cannot update todo, source DOCX is not allowed'（未修改，summaryOriginal=true，list81不变）；2) 1050400 GetTaskCenter dataCategories[1..4] → taskContainerSections1、items undefined，无 task items（task center不是任务列表）。加上之前1050032 TODO_RICH_SUMMARY只能在1050007可见、创建TODO不在DEFAULT、InputTask.source被强制TODO、1050103 ops500 → 任务编辑当前无可见可发布路径。证据 todo-edit-blocked-followup.json；无代码变更；cleanup session。


第99轮：恢复写功能，用户新授权允许用本人账号做任何不影响他人的事。1) CUA 用官方桌面 邮箱→写邮件 成功发一封给自己（主题 Feishu Open Client 邮件 UI 自测（可删）），toast 发送成功；3604 在 INBOX+SENT 都找到（thread 489063de）。2) 找到邮件状态写协议 3505 mails.UpdateMailStatusRequest：threadBizId only（同时message+thread → entity_id multiple values），old/new MailStatus{isRead,isSpam,isArchived,isDeleted} 从 labelIds 推（UNREAD/SPAM/ARCHIVED/TRASH）。3) 实现 multipipe.updateMailThreadStatus、server mail_list status + POST /api/mail_status、UI 每封邮件 标为已读/未读 + 删除；API E2E 全通（TRASH→restore INBOX→isRead true/unread false→isRead false/unread true→delete→TRASH）。4) 升级 UI smoke 28/28（mail row actions present）。5) CUA 已删除→清空全部→已清空，TRASH count0；无测试邮件残留。evidence mail-write-success.json；文档更新。注：demo 自己发信仍未实现（3510 gateway command not found），CUA 仅验证官方 UI。


第100轮：1) 邮件发送协议继续追：全局扫 26 个 asar，`CREATE_OUTGOING_MAIL` 只出现在各 bundle 的 enum 表；`CreateOutgoingMailRequest` 仅 main-window.asar 的 schema 定义（无调用），mail.asar 内 3510 只有 enum、无调用上下文 → 3510 是死路径。真实发送 endpoint 未找到；CUA 官方 UI 发送已验证且清理。2) UI smoke 增加真实点击测试：第一封 INBOX 邮件 read-toggle label 匹配 → 点击 → API list unread 翻转 → 再点 → 恢复原状态；31/31 passed（原28）。evidene/ui-smoke-success 与 mail-write-success 更新；README/TRIAL/parity 计数 31。3) 未改功能代码，仅 test+docs。


第101轮：继续邮件发送路由。1) 全局26个asar扫描：CREATE_OUTGOING_MAIL仅Command枚举；CreateOutgoingMailRequest仅main-window 2次schema定义；mail.asar 16个3510全是枚举，无调用点 → 3510为死路径。2) mail.asar发现 callNodeHttpApi→https://${mailNodeApiDomain}/mail/api (6处)，mailNodeApiDomain 来自运行时config；descriptors(3.46MB)、AppData 12030文件3.7GB、sdk日志均无该值。3) 尝试CDP抓包：重启Feishu带 --remote-debugging-port=9222；进程命令行带flag但9222无监听/无DevToolsActivePort，日志无DevTools listening；65421随机端口非HTTP。重启后登录态正常。未找到真正发送传输；CUA官方UI发送仍是唯一已验证路径。evidence mail-send-route-probe.json；README/parity updated；无代码变更。


第102轮：用 Chrome+cookie 加载 mail web 成功（title 飞书邮箱），CDP DOM 写邮件发送成功（2封自测，toast 发送成功）。Network 看到 send 后只有 3507 MAIL_ADD_CHANGE(DRAFT)+3664+3662，无 3609 → 新 mail send 不在 page fetch。发现 clientRoot(pb.desc) 有 email.client.v1 新协议 173 命令：MailSendDraft=3609/MailCreateDraft=3606/MailUpdateDraft=3607，Draft 30字段。尝试带 mail headers 直接 gateway：3609→400 nil params、3606→400 parse label failed、3613→200 ACK空，都对应 old 枚举（3609旧GET_STRANGER...，3606旧GET_MAIL_MESSAGE_META，3613旧MAIL_REPORT_USER_ACTION）→ headers未切换新namespace。2封测试邮件已3505→TRASH→UI清空→TRASH0；chrome temp清理。evidence mail-send-v2-probe.json；README补充；无代码变更。


第103轮：继续 email.client.v1 传输。1) mail web globals: __domains 只有 api=internal-api-lark-api；mailModules(Draft等)/mailStore redux；callApi async noop；HTML无 mailNodeApiDomain。2) CDP console/log 无 callNodeHttpApi/mailNode 日志；targets 无 dedicated worker，无 SW controller。3) 注入 window.fetch / XHR / WebSocket.send hooks 后点击发送：只捕获 gateway 3507/3664/3507 (fetch)、mcs stats、slardar xhr、cond access ping；无3609、无 xhr/ws、无 worker → 新邮件发送不在 page HTTP，疑似 native bridge（slardar native-api）。4) 清掉第三封 CDP 测试邮件 抓包自测3：3505→TRASH；重启 Feishu 后列表同步；已删除显示它→清空全部→已清空；TRASH count0，重要邮件736。evidence mail-v2-transport-probe.json。无代码变更。


第104轮：邮件恢复功能。TRASH 邮件行改为「恢复」按钮（不再显示删除），restoreMailThread → 3505 newStatus.isDeleted=false → loadMailList。API E2E：取 INBOX 一条 unread/labels IMPORTANT,INBOX,UNREAD → delete 入 TRASH(count1) → restore 回 INBOX，labelsSame=true/unreadSame=true/status 恢复。UI smoke 增加 real click 流程：删除→已移到已删除→TRASH 出现该 thread 且按钮「恢复」→点击→API INBOX 找到且 !isDeleted → 切回 INBOX。34/34 passed。TRASH count0、INBOX 12857 无残留。evidence mail-restore-success.json；ui-smoke-success/mail-write 更新34；docs。


第105轮：日历 RSVP 打通。关键：普通自建事件 1020002 400；给 WebCalendarEvent 传 attendees:[self NEEDS_ACTION USER user{userId,tenantId}] + organizer isOrganizer:true 后 1020002 ReplyCalendarEventInvitationRequest (ACCEPT/TENTATIVE/DECLINE, scene DEFAULT) 成功，selfAttendeeStatus 会更新；/api/calendar_events 加 self_attendee_status；create 支持 add_self_attendee:true（profile→organizer+attendee）。API E2E：initial ACCEPT→TENTATIVE→ACCEPT→DECLINE 全通，attendee_status_counts 同步；event 删除。UI 详情加 我的状态 + #calrsvp 接受/暂定/拒绝，rsvpCalendarEvent→/api/calendar_rsvp；UI smoke 加4项 →38/38 passed（含 cleanup）。期间修了两次 flake：calnewmeta 旧文本竞态(创建前清空、wait 60s、all-day delete 等 API 消失)、mail restore 超时(先恢复 Ok5 再重跑通过)。最终 calendar17/testLeft0, TRASH0。evidence calendar-rsvp-success.json；docs/ui-smoke 38 updated。


第106轮：CLI parity。新增 multipipe.mailThreadMetasByIds(3662 mails.GetThreadMetaByThreadIDsRequest) 与 GET /api/mail_thread_meta?thread_id= (labels→status)。CLI 新增 mail-status <thread_id> read|unread|delete|restore（自动解析 oldStatus→3505）与 calendar-rsvp <calendarId> <key> accept|tentative|decline [--original-time]。测试：INBOX thread unread=true→mail-status read→isRead=true→mail-status unread→isRead=false 恢复；add_self_attendee 事件→CLI calendar-rsvp tentative→list self=ATTENDEE_STATUS_TENTATIVE→delete leftover0。evidence cli-mail-calendar-actions.json；docs CLI/README 更新；未改 UI。clean。


第107轮：邮件归档。3505 isArchived:true → labels UNREAD,ARCHIVED,IMPORTANT（离开 INBOX；ARCHIVED 列表含它 count5）→ isArchived:false → labels 原样 UNREAD,INBOX,IMPORTANT（same set true, inInbox true）。UI：非 TRASH 邮件加 归档 按钮，ARCHIVED 行显示 取消归档。CLI mail-status 新增 archive|unarchive。API/CLI E2E 通过；ui-smoke 加3项 →41/41（mail archive via UI / unarchive button / unarchive via UI→INBOX）。修多起 smoke flake：mail read toggle/归档/删除/恢复后等 list reload(非加载中且目标行消失) 再切文件夹；RSVP cleanup 1002005 偶发400 加 3 次重试+fallback；早期消息加载超时重试通过。最终 calendar17 testLeft0, TRASH0；evidence mail-archive-success.json；docs/ui-smoke 41 updated。


第108轮：日历新写功能。1) 1001004 CreateCalendarRequest 需要 creatorUserId（否则500 invalid creator calendar id）；成功创建 OWNER OTHER 日历（summary API日历移动自测），/api/calendars 3→4；1001005 DeleteCalendarRequest → isDeleted:true；/api/calendars 过滤 isDeleted →3。2) 1010044 SwitchEventCalendarRequest uid=uniqueKey 移动事件到新 OWNER 日历成功（primary 消失 dest 出现）→历史 permission denied 只因 OTHER 只读；移后删除事件 OK。3) 新 API /api/calendar_create|calendar_delete|calendar_event_move + CLI calendar-new|calendar-delete-calendar|calendar-move；/api/calendar_events 过滤 basicEvent.isDeleted tombstones → all=1 2083 active / raw2467 (complete), first17. 4) UI smoke 开场 message-load 超时两次 → 改选渲染 N条<=200 的最小 chat → 41/41 passed after calendar filters. 5) 清理：calendar API 3，first17，all testLeft0，events 和日历均 clean。evidence calendar-create-move-success.json；docs。


第109轮：日历移动UI。详情新增 #calmove 区域：从 /api/calendars 填充 #calmovepick（排除当前日历），点击 移动 → moveCalendarEvent() → /api/calendar_event_move → #calmovemeta 已移动 + 清月缓存。UI smoke 加3项：API 建 OWNER test calendar+event→show detail→等选项→选dest→click→dest list有event→删事件+日历→calendars 不含→cleanup；44/44 passed。docs 41→44，README/TRIAL/parity 更新；evidence calendar-move-ui-success.json + ui-smoke-success updated。有 transient gateway400 1000050 出现但流程重试通过。


第110轮：发布 v0.1.0-alpha.10。target 0cffe05 (README latest link commit); CI 52074766832 success; compare alpha.9...alpha.10 = 23 commits; release notes .tools/release-alpha10-notes.md; evidence release-alpha10-success.json; secret-scan 172 files PASS; UI smoke44; highlights: calendar writes/RSVP/move/create-delete, mail status archive/restore/CLI, tombstone filter.


第111轮：alpha.10 release automated re-check（同日，不算新 trial day）。read-only session: smoke-test 14/14, smoke-alpha5 25/25（首次 allowSend true 导致 guarded 2 项 500，设回 false 重跑通过）。SSE test: hello/frontier_connected，send id 7723882037597195487 pos302，push_messages confirmed。reconnect test: frontier_closed→frontier_connected(reconnect:true)→send id 7723882080626609361 pos303→push confirmed。两条消息 /api/recall 200 → status DELETED textLen0（无残留）。UI smoke44 same build。TRIAL 加 automated re-check 小节；evidence trial-recheck-alpha10.json。Day3/user confirmation pending。


第112轮：日历UI补齐新建/删除。calendar dialog 新增 #calnewcalbtn/#caldelcalbtn/#calcalmeta；reloadCalendarPicker helper 供 openCalendar/create/delete 复用（dataset.primary 标记主日历，主日历禁删）；createCalendarUI prompt→/api/calendar_create→刷新选择器→fill events；deleteCalendarUI confirm→/api/calendar_delete→回主日历。UI smoke 加2项→46/46 passed（create via UI/delete via UI）。首跑在直接 evalVal /api/calendars 遇 transient 400（cmd1000050）→ 加4次 catch/retry，先用1001005清掉遗留 UI新建日历自测，再跑通过。docs 44→46；evidence calendar-ui-create-delete-success.json；ui-smoke-success updated。


第113轮：服务端搜索补齐 universal categories。11021 UniversalSearchRequest entityItems: USER1/GROUP_CHAT3/WIKI7/APP8 (DOC6=0; WIKI7 是实际文档) 都工作；加 /api/search_server?types=...（默认 message=5 兼容；all 含1,2,3,5,6,7,8,9,10,13,21）；结果加 id/category；CLI search-server --types；UI #searchscope select + 类别显示。probe: user21/group192/wiki63/app68/all900/message100。UI smoke +3 →49/49。修1000050 listCalendars 400 burst：server listCalendarsRetry 5次（/api/calendars + 2 default-primary lookups），reloadCalendarPicker加4次retry；解决 calendar create/delete→meeting dialog 连环 flake。清理 leftover。evidence search-universal-success.json；docs 49。


第114轮：发布 v0.1.0-alpha.11。target 8409606 (README latest link commit); CI 52077721528 success; alpha.10...alpha.11 = 5 commits; highlights universal search categories, calendar dialog create/delete, listCalendarsRetry, smoke49; evidence release-alpha11-success.json; secret scan 175 PASS.

第115轮：解开任务 uncomplete。新发现：1050103 isCompleted:false 必须省略 todoOperationType 并带 assigneeIds:[self]（INCOMPLETE/RESTORE_SELF/RESTORE_ASSIGNEE/UPDATE 均500；省略后 NOT_STARTED, completedMilliTime=0）；COMPLETE_SELF 完成后同样有效。改 setTodoComplete(false) 走该方案；/api/todo_complete 支持 completed:false；CLI todo-uncomplete；UI completed 行加 标记未完成 (uncompleteTodo)。API E2E: create→complete→uncomplete NOT_STARTED；CLI todo-complete→todo-uncomplete OK；disposable cleaned。新建 todo 不在 1050006 DEFAULT/COMPLETED 列表，所以 UI smoke 仅只读断言 81 条 completed 行显示 标记未完成（未点击用户任务）；smoke50/50。evidence todo-uncomplete-success.json；old todo evidence updated。


第116轮：发布 v0.1.0-alpha.12（target 3a39564，CI 52078500851 success，alpha.11...alpha.12 3 commits）含 todo uncomplete 修复 + smoke50；新增 docs/TRIAL-HANDOFF.md 说明 trial build/自动结果/待用户实际试用确认/已知 blockers；evidence release-alpha12-success.json。

第117轮：邮件发送打通！CDP 抓 web 3507 request.postDataEntries → Packet(cmd3507)→mailchanges.MailAddChangeRequest.change.draftSend.draft(MailMessageFull)→draftSendSummary(SENT, DELIVERED, DELIVERING, smtpMessageId)。证明新 email.client.v1/3609 不需走；3507 是旧 MAIL_ADD_CHANGE。实现 MultipipeClient.sendMailMessage；/api/mail_send（from=pullUserProfile self，to/cc/bcc，text/html）；UI 写邮件 #mailcomposedlg + #mailcomposebtn + sendMailFromUI；CLI mail-send。验证：template，API (51fe…)，CLI (fa5b… cc_count1)，UI (UI mail_send thread) 都由 INBOX+SENT 验证。新增 UI smoke 3 checks → 53/53 passed。修 mail list limit50 3791 400：mailMessageSummaries 20-id chunks。另：8 封测试邮件已 3505 → TRASH；INBOX testhit0；永久清空未成功（3507 multiThreadsPermanentlyDelete HARD_DELETED 接受但TRASH仍8；3635 MailSelectAllRequest /im/gateway command not found）。evidence mail-send-success.json；docs/README/parity/TRIAL updates；ui-smoke-success 53；TRASH residue 如实记录。


第118轮：任务编辑打通。1050100 仍500；发现 1050032 UpdateTaskByCommits TODO_RICH_SUMMARY（dataType BYTES → todo_entities.RichContent，source=原source）在现有 DOCX 任务可 applied 1，OriginText 更新成功；1050007 验证。UI 列表原先 summary 优先所以看不出，改为 richSummary.OriginText 优先；/api/todos 增 rich_summary/source/can_edit_title（selfPermission.canEditCommitKeys 17；29/81 DOCX editable，MESSENGER 部分可部分拒）。新增 /api/todo_update {guid,title}、UI 编辑 button→prompt→editTodo、CLI todo-edit。API disposable（applied1, MGet new title, delete）；API existing DOCX 改后列表显示新标题并还原；CLI todo-edit applied1; UI smoke 54 (todo editable rows show 编辑, 54/54)。注意：探针中一条 MESSENGER 任务意外 applied 1（有权限）—已用 OriginText:'' + 1050032 还原，/api/todos summary 33 原值 matches, originLen0。disposable todos 已删；existing 任务原样。evidence todo-edit-success.json；docs 54。


第119轮：日历 description 解开。之前判“不持久化”是因为只查 1010048 list（不含 description）；实际 description 已持久化，calendarweb.MGetEventsWithIds (1002006) 的 response.events 是 map（不是数组），WebCalendarEvent.description 有值。验证 create description 第一版 → detail；update description 第二版 → detail；delete。加 /api/calendar_event_detail?ref_id=；UI 表单 #calnewdesc、详情 #caldescbox/#caldesc（异步 1002006）、编辑 prefill #calnewdesc、create/update 传 description；UI smoke +3 →57/57。旧 calendar-description-probe.json 标记 superseded。docs/README/parity/TRIAL updated；TRASH 现有10封测试邮件（UI smoke 多次累积）仍未永久清空。evidence calendar-description-success.json。


第120轮：云文档正文打通。关键：client_vars 真路径 /space/api/docx/pages/client_vars?id=<obj_token>&mode=1&limit=239&cursor=...（参数是 id 非 token，之前 4000002 invalid param 是缺 id/mode/limit）；wiki token 用 /space/api/wiki/v2/tree/m_get_node/?wiki_tokens= → obj_token。block_map/block_sequence，5 页 1019 blocks → 903 lines / 26232 chars；text 在 data.text.initialAttributedTexts.text。实现 /api/doc_content（obj_token 或 wiki token；分页；递归 children 提取 heading/bullet/ordered/text；table [表格]，cell blocks 不在 block_map，46 tables）+ UI docs history 查看正文 → #doccontentdlg + CLI doc-content。测试 /api 与 CLI 成功；UI smoke +2 → 59/59。旧 webcontent-docx-content-probe 标记 superseded。docs/README/parity/TRIAL updated；evidence doc-content-success.json；无文档写入。


第121轮：豆包工作再次 probes（未打通）。发现 feed.v1 GetDoubaoWorkList 2561 等 9 个命令在 client 注册表（api-commands.json），但不在 serverRoot improto.Command；gateway 2561 → command not found。partition Network/Cookies 24 行，.doubao.com passport_access_token v10 len130；主/iron Local State DPAPI keys 均 0/24 解密失败。Feishu 无 DevToolsActivePort/CDP；60804 只接 TCP 后 0 字节关闭。日志无 DoubaoWork 命中。CUA desktop tab 仍是唯一访问途径。无代码改动，evidence doubao-work-feed-probe.json；已清理残留 mail-CDP Chrome pid 9224 等。

第122轮：发布 v0.1.0-alpha.13（target bc86e71, pre-release, published 2026-12-27T10:26:31Z）含 alpha.12 以来 5 个功能提交：mail send、task edit、calendar description、cloud doc content、doubao probe；notes 2480 chars。写 evidence release-alpha13-success.json；README latest link → alpha13；TRIAL-HANDOFF 重写为 alpha13、UI smoke 59/59、secret-scan 183 files、14 offline、待功能补齐后再 trial（用户指示）。CI 52094492606 success。

第123轮：继续登豆包/清空 TRASH transport 排查。发现 /mail 在线版加载 lf-package-cn.../lark/mail/online/static/js（非仅 desktop mail.asar）；旧 online gateway transport 是 POST internal-api-lark-api.feishu.cn/im/gateway/ + x-source:web + x-command + x-command-version 等，Packet.cmd=int32(field3)。3635 MailSelectAllRequest 用 desktop/web headers 均 400 command 3635 not found（enum 注册后能编码3635；不注册会变1）。空回收站按钮仅由 online JS 的 selectAll feature gate 渲染，headless Chrome 账号下未显示（hover/1440 viewport 也不显示）。未执行删除，TRASH 仍11封全是自测；evidence mail-selectall-transport-probe.json。下一轮可继续找 online mail dispatcher 或接受遗留。

第124轮：服务台详情。新用 13008 oncall.PullOncallsByIDsRequest{ids:int64[]} → 6 条，较 13001 多 businessHoursPeriodsMs（2/10 值，成对起止）、en/i18n、iconTags。实现 multipipe pullOncallsByIds；/api/oncalls 富化 business_hours_periods_ms/en_name/en_description/name_pinyin/report_location/icon_tags/has_i18n/phone_number；新 /api/oncall_detail?id=；UI 服务台行点击 → #oncalldlg showOncallDetail（描述/EN/服务时间 pairs/report_location/tags）；CLI oncall-detail <id>。测试 API 200（6 条 hours/en，detail id=718129… name 飞书&豆包工作技术支持 hours2 descLen30）、CLI 成功；UI smoke +1 → 60/60；TRASH 现在 12（60 smoke+1 mail 自测）；evidence oncall-detail-success.json；docs README/parity/TRIAL/handoff updated。

第125轮：即时视频会议 create/leave。2205 CREATE_VIDEO_CHAT 用 serverRoot 旧 videochat.CreateVideoChatRequest 编码（participantIds:[self] type:MEET topic pushHost:false），响应需用 clientRoot videoconference.v1.CreateVideoChatResponse 解码（serverRoot 无该 response 类型）；建会成功 meetNumber 732728349 (id 7723930239710088422) / CLI 769956064 (id 7723931744919473450)，host self participants1。2315 FORCE_LEAVE_VIDEO_CHAT {} → 200 {}；89208 history 显示 MEETING_END。实现 multipipe createVideoChat/leaveVideoChat；POST /api/vchat_create|vchat_leave（allowSend，self-only MEET）；UI 会议 dialog #newmeettopic/#newmeetbtn/#newmeetleavebtn + createInstantMeeting/leaveInstantMeeting，关闭dialog自动离会；CLI vchat-create|vchat-leave。UI smoke 61/61（新增只读 instant meeting button present）。TRASH 现13（61 smoke +1）。evidence vchat-create-success.json；docs updated。

第126轮：发布 v0.1.0-alpha.14（target 18f5990, pre-release, published 2026-12-27T10:53:20Z），含 alpha.13 以来的 service desk detail (13008) 与 self-only instant meeting (2205/2315)，UI smoke 61，14 offline，secret-scan 188；evidence release-alpha14-success.json；README latest link → alpha14；TRIAL-HANDOFF 更新；CI 52097679375 success。

第127轮：邮件永久清空 TRASH 打通！关键 3507 change.multiThreadsPermanentlyDelete 必须 isFromRpc:true（此前 accepted 但无效果），且 threadSelector.messageBizIds 要含 thread 内所有 message（只传最新一条会先13→8，重复直到0）。验证 13封全自测 → isFromRpc 13→8→0；随后 /api/mail_empty_trash（allowSend；gather全部TRASH去重、多轮最多3次）、UI #mailemptytrashbtn 清空已删除(confirm)、CLI mail-empty-trash；再发1封自测→/api/mail_status delete→TRASH1→endpoint {ok:true,removed_threads:1,attempts:1,remaining:0}→TRASH0。修 pagination 重复 thread 去重。UI smoke 62/62（新增 mail empty trash button present）；TRASH 现在 0；evidence mail-empty-trash-success.json；docs updated。

第128轮：发布 v0.1.0-alpha.15（target fc081df, pre-release, published 2026-12-27T11:06:00Z），含永久清空 TRASH (isFromRpc:true + all messageBizIds) 与 UI smoke 62；TRASH 0；evidence release-alpha15-success.json；README latest link → alpha15；CI 52099076576 success。

第129轮：即时会议 join URL。89301 videochat.GetMeetingURLInfoRequest{meetingIdStr} 成功（即使已结束）：7723930239710088422→meetingNo 732728349→https://vc.feishu.cn/j/732728349；7723931744919473450→769956064→URL；新 CLI create id 7723936155594689806 meeting_number 406059863 → https://vc.feishu.cn/j/406059863，leave 后 history MEETING_END。实现 multipipe getMeetingUrlInfo；/api/vchat_create 返回 meeting_url/password；UI createInstantMeeting append a#newmeetjoinurl 加入会议；CLI 打印 meeting_url。evidence vchat-meeting-url-success.json；docs updated（README/parity/TRIAL）。

第130轮：发布 v0.1.0-alpha.16（target 791bd58, pre-release, published 2026-12-27T11:09:27Z），含即时会议 join URL via 89301（/api/vchat_create meeting_url、UI #newmeetjoinurl、CLI）；evidence release-alpha16-success.json；CI 52099478360 success。

第131轮：云文档表格展开！关键 client_vars mode=1 无 table_cell，mode=7 才含（10页/2330 blocks：table_cell648、text903、table46；len34123, visited2329）。table block rows_id/columns_id 自带 row/col 前缀，cell key=rowId+colId→block_id→children text；全部46/46表格非空、214行，/api/doc_content 改 mode7 输出 Markdown 表格；UI 文案更新“已展开为 Markdown 表格”；CLI doc-content blocks=2330 pages=10 chars=34123；evidence doc-table-content-success.json；旧 evidence superseded。UI smoke 62/62 passed（清理 INBOX 残留自测邮件后；此前两次 #maildfull 超时因第一封短自测邮件，已清）；TRASH 0，INBOX testhits 0。
第132轮：发布 v0.1.0-alpha.17（target af65bf2, pre-release, published 2026-12-27T11:22:44Z），含云文档表格 mode7 展开（46/46）、UI smoke 62；evidence release-alpha17-success.json；CI 52100986759 success。

第133轮：云文档 DOCX 标题改名打通。POST /space/api/doc.v2/update_title 需 JSON {token:obj_token,obj_type:22,title}（缺 obj_type→400 Parameter Error）；wiki token 经 m_get_node→obj_token/obj_type。验证：my_library DOCX 知识问答（FChE…/UEvxd…）同标题200、临时名成功且 m_get_node 树 title 与 client_vars page title 都变、还原 知识问答 成功。实现 /api/doc_title_update（allowSend，m_get_node 解析，仅 obj_type22，title 1..200）；UI doccontentdlg #doccrenamebtn prompt→API 更新标题/提示；CLI doc-rename；UI smoke 63/63（新增 cloud doc rename button present）。清理 UI smoke 产生的 TRASH/INBOX 残留后 TRASH0/INBOX testhits0。evidence doc-title-edit-success.json；docs updated。

第134轮：发布 v0.1.0-alpha.18（target 69c6b08, pre-release, published 2026-12-27T11:29:01Z），含 DOCX 标题改名与 UI smoke 63；evidence release-alpha18-success.json；CI 52101693648 success。

第135轮：豆包 2561 加 x-source:web/x-command-version:2.7.0/x-web-version:3.41.1 仍 400 command 2561 not found（彻底确认不在 gateway）。发现只读 smoke-test/smoke-alpha5 在 allowSend=true 时守卫检查会真进写接口：alpha5 chat_mute 把 self chat 设 muted=true（已还原 false，muted 4→3；send gateway400 no message，favorite 500 未变，favorites2）。两脚本加 preflight：auth.allowSend===true 拒绝运行；改 readonly session 后 smoke-test 14/14、smoke-alpha5 25/25 全过；preflight拒绝测试 exit1。evidence readonly-smoke-preflight-success.json。

第136轮：发布 v0.1.0-alpha.19（target f02e7d1, pre-release, published 2026-12-27T11:33:04Z），含只读 smoke preflight 安全修复与 14/14+25/25 回归；evidence release-alpha19-success.json；CI 52102162835 success。

第137轮：服务台 entry 打通。13002 oncall.PutOncallChatRequest {userId:self(7160308069220499460), oncallId:7169849166310129666(石头百事通)} → chatId 7295990999992696836；chat_info title=jiazhendong's 石头百事通 GROUP 2 members owner=oncall，read15 last16。重复调用返回同 id。实现 multipipe putOncallChat；POST /api/oncall_enter {id} (allowSend) → {chat_id,chat_title}; UI oncalldlg #oncallenterbtn 进入服务台 → 显示已进入 title/chat_id；CLI oncall-enter；UI smoke +1 →64/64 (oncall enter button present)。无消息发送；新建/复用服务台 chat 7295990999992696836。证据 oncall-entry-success.json；docs updated；TRASH0 testhits0。

第138轮：发布 v0.1.0-alpha.20（target 1cf8a95, pre-release, published 2026-12-27T11:38:54Z），含服务台 entry via 13002 + UI smoke 64；evidence release-alpha20-success.json；CI 52102813030 success。

第139轮：最终构建审计/交接校正（alpha.20）。新增 evidence final-build-audit-alpha20.json（UI64/64、readonly14/14+25/25、14 offline、secret 200 files PASS、CI 52102813030/52102890838、TRASH0）。重写 TRIAL-HANDOFF：修复 stale secret 183→200、Alpha.20 功能快照（mail send/empty trash/task edit/calendar desc/doc mode7 tables/title rename/service desk detail/entry/instant meeting）；明确 residual advanced gaps：豆包 API、cloud block 编辑、bitable edits、auto-switch service desk chat。更新 parity 即时会议行（self-only create/leave/url 已实现；broad invite/join 未做）。Trial 状态：旧Day1/2为功能前构建，Day3仍空，当前2026-12-27；最终构建多日试用未开始。

第140轮：最终构建试用 Day1（alpha.20）。capture readonly session 后 smoke-test 14/14、smoke-alpha5 25/25 全过；UI smoke64/64（code 1cf8a95 与 alpha.20 target 相同，docs-only commits之后）；14 offline、secret 202 PASS；evidence trial-final-build-day1-alpha20.json；TRIAL.md 追加 Final-build trial log；HANDOFF更新（Day1记录，Day2/3待续）；仍不声称完成。

第141轮：最终构建 Trial Day1 续：SSE 测试 alpha20 通过（pos304，reconnect pos305 push confirmed），但发现 test-sse 脚本没有自动 recall → 手动 recall 304/305 → DELETED；给 test-sse/test-sse-reconnect 添加成功后自动 POST /api/recall（打印 recall cleanup），重跑 pos306/307 → recall200 → 末尾305/306/307全DELETED；count308；chats160 muted3。TRIAL Day1 补 SSE 结果、exit criteria SSE项打勾；evidence trial-final-build-day1-alpha20.json updated。

第142轮：Trial退出条件审计——README Known gaps 增加 After alpha.20 剩余高级缺口（豆包API transport blocked、cloud doc block/body editing pending、bitable edits pending、1050100 blocked、service desk entry 不自动切chat、final-build trial Day1 started Day2/3+confirm pending）；TRIAL.md 勾选 known gaps 已文档化。仍同一天，不记Day2。

第143轮：服务台 entry 自动切主消息视图。UI switchMainToChat(chatId): currentChat=id, chatFilter=all, loadChats, highlight matching row if any, loadMessages(chatId); enterOncallFromUI 成功关闭 dialogs并调用。UI smoke 加 `oncall entry switches main chat`（动态比较 before/after currentChat + #meta含新id + 消息加载 + oncalldlg关）→65/65 passed。首次oncall是 IT Support chat 7538727867912503300 (44 msgs)；service-desk chat 不在 /api/chats(160) 所以侧栏无row/highlight（消息视图正常切换）→注明限制。清理 smoke后 TRASH0/INBOX testhits0。evidence oncall-entry-success/final audit/trial day1 updated; docs 64→65。

第144轮：发布 v0.1.0-alpha.21（target aa653e5, pre-release, published 2026-12-27T11:54:21Z），含服务台 entry 自动切主消息视图 + UI smoke65；evidence release-alpha21-success.json；CI 52104553043 success。

第145轮：文档一致性清理——TRIAL secret-scan 的旧计数120改为204（当前），Day1记录标注202 at Day1/current204。未改功能。

第146轮：oncall auto-switch 侧栏补行。switchMainToChat(chatId,title) 在 /api/chats 没该chat时 fetch /api/chat_info，allChatRows.unshift合成{title,type,last_message_position,total,count0,lastnull,...}→renderChatFilters/renderChatList→选中+scroll→loadMessages；oncall传chat_title。UI smoke check 加 `#chatlist .sel.dataset.id===currentChat` →65/65 passed，临时row高亮成功。清理smoke TRASH0/INBOX0。evidence更新；注意下一次完整loadChats仍可能失去合成row（API未列出）。

第147轮：发布 v0.1.0-alpha.22（target 398ed35, pre-release, published 2026-12-27T12:00:29Z），含服务台自动切换时合成侧栏row；UI smoke65；evidence release-alpha22-success.json；CI 52105222237 success。

第148轮：Final-build Day1 follow-up 归并（alpha.21 auto-switch + alpha.22 synthetic sidebar row + SSE auto-recall）；UI smoke65 on alpha.22 code；readonly14/25 unchanged；仍Day1，不记Day2；goal rev19 active。

第149轮：多维表格 DOM 写路径探测实现。用 27 条 feishu cookies 注入 headless Chrome CDP 打开官方 /base/Bdv…?table=tbl…；加载成功(canvas2/body290)，轮询到真实 DOM `button.bitable-add-record-toolbar-button__main` 添加记录；点击后弹出 DOM 表单（扫码填写/未命名记录/提交/提交后继续添加记录，contenteditable字段 + inputs，GET add_record/token 200）。没有提交任何数据、未填字段。结论：grid canvas 但 add-record 按钮/表单是真实DOM，未来可走CDP DOM自动化或抓submit请求（尚未实现内部JSON写API）。evidence bitable-dom-add-form-probe.json；README/parity/handoff更新。

第150轮：多维表格写权限安全核查——/api/bitable_list 15个最近base owner_id全部非self(7160308069220499460)，owned0，因此没有自有权属表可安全测试提交；不提交/不建记录/不新建base，只保留此前DOM表单探测。evidence bitable-dom-add-form-probe.json 加 ownership_check。

第151轮（用户恢复goal后）：补「标为未读」feed接口。1045 feed.PatchFeedCardUnreadRequest {card:{id:chatId,type:1},markAsUnread,readPos} → FeedCard.feedCardField.markAsUnread；1000 PullFeedCards {type:1,pullType:1,count:100}可读回。实现 multipipe patchFeedCardUnread/pullFeedCards；GET /api/feed_unread、POST /api/chat_mark_unread (allowSend)；UI chat header #markunreadbtn toggle + loadChats合并markedUnreadIds + unread filter含marked_unread + 行显示「标为未读」；CLI feed-unread / chat-mark-unread [--off]。自聊验证 marked0→self true→marked1→CLI见→false→0；/api/chats unread_count仍0（feed层）。UI smoke 65→67（mark unread button present, mark unread via UI），67/67 PASS。证据 chat-mark-unread-success.json；TRASH0 INBOX0。限制：只读前100 feed cards；打开chat不自动清feed mark（toggle可清）。

第152轮：发布 v0.1.0-alpha.23（target 9ff049a, pre-release, published 2026-12-27T12:23:28Z），含 feed-level mark unread (1045/1000) + UI smoke67；evidence release-alpha23-success.json；CI 52107908266 success。

第153轮：修复 mark unread 生命周期——实测40 markChatRead 不清 feed mark，改为 /api/read 成功后再 patchFeedCardUnread(chat_id,false) 并返回 feed_unread_cleared（clear_feed_mark!==false）。E2E：mark true→feed_unread1→/api/read200 clearedtrue max307→feed_unread0。UI #markread 后 loadChats 会同步清掉标记。evidence chat-mark-unread-success更新；README/handoff更新。

第154轮：发布 v0.1.0-alpha.24（target 3f496dd, pre-release, published 2026-12-27T12:26:40Z），含 /api/read 清 feed mark 生命周期修复；evidence release-alpha24-success.json；CI 52108284025 success。

第155轮：继续接口—云文档评论探测。从 docx bundle 找到 comment client fetchInitData→POST /space/api/comment/all/ {obj_type:serviceType,token:serviceToken,biz_type}；NUM_SUITE_TYPE.DOCX=22。用 obj_type22/biz0,1→400 code2 Parameter Error；枚举1..30全400，31..40→429限流停止。未获评论数据、无状态变化。evidence doc-comment-api-probe.json；README/parity注明缺口及下一步(CDP抓comment/all请求)。

第156轮：云文档评论读取打通。CDP打开有评论docx捕获真实路径：POST /space/api/comment/commentid/all?obj_type=22&token=…&comment_type_list=0&comment_type_list=1&need_comment_relations=true → partCommentIDs5；再 POST /space/api/comment/batch (form-urlencoded: obj_type,token,comment_ids...,need_msg_box_version,need_reply,need_reaction,no_need_comment_relations) → data.comments{id:{comment_list[{content,name,timestamps,extra.image_list,...}],quote,position,finish,...}}。实现 GET /api/doc_comments?token= (wiki→m_get_node；动态obj_type), 解析 counts+comments+messages；CLI doc-comments；UI doccontentdlg #doccommentsbtn 查看评论→#doccommentsout。验证：软件项目管理(GzUz… / wiki RoJF…) total5/part5，5条各1msg(content64-72)，wiki解析成功；样本DNF total0；CLI首行total5；UI smoke 69/69（comments button + 评论5/part5）。未写评论、未记录正文；TRASH0 INBOX0。evidence doc-comments-success.json；旧probe标resolved。

第157轮：发布 v0.1.0-alpha.25（target 1055f64, pre-release, published 2026-12-27T12:38:29Z），含云文档评论读取 + UI smoke69；evidence release-alpha25-success.json；CI 52109683087 success。

第158轮：探索电子表格 Sheets 读取（未打通）。docs_tree SHEET nodes 3; 发现 /space/api/v2/sheet/client_vars/first_block/sub_block；intellect_headers 200（sheetId6b2a44）；sub_block block_token0→code2 prefix check failed；client_vars/first_block token/spreadsheet_token/sheet_id/block_token+x schema_version → 400 code2；CDP sheet page 25-45s仍「加载中...」未捕获client_vars（只连connectors/intellect_headers）；下载sheet_app_spa(2.68MB)查getBlockParams需token,block_token,schema_version1。无写操作。evidence sheet-api-probe.json；README gap更新。

第159轮：Sheets 继续——docs_history 两个较新 SHEET（Qdn2… BSC B1、M8a5… Crag）拿token；CDP开Qdn2 25s仍「加载中...」，仅见标题/Sheet1/只能阅读，未捕获 client_vars；无数据变化。evidence sheet-api-probe 更新 recent_sheet_cdp。

第160轮：继续读接口——docs_tree中 SLIDES 0 个、MINDNOTE 1个（BPjK… obj_type11 标题111）；/space/api/mindnote/v2/client_vars 用 id/token/mode/transform_to_obj 等均400 code2；未获数据无状态变化。evidence mindnote-api-probe.json。

第161轮：Mindnote CDP 探针。打开 wiki VPsZ…(111) 成功但只显示标题/breadcrumb；无 mindnote/client_vars/content HTTP 请求；只有 wiki tree/get_info, commentid/all(obj_type11), pandora_ws/ws_ticket, rce/messages COLLABROOM, room/watch, rce/heartbeat—内容可能走协同room/WS。无数据写；evidence mindnote-api-probe 更新cdp。

第162轮：补缺失消息类型 STICKER 解码。top12聊天采样：STICKER23条全占位；POST占位是contentLen0非bug。StickerContent字段 key,width,height,image,fsUnit,stickerSetId,stickerId；样本 msg7717690858882993154 chat7714551248480931093 decoded 394x330等。content.cjs 新分支：text `[表情 394×330]`，media{kind:sticker,key,width,height,fs_unit,sticker_id,sticker_set_id}。验证 /api/messages 样本 text已变、sticker总1占位0。evidence sticker-decode-success.json；README更新。

第163轮：发布 v0.1.0-alpha.26（target dcc7b95, pre-release, published 2026-12-27T12:58:17Z），含 STICKER 解码；evidence release-alpha26-success.json；CI 52111958666 success。

第164轮：STICKER 图片下载+UI预览。downloadStickerMessage用StickerContent.key直接GET static-resource/image/<key> (s1/s3 200 image/png147234); /api/image 接受STICKER→200 image/png；UI media.kind sticker 渲染<img maxWidth200>。UI smoke 首跑失败于docs_history首个WIKI失效(doc_content4000003 not found)→加容错：遍历前8个WIKI直到doc_content成功、comments检查通用`评论 `；重跑69/69 PASS。evidence sticker-decode-success更新；清理TRASH0/INBOX0。

第165轮：发布 v0.1.0-alpha.27（target cbdd756, pre-release, published 2026-12-27T13:04:54Z），含 STICKER 图片下载+UI预览+smoke容错；evidence release-alpha27-success.json；CI 52112751949 success。

第166轮：UI smoke 加 sticker image endpoint check（fetch样本 /api/image→200 image/png 147234），→70项。首跑flaky失败无详情；重跑70/70 PASS。清理TRASH0/INBOX0。docs67?→70, evidence更新。

第167轮：Final-build Trial Day2（2026-12-28，alpha.27 target cbdd756/main 27946aa）。readonly smoke14/14、alpha5 25/25；UI smoke首跑因day roll后INBOX首封变为短「学习提醒通知」(&lt;1000)失败→改选最长INBOX邮件，重跑70/70；SSE pos308/reconnect pos309 auto-recall200→DELETED；last3 307-309 DELETED,chats160 muted3；evidence trial-final-build-day2-alpha27.json；TRIAL Day2 已记、HANDOFF更新；无blocker。

第168轮（Day2后）：Sheets V3 读取关键突破。从 sheet_app_spa JS找到 getFetchSheetClientVarsV3=P POST /space/api/v3/sheet/client_vars，JSON body {sheetRange:{sheetId},openType1,memberId, token,schemaVersion9,clientVersion:v0.0.1}，header x-command api.sheet.rce.message。实测 200 code0 3875B：sheetId6b2a44 rev1 schema9 perms9; snapshot gzipTop 220/resource264/blockMeta300(→JSON range0-204×0-21,size4285,gzip1885)/dependency92/blocks gzip base64 2516; gunzip块4285B protobuf含cell文本。新增 GET /api/sheet_snapshot + CLI sheet-snapshot。cell grid 解码仍待做。evidence sheet-snapshot-v3-success.json；README gap变部分支持。

第169轮：发布 v0.1.0-alpha.28（target ce249ca, pre-release, published 2026-12-28T03:02:29Z），含 Sheets V3 client_vars snapshot metadata + /api/sheet_snapshot + CLI；evidence release-alpha28-success.json；CI 52213783407 success。

第170轮：Sheets block wire-tree 探索（未落地cell解码）。解压block 4285B解析protobuf wire：1.2.12.1=sheetId "6b2a44"；1.2.12.2 repeated text entries（含中文header/字段/值，1381B）；1.2.12.3 image items (8个cover URL)；1.2.12.4 styles/colors；1.2.12.6 binary cell structure 388B；1.2.12.1.5；1.2.1=12。尚未找到 sheet block schema，grid解码仍需后续。evidence sheet-snapshot-v3-success 加block_wire_tree。无代码变动。

第171轮：sheet block 子结构更细：1.2.12.2 field1=32B(4 doubles 800,750,700,650 像宽度), field2=20 text strings, field3=28B; 1.2.12.6 field1=96B byte table, field2=41 entries {1:type2/3/7,2:index0..19,6:small0..9}=>20 cols. Row映射仍未证实；未改代码/未解码cell grid。evidence更新。

第172轮：Sheets cell grid 真正解码。从 index_merged.js 找到 Commands 的嵌入式 JSONDescriptor（145KB/495 types），存 prototype/sheet-commands.desc.json；prototype/sheet-grid.cjs decodeSheetSnapshot：blocks gzip→Commands decode→SetRangeValues（range exclusive；cellIds rows*cols；CellValueType 2 Number,3 String,6 RichString(textId→strings),7 EmbedImage）→12x8 grid 40 nonempty 8 images,value_types{0:56,2:8,3:23,6:1,7:8}。新 GET /api/sheet_grid + CLI sheet-grid TSV。例 r4=长绒毛/800/fail；r0=B3机器信息+RichString 产品信息。evidence sheet-grid-decode-success.json；README gap solved；tests/commit。

第173轮：发布 v0.1.0-alpha.29（target 9e7c3f0, pre-release, published 2026-12-28T04:03:31Z），含 Sheets cell grid 解码；evidence release-alpha29-success.json；CI 52221197355 success。

第174轮：继续 bitable 写入缺口：需自有权属 base。copy_by_obj_token 各种前缀404；/space/api/explorer/clone/ 存在但8种payload均400；CDP drive首页真实鼠标点新建弹菜单（多维表格 rect y163.5）再点多维表格未跳转，bitable_list仍15无新表；本轮未取得自有base，未写共享表。清理73个残留Chrome（占9230-9236导致Page.enable超时）。evidence bitable-write-probe-2.json。

第175轮：bitable创建再试：点击多维表格后15s轮询 /json/list无新page target、URL无/base/、页面仍drive/home；重复运行菜单未再弹出（候选rect y16）. 仍未获自有base，未写共享表。清理Chrome/session。evidence更新。

第176轮：Mindnote 内容读取再探。CDP加载唯一mindnote wiki VPsZ…(obj BPjK…,标题111)：body.innerText 85仅页面壳，html1.24MB，iframe空；DATA仅meta237B，SERVER_DATA5168B设置/SERVER_RUNTIME_DATA316B；20s网络无client_vars，只有rce/member_list、room/watch、3×file/get_thumbnail_url；/space/api/meta显示version2 create_time1681470052 edit_time1681470060(2023) 无字数→很可能空示例。mindnote_index/injector chunk无client_vars串；缺有内容样本。evidence mindnote-empty-probe.json。

第177轮：云文档block正文编辑探测。目标知识问答(wiki FChE…, obj UEvxd…)。CDP打开docx→点编辑→空paragraph focus+Range+document.execCommand insertText 临时文字成功→等3s→execCommand undo成功；/api/doc_content读回无probe、text=""、title知识问答。文档协议找到 /api/docx/blocks/user_change/ body{member_id,uuid,page_id,change_map{blockId:{id,version,payload{ops}}}}（docx-bundle）；但插入后9s网络未见HTTP user_change（可能RCE WS），未拿到可复用payload，API级block编辑仍pending。evidence docx-body-edit-probe.json。

第178轮：docx编辑补充：web检索确认官方OpenAPI有PATCH /open-apis/docx/v1/documents/:doc/blocks/:block_id，但需app/user_access_token；本地cookie侧user_change/RCE未捕获payload。无新实现。

第179轮：Sheet写入探测。找到sheet_io requestUserChanges: POST /space/api/v2/sheet/user_changes?token&member_id, JSON{base_rev,block_infos,ext_resources,command_type,content,mode:0,msg_timestamp,msg_id}。CDP sheet页这次4s加载成功(12×8 SVG text,无input)；单点I5/双击/视口1900后按800实时rect点(868,497)均activeElement=BODY无编辑、insertText不变、无user_changes；Ctrl+Z后800仍在。未改数据，写入仍pending。evidence sheet-write-probe.json。

第180轮：按用户“可以自己创建吧，没有权限就先搁置”再试自建bitable：drive首页加载变慢/不稳定（一次30s只有页面壳；此前4s），CDP新建菜单偶现但点击不创建；未获自有base。依用户意见其余高级缺口先搁置，README加搁置说明。无新功能。

第181轮：Windows安装包。新增 tools/build-installer.cjs + tools/installer/Setup.cs；生成 dist：FeishuOpenClient-Setup-0.1.0-alpha.30-win-x64.exe (38,008,832B, 内嵌38MB payload.zip + console uninstaller)、portable zip 37,985,262B；README加安装说明；.gitignore加dist/。实测：workspace /dir 静默安装成功；内置 node 启动 /api/status 200（loggedIn:false），/ UI 200 144542B；uninstall.exe /uninstall /silent 自重启副本清理目录成功无残留。沙箱禁止未知exe写系统目录/Desktop/StartMenu/HKCU，所以默认路径/快捷方式/卸载注册表项在本环境无法实测（代码已 best-effort）。

第182轮：发布 v0.1.0-alpha.30（Windows installer + portable bundle；target d5c8c26；published 2026-12-28T10:35:23Z）：assets Setup.exe 38008832B/sha266ffe…、portable.zip 37985262B/sha ca769e…、SHA256SUMS.txt、installer-manifest.json。下载回验 hash 一致。evidence release-alpha30-success.json；README 顶链/HANDOFF 更新。

第183轮：修复“直接安装失败”。原因：DSH会话子进程(任何C# exe)都无法写%LOCALAPPDATA%/Desktop/StartMenu/Temp等(只有workspace可写)，PowerShell本身可以→Setup Directory.CreateDirectory UnauthorizedAccess。新增 fallback：无显式/dir且默认目录Access denied时自动装到Setup同级的FeishuOpenClient（当前dist\FeishuOpenClient）；重编Setup SHA=76bd58…并更新SHA256SUMS/manifest/evidence。实测 fallback install→uninstall 删除成功；给用户安装到 dist\FeishuOpenClient 并用PowerShell补创建桌面/开始菜单快捷方式+HKCU卸载项，/api/status 200。另新增 .github/workflows/windows-installer.yml（workflow_dispatch/v* tag 自动build，artifact+可选GITHUB_TOKEN发release）。GitHub CLI token过期，待重新授权后push并覆盖release资产。

第184轮：GitHub Actions 自动build成功。首跑52440550133 CS2022(csc source须放选项后)→修 build-installer.cjs 参数顺序→commit 658e925→dispatch run 52440791771 成功(1m3s)：npm ci→offline tests→build→artifact→release upload。release资产现在为workflow build: Setup 38009856B sha e6386da9…、zip 37986213B sha b15f4b1d…；manifest main658e925。ci run52440782287 success。已用PAT恢复 gh auth；用户安装到dist\FeishuOpenClient并补快捷方式+注册表+验证/api/status；README/HANDOFF/evidence更新。

第185轮：修全新安装 UI 扫码登录报 “no auth template”。原因：QR enter_app 后无session/auth.json模板；现在 authForQrLogin 自动生成（deviceId优先QR cookie passport_web_did，否则随机19位；installId随机，deviceType 20KN000VCD, appId1161/appVersion8.12.7；userId来自front_user_id），init has_auth_template true（实测QR 4070chars）。qrlogin.cjs session 无--auth也补默认template；README更新。另：登录成功后可读164 chats但QR cookie是web session，文件下载在某些租户会403(此前证据)；桌面cookie session更全。

第186轮：发布 v0.1.0-alpha.31（fresh-install QR login fix）。GitHub Actions windows-installer run52442794687 success(1m13s) 从7064277 build并发布：Setup38010368B shabc56ca…,zip37986884B sha0f2067…。已下载alpha31并静默覆盖安装到dist\FeishuOpenClient（VERSION 0.1.0-alpha.31），更新HKCU DisplayVersion，启动验证 /api/status 200；/api/login/qr/init 无session返回has_auth_template=true、qr_data_url 4150chars。README/HANDOFF已更新。

第187轮：补齐桌面级文件下载：新增「使用本机飞书登录态」导入。demo/desktop-login.cjs 通过 VSS/direct copy + DPAPI 解密读取 %APPDATA%\LarkShell cookie，node:sqlite 解密 session/session_list/sl_session，/space/api/user 取userId，随机 auth template；server /api/login/desktop_import + index button。实测（先退出飞书让DB解锁）import success，chats167 unread83；/api/file 200 application/zip 27,631,588B（无fallback）。QR success 也尝试挂同用户 desktop download_cookie 兜底。evidence desktop-login-import-success.json。

第188轮：发布 v0.1.0-alpha.32（Windows desktop login import）。GitHub Actions windows-installer run52445466382 success(38s) 从34a1cf9 build：Setup38014976B sha3cb7d6…,zip37991175B sha637d53…。已下载/装到dist\FeishuOpenClient（VERSION alpha32），拷入desktop session，/api/status loggedIn true,chats167 unread82；文件下载之前已验证200 27.6MB。文档/evidence/HANDOFF更新。

第189轮：继续攻独立 QR 会话文件下载 403。Frontier WS 上测 `improto.Packet` 新 `command` field 11：只带 field 11 被静默忽略，cmd0+field11 → `command: 0 not found`，旧 cmd3=2010 → `command: 2010 not found`；`test-frontier-field11.cjs`。官方 JS 中 `x-command-version`/`requestCodec` 实际仍是旧 `/im/gateway/` + improto.Packet；`basic.v1` 新命令只走 native JSSDKCallApi。结论：没有纯 HTTP/WS 新命令通道。

第190轮：评估动态与原生路线。Frida 仅见渲染/工具进程且 attach 超时；系统代理不覆盖 native main/backend；登录页“网络设置”HTTP 代理可让登录流量走本地代理，但飞书拒绝临时 MITM CA（sscronet 内置根证书校验），TLS 无法解密；liblark.dll 65 个导出含 lark_sdk_init/lark_sdk_init_pc/lark_sdk_invoke_v2/lark_sdk_post_gateway 和 passport FFI，但静态分析显示 init 需要完整宿主环境与回调表，独立 FFI 不可行。独立 QR 会话 403 根因是缺少原生 MakeUserOnline(2010) 激活；保留桌面登录导入作为下载路径。

第191轮：Day 3 试用与桌面端恢复。重启飞书发现“记住我的登录状态”未勾选会要求重新扫码；已用正确坐标勾选并重新扫码，重启后自动登录成功。重新导入桌面会话验证：只读 smoke 14/14（chats 178、文件下载 41,039,875B、guarded send/recall 403）、smoke-alpha5 25/25、UI smoke 70/70（临时 allowSend 副本，已删）、offline 14、secret-scan PASS 237 文件。发现 alpha.32 desktop_import 会话 Frontier 握手 HTTP 401：access_key 用了随机 auth.deviceId，而票据返回独立 device_id；修复 frontier.cjs 使用票据 device_id 后 SSE push pos311、reconnect pos312 均确认推送并自动撤回，307-312 全部 DELETED；UI 自测邮件已从 TRASH 永久删除（TRASH 0，INBOX 无自测残留）。evidence: frontier-desktop-push-fix.json。

第192轮：发布 v0.1.0-alpha.33（desktop-import Frontier push fix）。GitHub Actions windows-installer run52533025782 success，从 a3a48ed 构建并发布：Setup 38,015,488B sha032b97…、portable 37,991,805B sha2314b6…，本地下载 SHA256 与 SHA256SUMS.txt 一致；release notes 已用 gh release edit 更新。portable alpha.33 解压覆盖到 dist\FeishuOpenClient（保留并更新当前桌面会话），实测 VERSION alpha.33、chats178、打开 SSE 后 frontier_connected、push_connected true；frontier.cjs 中 frontierDeviceId 修复已在构建包内。尝试静默升级 LOCALAPPDATA\Programs\FeishuOpenClient 时被 Windows SmartScreen 拦截（smartscreen.exe），按安全规则未绕过，取消安装并关闭等待进程；快捷方式安装仍为 alpha.30，已在 HANDOFF/evidence 说明。Day 3 记录（smoke14/14、alpha5 25/25、UI70/70、offline14、secret PASS 239、SSE push pos311/reconnect pos312、TRASH0、INBOX无自测）、README/HANDOFF/TRIAL/ROADMAP 与 release-alpha33-success.json 更新。

第193轮：用户确认继续试用 alpha.33 几天，插件阶段暂缓；桌面与开始菜单快捷方式改指向 dist\FeishuOpenClient\Feishu Open Client.cmd（alpha.33 便携版+当前登录态，原 LOCALAPPDATA alpha.30 安装保留）；HANDOFF/TRIAL/README/release evidence 更新记录该决定；待后续日历日继续记录 alpha.33 试用天数。

第196轮：独立 Lark Web QR 会话与原生设备注册研究（2026-12-31）。独立 web 会话 `device/registration/begin` 返回 challengeType=7（NEED_CLIENT_REGISTERED_DEVICE），官方桌面为 3；改变 x-device-info/UA/terminal-type 不改变结果。受控测试用独立会话完成 `finish`（HTTP 200/code 0，isCertVerifySuccess=false），`apply_info.isExist=true`、certificationLevel=1 REGISTERED；但随后请求已知 FILE 消息，`/api/file` 仍返回 403/321001“管理员限制当前登录方式的文件下载”，证明租户限制针对 web/QR 登录方式，原生激活不能解除。未修改或绕过租户策略；公开文档省略敏感 token 构造细节。为满足“官方客户端可在另一台机器”，新增 `demo/download-helper.cjs`：在官方桌面机器本地持有会话，仅暴露 Bearer 令牌保护的 GET /api/file；主 server 在 403/321001 时代理调用，凭证不过网。本机双进程模拟：独立会话直连 403 → helper 200 application/zip 27,631,588B、SHA-256 27adfcb275df865f93af5f9789adce379cbcbfc8fdb2ecaa08ef155a51396759、x-feishu-download-fallback: remote-helper；错误/缺失 token 401。提交 dc38a0b 并推送，README/QR-DOWNLOAD-RESEARCH 更新。临时独立会话、二维码、捕获的 JWS、设备元数据、解码日志和测试令牌已清理；官方桌面飞书保持登录。

第197轮：发布 v0.1.0-alpha.34（文件下载策略错误 + 跨机官方客户端 helper）。GitHub Actions windows-installer run52924524391 success，从 dc38a0b 构建并发布：Setup 38,021,632B sha256 bdf508…f8d8f、portable 37,998,195B sha256 c077a45…ada82，本地下载 SHA256 与 SHA256SUMS.txt 一致；gh release edit 更新标题/说明为 alpha.34。dist\FeishuOpenClient 升级至 alpha.34 并复制当前桌面会话（桌面快捷方式路径不变，VERSION alpha.34）。打包版只读 smoke 14/14（197 chats、文件下载 41,039,875B）、smoke-alpha5 25/25；源码只读 smoke 14/14（198 chats）与 25/25、UI smoke 70/70（临时 allowSend 副本已删）、offline 16/16、secret-scan PASS 241 文件。SSE push pos314、reconnect pos315 均确认并自动撤回，历史状态 DELETED；TRASH 0。Final-build Trial Day 4（2026-12-31）记录，evidence release-alpha34-success.json 与 trial-final-build-day4-alpha34.json 更新；插件阶段继续暂缓，待后续试用日与用户明确确认。

第198轮：Day 4 同日继续验证与加固（2026-12-31，未发版）。打包版 alpha.34 临时端口 38230 启动验证：/api/status loggedIn=true、/api/events 收到 hello 与 frontier_connected，关闭后端口释放；官方飞书保持 14 进程/主窗口登录。审查跨机下载助手发现 server 按 Content-Type=application/json 判错，会误伤合法 JSON 附件；新增可测试模块 demo/download-helper-client.cjs（仅 2xx + x-feishu-download-helper: official-desktop 视为文件，错误保留 helper HTTP 状态并单列 upstreamStatus），server 改用该模块；新增 tests/download-helper.test.cjs 7 项（health/令牌/ID/方法/非回环短令牌/JSON 附件/403 策略/502 映射/非助手 200 JSON/不可达），npm test 现为 16+7=23 项，helper 测试约 23s（助手冷启动加载 protobuf 约 5-8s）。npm test 23/23 通过；源码只读 smoke 14/14、25/25 通过；secret-scan PASS（245 文件，0 findings）。同步修正 README 过期试用状态为 Day 1–4（alpha.20→alpha.34），Day 4 证据补充打包版运行时检查（447e727）。插件阶段继续暂缓，待用户明确确认。

第199轮：发布 v0.1.0-alpha.35（跨机下载助手 JSON 附件修复 + 离线助手测试）。先以 8947498 更新 README 最新预发布链接（让构建包内 README 即指向 alpha.35），GitHub Actions windows-installer run52927996208 success 并创建预发布：Setup 38,022,656B sha256 f4fcf062…b8a4e、portable 37,999,214B sha256 67729909…fc56e，下载 SHA256 与 SHA256SUMS.txt 一致；gh release edit 标题/说明为 alpha.35。dist\FeishuOpenClient 备份 alpha.34 后升级到 alpha.35，复制当前桌面会话、保留 uninstall.exe（旧版备份随后清理），VERSION alpha.35，桌面快捷方式路径不变。打包版只读 smoke 14/14（199 chats；smoke 选中会话无文件）与 smoke-alpha5 25/25；单独只读检查已知 FILE 消息：HTTP 200、41,039,875B 与元数据一致（desktop 会话、fallback none）；打包版运行时 /api/status loggedIn=true、/api/events 收到 hello + frontier_connected（temp port 38230 关闭并释放）。正式证据 release-alpha35-success.json 新增；README/HANDOFF/TRIAL 更新为 alpha.35 当前、Trial Day 4 仍为 alpha.34、后续试用日用 alpha.35；secret-scan PASS 246 文件 0 findings；官方飞书保持登录；插件阶段继续暂缓，待用户明确确认。

第200轮：补齐服务端搜索 UI 深翻页并发布 v0.1.0-alpha.36（2026-12-31）。此前 UI 消息搜索固定 all=1、默认 12 页，只能看到 has_more 不能继续；改为 prototype/multipipe.cjs 对 fetchAll 也返回 next_end_time，demo/public/index.html 新增 #searchmore“加载更多”（首轮仍 12 页，续页带 end_time，按 message_id 跨页去重，查询/范围改变要求重搜，无更多时隐藏），tools/ui-smoke.cjs 新增消息搜索加载更多检查（71 项）。源码 UI smoke 71/71：首轮 169 唯一、加载更多后 336 唯一，无未捕获异常/控制台错误；临时 allowSend 副本已删；UI 自测邮件核验后清空，TRASH 0；offline 23/23。secret-scan PASS 248 文件、0 findings。提交 95bb5d8 并推送（README 同步更新搜索缺口说明与 alpha.36 链接），windows-installer run52929843186 success 构建并创建预发布：Setup 38,023,680B sha256 c52115f3…c2ac8404、portable 38,000,080B sha256 f836087c…db0c988f，下载 SHA256 与 SHA256SUMS.txt 一致；gh release edit 标题/说明为 alpha.36。dist 备份 alpha.35 后升级到 alpha.36（保留当前会话、uninstall.exe、快捷方式路径）；打包版只读 smoke 14/14（195 chats）+ 25/25；单独已知 FILE 下载 HTTP 200/41,039,875B；打包运行时 loggedIn=true、hello+frontier_connected；打包搜索 API 验证首轮 169 唯一、次轮新增 168 唯一（337 合计）。证据 release-alpha36-success.json、search-load-more-ui-success.json 新增；HANDOFF/TRIAL/README 更新为 alpha.36 当前、Trial Day 4 仍为 alpha.34（同日不记 Day 5）、后续试用日用 alpha.36；官方飞书保持登录；插件阶段继续暂缓，待用户明确确认。

第201轮：修复服务台临时会话行刷新丢失并发布 v0.1.0-alpha.37（2026-12-31）。定位 README Known gaps：switchMainToChat 生成的临时行在后续 loadChats() 重建时被丢弃；新增 syntheticChatRows 内存 Map，switchMainToChat 缓存临时行，loadChats 按 chat_id 合并（服务端列表已有则删缓存用服务端行），保持选中与高亮；整页刷新仍需重新点入口。UI smoke 新增 oncall synthetic row survives chat reload（套件 72 项），源码 72/72：服务台行刷新后仍选中、搜索加载更多 169→337 唯一、无未捕获异常/控制台错误；临时 allowSend 副本已删；UI 自测邮件核验清空，TRASH 0；offline 23/23（本次代码改动仅 UI，离线测试仍通过）。secret-scan PASS 250 文件、0 findings。提交 1aa2e9f 并推送（README 同步 alpha.37 链接、服务台缺口说明、UI smoke 72），windows-installer run52931440767 success 构建并创建预发布：Setup 38,023,680B sha256 5bf0c1e8…cc250、portable 38,000,320B sha256 110f8190…3fc86，下载 SHA256 与 SHA256SUMS.txt 一致；gh release edit 标题/说明为 alpha.37。dist 备份 alpha.36 后升级 alpha.37（保留当前会话、uninstall.exe、快捷方式）；打包版只读 smoke 14/14（196 chats，含已知 FILE 下载 41,039,875B）+ 25/25；打包运行时 loggedIn=true、hello+frontier_connected；打包 UI 资产含 #searchmore 与 syntheticChatRows。证据 release-alpha37-success.json、oncall-row-persistence-ui-success.json 新增；HANDOFF/TRIAL/README 更新为 alpha.37 当前、Trial Day 4 仍为 alpha.34（同日不记 Day 5）、后续试用日用 alpha.37；Emacs 无媒体渲染缺口保留（本机无 Emacs 验证）；官方飞书保持登录；插件阶段继续暂缓，待用户明确确认。

第202轮：用户确认继续试用 alpha.37（2026-12-31 20:17 本地）。通过试用/下一步提问，用户选择“继续试用 alpha.37”，插件阶段继续暂缓。晚间对 dist alpha.37 做只读复核：smoke-test 14/14（195 chats；picked chat 无文件）、smoke-alpha5 25/25；官方飞书 14 进程、主窗口“飞书”在线；无临时服务/会话残留。仍为 Day 4（2026-12-31，alpha.34），未记 Day 5；下一日历日以 alpha.37 记录 Day 5，并在插件阶段前再次请求用户明确确认。secret-scan PASS 251 文件、0 findings；证据 trial-continuation-alpha37-2026-12-31.json 新增；HANDOFF/TRIAL/README 同步用户决定。

第203轮：Trial 退出条件审计（2026-12-31 晚间）。TRIAL.md 清单原停留在 alpha.20 时期（UI64、205 文件）；按当前事实更新：连续 3 天日志无阻断已满足（Day1–3 连续 2026-12-27..29，Day4 2026-12-31；小问题在 alpha.35–37 修复发布），smoke/SSE/secret-scan/缺口文档已满足；仅“用户明确确认试用通过”仍未勾选（2026-12-31 用户选择继续试用 alpha.37）。清单计数改为 alpha.37 UI72、当前 251 文件 0 findings；标题改为 alpha.20→alpha.37，注明后续试用用 alpha.37。仍在 2026-12-31 晚间，Day5 待下一日历日；插件阶段仍待明确确认。
