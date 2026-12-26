# 飞书 8.12 发送链路：静态与协议字段（尚未实测发送）

> 目标：为独立 Demo 的发送功能准备协议字段；**本文件没有执行任何真实发送**。
> 规则：发送类操作只在用户确认的最小范围内验证；测试前先明确提供目标 chat（建议是自己可控的测试会话）。

## 1. 两个命名的发送传输

### 1.1 当前 `im.v1` 两步发送（主窗口 UI 旧代码路径）

1. `CREATE_QUASI_MESSAGE` = 1001
   - request: `im.v1.CreateQuasiMessageRequest`
   - response: `im.v1.CreateQuasiMessageResponse` (`cid`, `entity`, `trace`)
   - 关键字段：`type` (`basic.v1.Message.Type`), `chatId`, `content` (`basic.v1.QuasiContent`),
     `rootId`, `parentId`, `shouldNotify`, `threadId`, `isReplyInThread`, `position`,
     `cid`, `isAnonymous`, `createScene`, `scheduleTime`, `uploadId` 等
2. `SEND_MESSAGE` = 2003
   - request: `im.v1.SendMessageRequest` (`cid`, `fileHandle`, `preprocessKey`, `strictSendOrder`)
   - response: `im.v1.SendMessageResponse` (`messageId`, `netCost`, `trace`)
   - 两步共享同一个 `cid`。

`basic.v1.QuasiContent` 的常用字段（字段号）：
`title=1, text=2, image=3(bytes), path=4, audio=5, duration=6, imagePath=7, imageUploadId=8,
attachments=20, fileAttachments=21, key=40, width=41, height=42, richText=50,
cardContent=60, locationContent=70, name=100, mime=101, sizeBytes=102,
fileHandle=106, fileUri=107, preprocessKey=108, mediaSource=120, ...`。

`im.v2.SendMessageRequest` / 8028 `SEND_MESSAGE_V2` 则是一步式：
字段 `type, content(basic.v1.QuasiContent), chatId, rootId, parentId, threadId, position,
shouldNotify, isAnonymous, cid, uploadId, isReplyInThread, createScene, scheduleTime, ...`；
response `messageId, netCost, trace`。

### 1.2 旧 `improto` gateway：`PUT_MESSAGE` = 5

- 来自 larkit 的协议笔记：gateway 写操作实测可用（含文本/富文本卡片）。
- requestType: `messages.PutMessageRequest`
- responseType: `messages.PutMessageResponse`
- `PutMessageRequest` 顶层字段：`type(1), content(2: PutMessageRequest.Content), chatId(3),
  rootId(4), parentId(5), cid(6), isNotified(7), sendToChat(8), version(9),
  isThreadGroupTopic(10), isAnonymous(11), isReplyInThread(12), isEncrypted(13),
  atUserIdList(14), isShare(15), aiInfoContext(16), syncToChat(17), partialReplyInfo(18),
  isSmartReply(19), isMentionDoubao(20), larkAgentContext(21), urlPreviewContext(22), ...`
- `PutMessageRequest.Content` 顶层字段含：`text(1), imageKey(2), title(3), attachments(4),
  audioKey(7), fileKey(6), fileName(11), fileMime(12), fileSize(13), richText(14),
  cardType(20), ...`。

⚠️ 旧 gateway 用 `improto.Packet` 包装，命令号来自 `improto.Command`；它与当前 `im.v1` 命名空间存在重号，
不能把 `im.v1` 的命令号直接当 gateway 的 `x-command`。

## 2. 发送前需明确的未知

- 当前 8.12 主窗口的 `CREATE_QUASI_MESSAGE(1001) → SEND_MESSAGE(2003)` 最终是由
  `[call:rust]` 本地 Rust SDK 处理，具体外部 wire 未必是 `/im/gateway`。
- 旧 `PUT_MESSAGE(5)` 的记录来自 larkit（不是我们对本人账号的实测）；若要走这条路，先用
  一个**用户指定的安全测试 chat**，发一条可撤回的测试消息并确认。
- 发送成功需要确认：`cid` 生成、目标 chat、去重、错误码与响应字段。

## 3. 下一次发送实验的最小步骤（待用户确认目标 chat）

1. 选一个安全测试 chat（最好自己和自己/测试群/文件传输助手），不要用生产群。
2. 先 `CreateQuasiMessageRequest` 的离线 JSON 与 protobuf 编码，记录字节数。
3. 在最小范围执行一次（需用户明确同意 chat 与文本）。
4. 立即读取响应 messageId；若支持，测试撤回。
5. 绝不循环发送，不记录聊天正文。

## 4. 旧 gateway PUT_MESSAGE 路由笔试验证（2026-12-26）
- 构造 messages.PutMessageRequest{type=TEXT, content.text, chatId=<random invalid>, cid} + improto.Packet(cmd=5) + 实际 trace 头，POST /im/gateway/。
- chatId=9912345678901234567（超 int64）→ HTTP 400：get invalid chatID string ... value out of range。
- chatId=1000000000000000001（在 int64 范围但不存在）→ HTTP 502：[lark.api.gateway][pb]: call kite service fail。
- 说明 PUT_MESSAGE route 存在并被正确解析；尚未用有效 chat 做过发送，也未取得成功响应。

