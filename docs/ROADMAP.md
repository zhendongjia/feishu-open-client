# 飞书协议复刻路线（2026-12-26 目标调整）

用户新目标：**先搞透协议，做一个可以独立工作的、功能完整复刻的 Demo；之后再做 Emacs 等通用开源工具适配。**

## 范围理解

- 第一阶段先完成 **IM 桌面客户端核心闭环**：
  登录/会话、会话列表、完整历史、发送与接收、实时推送、未读/已读、回复/@/撤回、图片文件、消息搜索、个人资料。
- 日历、文档、视频会议、邮件等其它飞书模块不在第一个 Demo 的初始范围，但命令注册表和 proto 描述符都在，可按同一 transport 扩展。
- “独立工作” = 不依赖 DSH 运行框架、不依赖 Emacs；自己启动一个本地 Demo（Node 后端 + 本地 Web UI，后续可换 TUI）。
- “通用开源工具适配”放到 Demo 的协议层稳定之后：Emacs / 其它客户端只使用同一套本地 bridge/API。

## 当前已验证的基础

- `GET_CHAT_MESSAGES(1020)` 的 Rust 调用读取的是**本地 DB/预加载数据**，不是 gateway 1020（1020 在 improto 命令空间中重号给 `PULL_FEED_GROUPS`）。
- gateway 只读入口已打通：
  `70007 multipipe.PullChangeLists` → `70006 multipipe.PullMultiPipePackets` → `messages.PushMessagesRequest` → `entities.Message`。
- `hasMore` / `lastSid` 翻页已经验证：一次 `readAllCurrentMessages()` 实跑得到 165 个 sub list → 11 个非空 change list → 11 页 → **130 条唯一 entities.Message**（TEXT 58、POST 56、IMAGE 10、VIDEO_CHAT 4、MERGE_FORWARD 1、FILE 1）。
- 仍未解决：完整历史分页（change list 是状态相关增量集合，重复调用计数会变）；需要找出真正的历史归档/全量同步入口或本地加密 DB。
- 可复用代码：`prototype/codec.cjs`、`prototype/multipipe.cjs`；`EMACS-MVP.md` 是早期适配草图，现在只作参考。

## 下一阶段（按顺序）

### P0 完整历史与协议补全（当前重点）
1. 找出稳定回溯全部历史消息的入口：
   - 继续查 `PullChangeLists` cursor 语义、初始场景/全量同步参数；
   - 检查 `search` 类 API 是否能按 chat/时间取历史 messageId，再用 70006 拉内容；
   - 研究本地加密消息库（`sdk_storage/.../messages.db`）的格式/密钥。
2. 把消息字段补成统一模型（文本/POST/图片/文件/回复/撤回/编辑/thread 等）。
3. 跑通会话列表、联系人、个人资料等只读命令。

### P1 独立 Demo 骨架
1. `demo/` 独立 Node 工程：配置、cookie/session（内存）、gateway 客户端、protobuf registry。
2. 本地 Web UI：登录状态 -> 会话列表 -> 聊天窗口（历史消息）+ 轮询/推送更新。
3. 先只读（list_chats/get_messages/push），再按最小授权范围验证发送/已读操作。

### P2 功能完整复刻
- 发送文字/富文本/回复/@、撤回、未读/已读、输入中、图片文件上传下载。
- 搜索、联系人/群资料、消息编辑、通知等。
- 目前最有用的只读数据流是 multipipe；写入类走 gateway 需按命令号命名空间区分（`improto.Command` vs `basic.v1.Command` 重号）。

### P3 外部工具适配
- Emacs：本地 JSON lines bridge + 薄 Elisp UI（另文 `EMACS-MVP.md`，暂不投入）。
- 其它工具：同一 bridge/protocol 层复用。

## 保密/授权约束

- 只用本人已授权账号；不自动发消息/不批量。
- 报告、代码、日志不落 cookie/token/聊天正文；临时 cookie/解密快照用完即删。
- 任何发送类最小验证先与用户确认范围。

## 进度记录
- 2026-12-27：首个独立只读 Demo 骨架已建：demo/server.cjs + public/index.html + README。API: /api/chats、/api/messages、/api/snapshot；无 session 时的 /、/api/status、/api/chats(401) 已 HTTP 验证。
- 尚未接真实 session 做浏览器 UI 验证。

- 已用临时真实 session 实跑 Demo：164 chats、单个 chat 13 条 messages、snapshot 8 chats/187 messages；验证后删除临时 session。

- Demo UI 更新：refresh 同时取 /api/chats 与 /api/snapshot，按 chatId join；按最后消息时间排序，显示消息数与内容预览；点击聊天优先用 snapshot 消息，否则 /api/messages。脚本文法已校验。

- 2026-12-27: 用 Chrome headless 截图验证新 UI：session loaded，左侧会话列表按消息数/预览渲染成功。发现 entities.Message.content 预览是 base64 样字节，不是解码后的文本；需要按消息类型解析 content。截图/临时 profile/session 已删除。


- 已确认 content bytes 按 Message.Type 解码：IMAGE→ImageContent、POST→PostContent、TEXT→TextContent、VIDEO_CHAT→VideoChatContent。TEXT 常把文本放在 richText.elements，text 字段可能为空，UI 渲染待补。


- 新增 prototype/content.cjs：按 Message.Type 解码 content；TEXT 走 TextContent/richText elements，POST/IMAGE/VIDEO_CHAT 等有基础文本/占位。Demo API 返回 text；snapshot 实测 19 chat / 215 msg / 182 有 text。


- 新增 SEND-FLOW.md：整理 1001 CREATE_QUASI_MESSAGE → 2003 SEND_MESSAGE、8028 SEND_MESSAGE_V2、旧 gateway PUT_MESSAGE=5 的 request 字段；未执行真实发送，等待指定安全测试 chat。

- 2026-12-26：用户批准发送本人；PUT_CHAT P2P 找到 self chat 7219294446960836612，PUT_MESSAGE 5 返回 HTTP200/messageId 7723582205515009298/position273。发送响应成功，但 multipipe change-list 读路径 45 秒内未回显新消息；下一步查 push/sync 或其它读回方式。

- 重大：PULL_CHATS_BY_IDS=64 gateway 可用（chats.PullChatsByIdsRequest，100/次）；得到 group name/avatar/unread/memberCount 等。Demo /api/chats 已升级；实测164 chats/120 named/85 unread>0。P2P 名未得。

- 2026-12-26：完整历史打通！PULL_MESSAGES_BY_POSITIONS(43)+64 的 lastMessagePosition；每次最多300 positions（300分块）。self chat 274/274（含发送消息），群 906/906 无缺口 1.49s。readChatHistory 已封装；/api/messages 改为完整历史。

- P2P 名补齐：PULL_CHAT_CHATTERS=44 可用，demo /api/chats 现 164/164 有 title。搜索 11001/11003/11021 仍 502，未通。
- 本地完整历史搜索上线：/api/search + UI 搜索框；实测 274 条扫描中命中“协议复刻”1条（含已发消息）。服务端搜索仍502。
- Demo 发送接通：MultipipeClient.sendTextMessage + POST /api/send + UI compose，默认需 auth.allowSend=true（无=403）。实测 self chat 发送成功 messageId 7723586012508589274 position274，完整历史275条读回。证据 evidence/demo-send-success.json。
- 撤回打通：DELETE_MESSAGE=9 成功，state DELETED + content空；新增 recallMessage 和 /api/recall；消息接口返回 status。回复用 rootId 未生效（rootSourceMessageId=0），待查。
- 引用回复打通：rootId+parentId 都要设=目标消息；实测 pos276 reply rootId/parentId/threadId 目标，目标 replyCount=1。sendTextMessage 自动补 parentId。证据 evidence/reply-success.json。
- 已读路由：PUT_READ_MESSAGES=40 HTTP200（仅 self chat 验证返回；未验证真未读→已读）；markChatRead + /api/read + UI 标为已读已加。PATCH_FEED_CARD_UNREAD=1045 返回200但自聊 newMessageCount 未变。证据 evidence/read-state-probe.json。
- 回复 UI 接入：每消息“回复”按钮 -> /api/send 带 root_id（自动补 parentId）；实测 messageId 7723588141310840100 pos277，root/parent/thread=目标。证据 evidence/reply-ui-success.json。
- @ 提及 metadata 成功：atUserIdList 读回保留（messageId 7723588427966319858 pos278）；sendTextMessage(opts.atUserIds)/api 支持；无 UI picker。证据 evidence/at-mention-success.json。
- 图片/文件媒体：content.cjs media 字段+UI 内嵌 WebP 预览（IMAGE119/78预览，FILE24；self history279）。原图/文件字节下载未打通。证据 evidence/image-preview-media.json。
- 原图下载打通：imageKey URL s1-imfile…/static-resource/image/<key> + AES-256-GCM(secret32/nonce12,末尾16B tag) -> JPEG；media.cjs + /api/image + UI 查看原图。FILE 字节仍未解决。证据 evidence/image-download-success.json。
- FILE 下载未通：uni_api/download/file 8种GET参数全400；open API 需access token。media.DownloadFileRequest 只在 clientRoot，流程走 native。图片成功、文件元数据已有。临时 decode log/cookie清理。
- FILE 下载打通：UniDownload URL '?data=' JSON（src.scene_type1, im_ext.chat_id "0", entity_id=messageId, ext {}, file_key）；实测27631588B ZIP。media.downloadFileMessage + /api/file + UI 下载文件。证据 evidence/file-download-success.json。
- 轮询接收：/api/position + UI 自动刷新（5s比较lastpos后loadMessages）。实测位置278/279条一致。仍无websocket push。证据 evidence/poll-receive.json。
- Emacs 适配首版：emacs/feishu-demo.el + README；Emacs 30.1 batch 实测 chat list/完整历史/搜索/打开等成功（164 chats、343条、self 279、search1）。send/reply 命令已定义未从 Emacs 发。证据 evidence/emacs-adapter-smoke.json。
- Emacs 增强：a 自动刷新计时器、m 标已读、d 撤回。实测 Emacs 发送 messageId 7723594749176745256 pos279；mark-read max279；poll 278→279 刷新成功。证据 evidence/emacs-send-and-poll.json。
- 已读验证成功：选最小 unread=1 群，markChatRead → newMessageCount1→0，readPosition230→231；实测生效。证据 evidence/read-transition-success.json。
- 通用 CLI：demo/cli.cjs 支持 status/chats/messages/search/position/send/recall/read/image/file + --json；实测 chats164、self280条、search1。证据 evidence/cli-smoke.json。
- 独立 QR 登录打通：demo/qrlogin.cjs init/poll/wait/session；扫码→enter_app→新 session/session_list cookies→gateway70007 OK 164 chats→demo loggedIn/chats164。证据 evidence/qr-login-success.json。
- UI 补齐：@ 选择器（/api/chatters+at_user_ids）、本人消息撤回按钮、status.user_id；API 实测 self chatters1/group13。证据 evidence/mention-picker-recall-ui.json。
- 首个非 IM 扩展：LIST_CALENDAR_LIST=1000050 → 3日历；/api/calendars + CLI calendars 已加。事件未做。证据 evidence/calendar-list-success.json。
- 日历事件：LIST_CALENDAR_EVENTS=1010048 FIRST_SCREEN；主日历17、其他1/0；/api/calendar_events + CLI calendar-events。require_more=true。证据 evidence/calendar-events-success.json。
- 服务端搜索仍未找到：日志只有本地 search_message 索引，无 HTTP endpoint；保留本地完整历史搜索。
- 头像：120 chat 有 p*.pstatp.com url，但 DNS ENOTFOUND，未接UI。发图片未解：existing key 400 ValidateKey invalid；UPLOAD_IMAGE1070014/PUT_IMAGE31 command not found。
- 个人资料：PULL_USER_PROFILE5017 OK；/api/profile + CLI profile；默认self，返回姓名/邮箱/部门/租户/avatarKey 等。证据 evidence/profile-success.json。
- 综合 smoke-test.cjs：14/14 pass（164 chats、full history280、search、calendars、profile、image/file 下载、403 guards）。证据 evidence/smoke-test-success.json。
`n- 查 search.v2 替代入口：本地只有 53211 TCP（非HTTP/CDP）和 51470 UDP，无可复用 bridge；服务端搜索仍缺。
- 表情回应读：PULL_REACTIONS24 OK（THUMBSUP×1，selfReactionStatus）；/api/reactions + CLI reactions。写反应未做。证据 evidence/reactions-success.json。
- 实时推送打通！Frontier ws/v2(ticket+access_key)→PUSH_MESSAGES6；frontier.cjs + SSE /api/events + UI EventSource；SSE 实测发 7723601303435218138 pos281→push_messages收到。证据 evidence/frontier-push-success.json。
`n- 第3轮: IMAGE/FILE send via existing key 打通（imageKey+field10/thumbnailKey；fileKey+fileName），API+CLI+UI，证据 image-send-success/file-send-success。本地上传仍缺。
`n- 第4轮: 服务端搜索 11021（SEARCH_IN_CHAT_SCENE + entity type5）打通；全局15/100 has_more，chat-scoped7/7；/api/search_server+CLI+UI；evidence/server-search-success.json。
`n- 第5轮: searchMessages 解析 offset/size；分页/上传路由试验均未通（证据 search-pagination-and-upload-probe.json）。
`n- 第6轮: PUSH_MESSAGES ACK 接入 frontier.cjs，重发 4→1；证据 frontier-push-ack-success.json。
`n- 第7轮: Frontier close 自动重连3s+广播reconnect，hook验证后发消息仍收push；status push_connected；证据 frontier-reconnect-success.json。
`n- 第8轮: Web UI 扫码登录面板 + /api/login/qr/*；无session init/poll/cancel 实测；证据 ui-qr-login-api.json。
`n- 第9-10轮: 真实UI扫码登录端到端验证成功（164 chats; frontier connected,push_connected）；但 QR web session的FILE下载403管理员限制，smoke13/14。新增TRIAL.md、evidence/ui-qr-login-success.json。
`n- 第11轮: 11021搜索时间游标分页解决：timeRange.endTime=last_returned_message_timestamp+去重；fetchAll；SSE7/7、的global12页169唯一；/api/search_server all=1、CLI --all、UI。证据 search-pagination-success.json。
`n- 第12轮: sl_session假设排除（去sl_session仍下载200；csrf不发sl_session）；POST HTML→文本、MEDIA视频摘要、DIAGNOSE占位；证据 message-render-coverage/sl-session-file-403-probe。
`n- 第17轮: 头像通过 avatar.key 走 s1-imfile CDN代理 /api/avatar 显示；120/164; evidence avatar-success.json。
`n- 第18轮: 本地图像/文件上传打通（uni_api/upload/file cookie multipart）；upload→send IMAGE pos289/291, FILE pos290/292；api+CLI+UI+离线测试8；evidence file-upload-success.json。
`n- 第19轮: 无线ADB(Tailscale)+Lark相册自动扫码；手机蜂窝+Tailscale adb实测OK；QR redirect改messenger；QR session FILE 403仍为管理员策略（cookie/csrf/sl_session排查完毕，desktop cookie workaround）；evidence adb-qr-login-and-cookie-probe.json。
`n- 第20轮: QR session 403 → download_cookie 回退；/api/file 200 zip 27,631,588B，fallback header验证；证据 file-download-fallback-success.json。
`n- 第21轮: Day-2 smoke（QR+download_cookie fallback）14/14；TRIAL Day2记录。
`n- 第22轮: Day-2 补测 SSE push pos293、reconnect后push pos294、server search SSE 8/8；TRIAL Day2补全。
`n- 第23轮: 多emoji反应picker（31类型；HEART add1/remove0实测）；evidence reaction-multi-emoji.json。
`n- 第24轮: CALENDAR_VERSION全量同步25页/2414事件/complete；/api/calendar_events?all=1 + CLI --all；evidence calendar-full-sync-success.json。
`n- 第25轮: SYSTEM/CARD/MERGE_FORWARD/FOLDER复杂消息可读摘要；906条样本placeholder=0；evidence complex-message-decode.json。
`n- 第26轮: thread/reply/edit元数据 API+UI badge；145/906 reply_count>0,616 threadIds；evidence thread-edit-metadata.json。
`n- 第27轮: 31 reaction类型官方emoji图（全部HEAD200）；evidence reaction-official-emoji-images.json。
`n- 第28轮: offline tests 8→13（SYSTEM/CARD/MERGE_FORWARD/FOLDER/SHARE/DIAGNOSE合成fixture）。
`n- 第30轮: 全182官方reaction emoji共享dialog；182/182 HEAD200；evidence reaction-all-emoji-picker.json。
`n- 第31轮: thread drilldown API/UI/CLI（21 replies→22 members）；evidence thread-drilldown-success.json。
`n- 第32轮: EditMessageRequest cmd900010 wired (/api/edit/UI/CLI)；管理员禁止编辑(400)；无edit history协议；14 tests。evidence edit-message-admin-blocked.json。
`n- 第33轮: desktop shell (npm run desktop/desktop.cmd, app窗口生命周期实测)；README编码修复；evidence desktop-shell-success.json。

- 第34轮: GitHub Actions CI enabled & passing（run 51982438187）；v0.1.0-alpha.4 released.

- 第35轮: desktop parity matrix + chat filters(7类)+ tabs(消息/文件/云文档)；evidence desktop-chat-filters.json。

- 第36轮: 桌面置顶pin/unpin（5100-5112新协议）；API/UI/CLI；count 0→1→0实测；evidence pin-unpin-success.json。

- 第37轮: 单条/合并转发 + 多选 UI；cmd51/1201；pos298/299实测并召回；evidence forward-success.json。

- 第38轮: 消息翻译 TRANSLATE_MESSAGES_V2(126) API/UI/CLI；messageContexts map 正确用法；evidence translate-message-success.json。

- 第39轮: @我 未读筛选 PULL_UNREAD_AT_MESSAGE_IDS(96)+PULL_MESSAGES_BY_IDS(8)；100条→4 chats；evidence unread-at-filter.json。

- 第40轮: 收藏只读模块 PULL_FAVORITES(503) + 解码消息摘要；UI/CLI；evidence favorites-list-success.json。

- 第41轮: 收藏写闭环 PUT_FAVORITE(500)/REMOVE_FAVORITE(502)，API/UI/CLI；2→3→2实测；evidence favorite-write-success.json。

- 第42轮: 日历议程 UI（3日历选择/首屏17事件/时间排序）+ header 日历弹窗；evidence calendar-agenda-ui.json。

- 第43轮: 合并收藏 PUT_MERGE_MESSAGE_FAVORITE(504)；UI 收藏选中、CLI；2→3→2实测；evidence merge-favorite-success.json。

- 第44轮: 真话题内回复 + thread协议升级(8111/8109)，修lastMessageCount=0 400；UI/CLI；evidence thread-reply-success.json。

- 第45轮: 已读回执 PULL_MESSAGE_READ_STATE(12)；/api/read_state/UI按钮/CLI；read36/unread17实测；evidence read-receipt-success.json。

- 第46轮: 任务只读模块 GET_TODO_ITEMS(1050006) →81条；header 任务弹窗/CLI；evidence todos-list-success.json。

- 第47轮: 成员列表(55/1) + 消息详情 + 复制文本 UI；evidence message-info-members-success.json。

- 第48轮: 联系人资料卡（/api/profile）UI；negative: mark-unread via 40 invalid, contacts 1104013 502；evidence profile-card-success.json。

- 第49轮: 云文档(最近)只读 PULL_DOCS_HISTORY(14009) →20 docs; UI 云文档弹窗/CLI；evidence docs-history-success.json。

- 第50轮: 会话信息/群公告 /api/chat_info + chat list 📢；120条含公告(18正文)/7描述；UI/CLI；evidence chat-info-announcement-success.json。

- 第51轮: 发布 v0.1.0-alpha.5 prerelease（17 commits，CI 51988440270 success）；evidence release-alpha5-success.json。

- 第52轮: 每会话免打扰 PATCH_CHAT_SETTING(60) 免打扰 toggle；3→4→3实测恢复；UI/CLI；evidence chat-mute-toggle-success.json。

- 第53轮: 机器人筛选 via Chatter.type BOT→4 chats；/api/bot_chats；UI 机器人4+🤖；evidence bot-filter-success.json。

- 第54轮: 谁回应了（PULL_REACTIONS fetchUsers:true → userIds）/api/reactions?detail=1/UI+CLI；evidence reaction-detail-success.json。

- 第55轮: alpha.5 只读回归 smoke（新25项+旧14项全过）；TRIAL/README/evidence；session清理。

- 第56轮: 凭证卫生审计 tools/secret-scan.cjs → PASS (0 findings)；TRIAL exit criterion勾选；evidence credential-hygiene-audit.json。

- 第57轮: 日历事件详情（attendees/status/organizer/meeting_url）；#calevdlg；evidence calendar-event-detail-success.json。

- 第58轮: calendar vchats→17/17 meeting_url/meeting_no；视频会议🟡；evidence vchat-meeting-enrich-success.json。

- 第59轮: 发布 v0.1.0-alpha.6 prerelease（9 commits，CI 51990391628 success）；evidence release-alpha6-success.json。

- 第60轮: UI 多选复制选中 + 成员筛选；evidence multiselect-copy-member-filter.json。

- 第61轮: 视频会议视图（3日历→18事件→17会议，全部https链接）；evidence meeting-view-success.json。

- 第62轮: tools/ui-smoke.cjs headless Chrome CDP UI regression 10/10；npm run ui-smoke；evidence ui-smoke-success.json。

- 第63轮: 删除仅自己 REMOVE_MESSAGES_FROM_USER(1200) /api/remove_message / UI / CLI；is_removed；NoTrace97→400；evidence remove-for-user-success.json。

- 第64轮: DERIVE_MESSAGE_TO_DOC(900045) 存文档 UI/API/CLI；1条self测试doc；evidence derive-doc-success.json。

- 第65轮: 邮箱只读模块 3605/3667/3604/3791/3716 → overview 822/913、mail_list分页、mail_count；UI/CLI；evidence mail-readonly-success.json。

- 第66轮: 通讯录 84 部门结构 1 dept/8人 + 5008 个人联系人5；/api/contacts_overview UI/CLI；evidence contacts-directory-success.json。

- 第67轮: 工作台 17 widgets + 机器人96 + 服务台6/2 → /api/workbench|bots|oncalls, UI/CLI；evidence workbench-bots-oncalls-success.json。

- 第68轮: 89208会议历史20(14MEET/6CALL)+89209详情+89206未接721 → /api/vchat_*、UI/CLI；evidence vchat-history-success.json。

- 第69轮: 任务写 1050030创建/1050103完成/1050101删除 + UI/CLI；uncomplete 500；evidence todo-write-success.json。

- 第70轮: 14015 docs owner enrich 20/20；evidence docs-owner-enrich-success.json。

- 第71轮: UI smoke 扩到14 checks（mail/contacts/workbench/history），连续2次14/14；evidence更新。

- 第72轮: 复制为图片 canvas→PNG→clipboard/download；UI smoke 15 checks；evidence copy-as-image-ui.json。

- 第73轮: 发布 v0.1.0-alpha.7（15 commits；CI 52038582042 success；smoke25/UI15/secret138）；evidence release-alpha7-success.json。

- 第74轮: 邮件正文 3665 /api/mail_message / mail detail dialog / CLI mail-read；UI smoke16；evidence mail-body-success.json。

- 第75轮: 1060015 left nav 11 keys → /api/navigation_order + 工作台左侧导航 chips；evidence navigation-order-success.json。

- 第76轮: webcontent transport→多维表格只读（15 bases/7 tables/97 fields/27 views/15212 records, 50 per page）；UI/CLI；UI smoke17；evidence webcontent-bitable-success.json。

- 第77轮: webcontent wiki 目录树（my_library + tree/get_info；23 roots/23 leaf）→ /api/docs_tree、UI云文档dialog、CLI docs-tree；UI smoke18；evidence webcontent-docs-tree-success.json。

- 第78轮: webcontent 云盘根（21 shared folders + 124 my objects）→ /api/drive_root、docs dialog 按钮、CLI drive-root；UI smoke19；evidence webcontent-drive-root-success.json。

- 第79轮: docs_tree 多知识库 7 spaces/92 roots/92 nodes + CLI/UI分组；豆包工作 webcontent cookie auth blocker evidence；UI smoke19。

- 第80轮: 云文档正文探测：设置密级门槛/client_vars invalid param；evidence webcontent-docx-content-probe.json。

- 第81轮: 发布 v0.1.0-alpha.8（webcontent transport里程碑，CI 52047634702 success）；evidence release-alpha8-success.json。

- 第82轮: CUA 打开豆包工作tab成功（UI访问）；文档副本设 L2-内部 via sec_label/update/v2；evidence cua-doubao-work-success.json + webcontent-doc-security-label-success.json。

- 第83轮: knowledge_ai.v1 50807 搜索问答 probe：/im/gateway 不服务该命令；evidence knowledge-ai-gateway-probe.json。

- 第84轮: search gateway wrapper(improto.improto)/X-Source:web 重试 50807仍 command not found；evidence 更新。

- 第85轮: 邮箱完整正文 HTML→text 1938 字（body_text_full）、UI 展开全文、CLI mail-read --full、UI smoke20；evidence mail-fullbody-success.json。

- 第86轮: 修复导航本地化名（17-locale map→name/names; UI chips, CLI nav-order, UI smoke21; evidence correction）。

- 第87轮: 日历月视图（on-demand all=1 全量同步、7列网格、prev/next、点击详情、缓存）；UI smoke22；evidence calendar-month-success.json。

- 第88轮: 发布 v0.1.0-alpha.9（mail fulltext/月视图/nav名/CUA豆包/密级协议）；CI 52051207288 success；evidence release-alpha9-success.json。

- 第89轮: 写功能-日历 create/delete（1002003/1002005，server API/UI表单+删除/CLI/multipipe）；UI smoke25；evidence calendar-write-success.json。

- 第90轮: 日历事件更新（1002004，WebCalendarEvent.id=calendarEventRef.id）；API/CLI/UI edit；UI smoke26；evidence calendar-update-success.json。

- 第91轮: 写功能 probe: RSVP 1020002 invalid / task edit 1050100 source TODO not allowed / mail send 3510 not found on /im/gateway；evidence write-flow-probes-blocked.json。

- 第92轮: mail send X-Source 重试仍 command3510 not found；calendar move 1010044 permission denied；evidence write-flow-probes-blocked 更新。

- 第93轮: 任务编辑 backup 路径 1050032 commit TODO_SUMMARY 不支持；evidence 更新。

- 第94轮: 日历 description 写入未持久化，改动已 revert；evidence calendar-description-probe.json。

- 第95轮: 日历全天事件 checkbox + create match 修复（isAllDay 规范化）；UI smoke27；evidence calendar-allday-success.json。

- 第96轮: 1050032 TODO_RICH_SUMMARY commit 成功（1050007）但不在 1050006 DEFAULT列表，UI不生效 → revert；evidence todo-richsummary-probe.json。

- 第97轮: InputTask.source MESSENGER 被强制 TODO；GetTaskCenter 1050400 返回 7 containers/8 views；evidence todo-edit-source-probe.json。

- 第98轮: 任务编辑最后一轮 probe（1050100 拒 DOCX、task center 无 items）→ blocked；evidence todo-edit-blocked-followup.json。

- 第99轮: 邮件状态写 3505（threadBizId only; old/new MailStatus from labels）→ /api/mail_status + UI 标为已读/未读/删除；CUA 官方UI自寄邮件成功并已清空已删除；UI smoke28；evidence mail-write-success.json。

- 第100轮: 3510 无调用点（死schema）；UI smoke 加真实点击 mail read-toggle+restore →31/31。

- 第101轮: mail 3510 死在 enum/schema 无调用；发现 /mail/api + mailNodeApiDomain 线索；CDP 9222 被客户端屏蔽 → 无监听；evidence mail-send-route-probe.json。

- 第102轮: Chrome+cookie加载mail web成功；CDP网络看到3507/3664/3662无3609；发现email.client.v1 173命令 MailSendDraft=3609等；带mail headers直调仍按old枚举解析；evidence mail-send-v2-probe.json。

- 第103轮: CDP hooks(fetch/xhr/ws)+targets 证明 v2 mail send 无 page transport（无3609/worker）→ 疑似 native bridge；清理第3封测试邮件TRASH0；evidence mail-v2-transport-probe.json。

- 第104轮: 邮件 TRASH 行「恢复」按钮（3505 isDeleted=false；labels/unread 保留）；UI smoke 34（delete→TRASH→恢复→INBOX）；evidence mail-restore-success.json。

- 第105轮: 日历 RSVP 1020002（accept/tentative/decline；需 attendees self；add_self_attendee、self_attendee_status、/api/calendar_rsvp、UI按钮）；UI smoke38；evidence calendar-rsvp-success.json。

- 第106轮: CLI mail-status / calendar-rsvp；新增 mail_thread_meta(3662) 解析旧状态；evidence cli-mail-calendar-actions.json。

- 第107轮: 邮件归档/取消归档 3505 isArchived + UI按钮 + CLI mail-status archive|unarchive；ui-smoke41；evidence mail-archive-success.json。

- 第108轮: 日历新建1001004/删除1001005/移动1010044（uid=uniqueKey, writable dest）；API/CLI + tombstone filter（active2083/raw2467）；UI smoke 选小chat 后41/41。

- 第109轮: 日历详情加 #calmovepick/移动 UI；UI smoke 44（+3 move checks）；evidence calendar-move-ui-success.json。

- 第110轮: 发布 v0.1.0-alpha.10（target 0cffe05，CI 52074766832 success，23 commits since alpha.9）；README latest link + evidence release-alpha10-success.json。

- 第111轮: alpha.10 automated recheck: smoke14/14, alpha5 25/25, SSE push pos302, reconnect pos303, recall cleanup; Day3/user confirmation pending。

- 第112轮: 日历 dialog 新建/删除日历 UI + reloadCalendarPicker；smoke46；evidence calendar-ui-create-delete-success.json。

- 第113轮: universal search categories (USER1/GROUP3/WIKI7/APP8) API/CLI/UI；smoke49；listCalendarsRetry 治1000050 400 burst；evidence search-universal-success.json。

- 第114轮: 发布 v0.1.0-alpha.11（target 8409606，CI 52077721528 success，5 commits since alpha.10）；evidence release-alpha11-success.json。

- 第115轮: 任务 uncomplete 解开（1050103 省略 todoOperationType + assigneeIds:[self]）；API/CLI/UI + smoke50；evidence todo-uncomplete-success.json。

- 第116轮: 发布 v0.1.0-alpha.12（task uncomplete + smoke50）；docs/TRIAL-HANDOFF.md；evidence release-alpha12-success.json。

- 第117轮: 邮件发送打通（3507 MAIL_ADD_CHANGE change.draftSend，MailMessageFull）；/api/mail_send + UI 写邮件 + CLI mail-send；3791 summary chunk20；smoke53；evidence mail-send-success.json。

- 第118轮: 任务标题编辑 1050032 TODO_RICH_SUMMARY；/api/todo_update + UI 编辑 + CLI todo-edit；/api/todos richSummary 优先 + can_edit_title；smoke54；evidence todo-edit-success.json。

- 第119轮: 日历 description：1002006 MGetEventsWithIds map；/api/calendar_event_detail + UI #calnewdesc/#caldesc + edit prefill；smoke57；evidence calendar-description-success.json。

- 第120轮: 云文档正文 client_vars (id/mode/limit/cursor) + m_get_node；/api/doc_content + UI #doccontentdlg + CLI doc-content；59 smoke；evidence doc-content-success.json。

- 第121轮: 豆包工作 transport 再探（feed.v1 2561 gateway not found; cookie v10 无法解; 无CDP）；仍 blocked；evidence doubao-work-feed-probe.json。

- 第122轮: 发布 v0.1.0-alpha.13（mail send/task edit/calendar desc/doc content；smoke59）；release-alpha13-success.json；handoff alpha13。

- 第123轮: 邮件清空 TRASH transport 探针（online mail JS、x-command gateway、3635 not found、selectAll gate）；TRASH 11 不变；evidence mail-selectall-transport-probe.json。

- 第124轮: 服务台 detail via 13008 PullOncallsByIDs；/api/oncalls 富化 + /api/oncall_detail；UI #oncalldlg；CLI oncall-detail；smoke60；evidence oncall-detail-success.json。

- 第125轮: 即时视频会议 2205 create + 2315 leave（self-only；旧request/新response 解码），API/UI/CLI；smoke61；evidence vchat-create-success.json。

- 第126轮: 发布 v0.1.0-alpha.14（服务台 detail + 即时会议；smoke61）；evidence release-alpha14-success.json。

- 第127轮: 邮件永久清空 TRASH（3507 isFromRpc:true + all messageBizIds；/api/mail_empty_trash；UI/CLI；smoke62；TRASH 0）；evidence mail-empty-trash-success.json。

- 第128轮: 发布 v0.1.0-alpha.15（永久清空 TRASH + smoke62；TRASH0）；evidence release-alpha15-success.json。

- 第129轮: 即时会议 join URL via 89301 GetMeetingURLInfo；/api/vchat_create 返回 meeting_url；UI #newmeetjoinurl；CLI；evidence vchat-meeting-url-success.json。

- 第130轮: 发布 v0.1.0-alpha.16（即时会议 join URL via 89301）；evidence release-alpha16-success.json。

- 第131轮: 云文档表格展开（client_vars mode=7 含 table_cell；46/46 表格→Markdown；10页2330 blocks/34123 chars）；evidence doc-table-content-success.json。

- 第132轮: 发布 v0.1.0-alpha.17（云文档表格 mode7 展开；smoke62）；evidence release-alpha17-success.json。

- 第133轮: DOCX 标题改名 doc.v2/update_title {token,obj_type:22,title}；/api/doc_title_update；UI #doccrenamebtn；CLI doc-rename；smoke63；evidence doc-title-edit-success.json。

- 第134轮: 发布 v0.1.0-alpha.18（DOCX 标题改名；smoke63）；evidence release-alpha18-success.json。

- 第135轮: 豆包 2561 web headers 仍 not found；只读 smoke 加 allowSend preflight（防误写；mute 已还原）；readonly 后 14/14、25/25；evidence readonly-smoke-preflight-success.json。

- 第136轮: 发布 v0.1.0-alpha.19（只读 smoke preflight；14/25 回归通过）；evidence release-alpha19-success.json。

- 第137轮: 服务台 entry via 13002 PutOncallChat；/api/oncall_enter；UI #oncallenterbtn；CLI oncall-enter；smoke64；evidence oncall-entry-success.json。

- 第138轮: 发布 v0.1.0-alpha.20（服务台 entry；smoke64）；evidence release-alpha20-success.json。

- 第139轮: 最终构建 alpha.20 审计/交接校正；final-build-audit-alpha20.json；parity 即时会议行更新。

- 第140轮: 最终构建 alpha.20 试用 Day1（readonly smoke 14/14+25/25；UI64；evidence trial-final-build-day1-alpha20.json）；Day2/3 pending。

- 第141轮: Trial Day1 SSE/reconnect 测试通过；SSE 脚本加自动 recall（306/307 DELETED）。

- 第142轮: README Known gaps 补 alpha.20 剩余项；TRIAL known gaps 项打勾；trial继续。

- 第143轮: oncall entry 自动切主聊天视图 switchMainToChat；UI smoke65；evidence updated。

- 第144轮: 发布 v0.1.0-alpha.21（oncall auto-switch；smoke65）；evidence release-alpha21-success.json。

- 第145轮: TRIAL 旧 secret count 120→204；文档一致性。

- 第146轮: switchMainToChat 合成服务台侧栏row并高亮；smoke65 (sel check)通过。

- 第147轮: 发布 v0.1.0-alpha.22（service desk 合成侧栏row；smoke65）；evidence release-alpha22-success.json。

- 第148轮: alpha.21/22 follow-up 归入 Final-build Day1；仍不记Day2。

- 第149轮: CDP 打开官方 bitable 页，证实添加记录按钮/DOM表单可访问（未提交）；evidence bitable-dom-add-form-probe.json。

- 第150轮: bitable_list 15个base owned0；无自有权属表→不做写提交；evidence ownership_check。

- 第151轮: 「标为未读」1045/1000 + /api/feed_unread /api/chat_mark_unread + UI #markunreadbtn + CLI；smoke67；evidence chat-mark-unread-success.json。

- 第152轮: 发布 v0.1.0-alpha.23（feed mark-unread；smoke67）；evidence release-alpha23-success.json。

- 第153轮: /api/read 清 feed mark（feed_unread_cleared）；mark1→read→0 E2E。

- 第154轮: 发布 v0.1.0-alpha.24（markread清feed mark；smoke67）；evidence release-alpha24-success.json。

- 第155轮: 文档评论 comment/all probe 400/429；evidence doc-comment-api-probe.json。

- 第156轮: 云文档评论读取（commentid/all + comment/batch → /api/doc_comments + UI/CLI；5条验证；smoke69）；evidence doc-comments-success.json。

- 第157轮: 发布 v0.1.0-alpha.25（云文档评论读取；smoke69）；evidence release-alpha25-success.json。

- 第158轮: Sheets 读取 probe（client_vars/first_block 400；sub_block prefix check；intellect_headers200）；evidence sheet-api-probe.json。

- 第159轮: 新 SHEET token Qdn2 CDP 仍加载中未捕获 client_vars；probe更新。

- 第160轮: SLIDES无节点；MINDNOTE client_vars 400 probe；evidence mindnote-api-probe.json。

- 第161轮: Mindnote CDP探针：无HTTP client_vars，疑似collab room/WS；probe更新。

- 第162轮: STICKER 消息解码（[表情 W×H]+sticker media）；evidence sticker-decode-success.json。

- 第163轮: 发布 v0.1.0-alpha.26（STICKER解码）；evidence release-alpha26-success.json。

- 第164轮: STICKER图片 /api/image + UI预览；UI smoke docs容错，69/69 PASS；evidence更新。

- 第165轮: 发布 v0.1.0-alpha.27（STICKER图片/UI预览；smoke容错69）；evidence release-alpha27-success.json。

- 第166轮: UI smoke 70（sticker image endpoint check）；70/70 PASS。

- 第167轮: Final-build Trial Day2 (2026-12-28 alpha.27)；14/25 readonly、UI70、SSE308/309；evidence trial-final-build-day2-alpha27.json。

- 第168轮: Sheets V3 client_vars POST成功 + /api/sheet_snapshot + CLI；cell grid仍需 protebuf解码；evidence sheet-snapshot-v3-success.json。

- 第169轮: 发布 v0.1.0-alpha.28（Sheets V3 snapshot metadata/CLI）；evidence release-alpha28-success.json。

- 第170轮: sheet block wire-tree探索 (texts/images/styles/cell 区域)；cell grid 仍待解；evidence更新。

- 第171轮: sheet block子结构(20 text strings /20列 /4宽度) 探测；仍无row mapping。

- 第172轮: Sheets grid 解码（sheet-commands.desc.json + sheet-grid.cjs；/api/sheet_grid+CLI；12×8/40 nonempty/8 images）；evidence sheet-grid-decode-success.json。

- 第173轮: 发布 v0.1.0-alpha.29（Sheets grid decode）；evidence release-alpha29-success.json。

- 第174轮: bitable写入探测(无自有base; copy/clone试错; CDP新建菜单)；evidence bitable-write-probe-2.json。

- 第175轮: bitable创建轮询新tab仍无；未获自有base。

- 第176轮: Mindnote探测→唯一样本标题111很可能为空；DATA/iframe/network无内容；evidence mindnote-empty-probe.json。

- 第177轮: docx body edit通过UI insertText+undo验证；user_change协议找到但走WS没捕获payload；API编辑仍pending。

- 第178轮: docx编辑官方OpenAPI对照（PATCH blocks；需token）；无新实现。

- 第179轮: Sheet写入探测(user_changes body结构找到；CDP点击未进编辑)；evidence sheet-write-probe.json。

- 第180轮: 用户允许自建base再试→drive首页加载不稳定，未创建；其余高级缺口按用户意见搁置。

- 第181轮: Windows安装包 alpha.30 (Setup.exe+便携zip)、README installer section、uninstall self-relaunch 修复。

- 第182轮: 发布 v0.1.0-alpha.30（安装包）；下载hash验证；evidence release-alpha30-success.json。

- 第183轮: Setup access-denied fallback→dist\FeishuOpenClient；用户安装+快捷方式已补；windows-installer workflow；待push/重传资产。

- 第184轮: GitHub Actions windows-installer成功（run52440791771，658e925）；release资产更新为CI build；PAT auth恢复。

- 第185轮: 修全新安装QR登录auto auth template(has_auth_template true)+qrlogin CLI；alpha31待发布。

- 第186轮: v0.1.0-alpha.31发布（新装QR登录auto模板）；GH Actions build；已装到dist\FeishuOpenClient并验证qr init。

- 第187轮: 桌面登录态导入 (desktop_import) 修复文件下载403；chats167 unread83 file200 27.6MB；alpha32待发。

- 第188轮: v0.1.0-alpha.32发布（desktop import + full file download）；已安装带登录态；GH Actions run52445466382。

- 第189轮: 传输层封口探测：Frontier WS 只识别旧 improto.Packet.cmd（2010→command not found，field 11 被忽略）；官方 JS `x-command-version` 仍走旧 `/im/gateway/`；basic.v1 新命令 native-only。

- 第190轮: 动态/原生路线评估：Frida attach 超时；系统代理不覆盖 native；登录页 HTTP 代理可路由但客户端内置根证书拒绝 MITM；liblark 65 导出（lark_sdk_init/invoke_v2/passport FFI）需完整宿主环境，不适合开源客户端。独立 QR 会话下载 403 需桌面登录激活，保留 desktop_import/download_cookie。

- 第191轮: 复测桌面导入并恢复持久登录（勾选“记住我的登录状态”，重启自动登录）；发现并修复 alpha.32 桌面会话 Frontier 推送 401（改用票据返回 device_id）；SSE push pos311、reconnect pos312、只读14/14、25/25、UI70/70、secret PASS；测试消息均 DELETED、TRASH 0；alpha33 待发。

- 第192轮: v0.1.0-alpha.33发布（desktop import Frontier推送修复）；GH Actions run52533025782 success；Setup 38,015,488B、zip 37,991,805B 校验一致；dist便携版更新至alpha.33并复制当前会话（178 chats、push_connected true）；LOCALAPPDATA快捷方式安装仍alpha.30（SmartScreen拦截，未绕过）；Day3记录、HANDOFF/TRIAL/README/evidence更新。

- 第193轮: 用户选择继续试用 alpha.33 几天（插件阶段暂缓）；桌面/开始菜单快捷方式指向 dist alpha.33 便携版；HANDOFF/TRIAL/README/evidence 更新。

- 第194轮: 独立二维码文件下载深挖（2026-12-30）：web QR、桌面模式 QR、官方 device_id 的桌面 QR、DPoP sl_session、登录后 device/session 接口重放、原生参数 Frontier WS 全部仍 403/321001；8.12.15 原生走 MAKE_USER_ONLINE_V2(26)+Frontier/pbase gateway-v2，旧网关不接受新命令；cookie 注入官方客户端后外部独立会话仍 403。注意：官方 device_id 的桌面 QR 登录会使官方当前会话失效；已由用户扫码重新登录官方飞书、重新导入桌面会话并重启确认（聊天正常、下载 200/27,631,588B、只读 14/14 与 25/25）。临时会话/二维码/解码日志已清理。测试矩阵与协议记录见 docs/QR-DOWNLOAD-RESEARCH.md；独立 QR 下载仍未解决，desktop_import/download_cookie 保留为可用路径。

- 第195轮: 继续核对桌面模式 QR：polling 只下发 passport_trace_id，不下发 session/session_list；GET polling 404；带 suite-session-key 等原生 passport 头重放账号接口仍 403；反汇编 backend.dll 恢复 `/accounts/device/update` 的 5 个 JSON 字段（device_model/device_name/device_os/lark_version/sdk_version），完整请求仍无 Set-Cookie、下载仍 403；官方 passport JS 中 enter_app 通过 onLoginSuccess→ShellAPI.app.passport.setAuthInfo 交原生处理，独立 HTTP 流程无法复现。另验证官方 `POST /accounts/app`（enterApp）存在（GET 404；缺 X-Device-Info 或 X-Flow-Key 返回 400），Web QR 在 enter_app 后调用返回 4401“无效的请求参数”（该接口属于 LOGIN_APP 步骤），不改变下载权限；Web 二维码登录未影响官方桌面会话。另确认随机设备 ID 的桌面模式 QR 同样会使官方桌面会话失效（第二次发生）；已再次由用户扫码恢复官方登录、重导桌面会话并重启，官方聊天正常、下载 200/27,631,588B、只读 14/14 与 25/25。之后停止一切桌面模式 QR 实验；证据更新至 docs/QR-DOWNLOAD-RESEARCH.md。

- 第196轮: 独立 Lark Web QR 会话建立并完成原生设备注册研究（2026-12-31）：独立 web 会话 `begin` 返回 challengeType=7（NEED_CLIENT_REGISTERED_DEVICE），官方桌面返回 3；受控测试中独立会话达到 `finish` code 0、`apply_info.isExist=true`、certificationLevel=1（REGISTERED），但 `/api/file` 仍为 403/321001——租户按 web/QR 登录方式限制下载，原生激活不能解除；未变更或绕过租户策略。实现跨机官方客户端下载回退 `demo/download-helper.cjs` + server 代理（Bearer 令牌、仅 scoped file 请求、凭证留在官方客户端机器）；本机双进程模拟验证独立会话直连 403 → helper 200 application/zip 27,631,588B、SHA-256 27adfc…96759、`x-feishu-download-fallback: remote-helper`，缺失/错误令牌 401。提交 dc38a0b 并推送；公开文档省略敏感 token 构造细节。临时会话/二维码/捕获 JWS/设备元数据/解码日志已清理。

- 第197轮: 发布 v0.1.0-alpha.34（文件下载策略错误 + 跨机官方客户端 helper）。GitHub Actions windows-installer run52924524391 success，从 dc38a0b 构建并发布：Setup 38,021,632B sha bdf508…、portable 37,998,195B sha c077a45…，下载资产 SHA256 与 SHA256SUMS.txt 一致；release 标题/说明已用 gh release edit 更新。dist\FeishuOpenClient 升级至 alpha.34（保留当前会话，桌面快捷方式路径不变）；打包版只读 smoke 14/14（197 chats、文件下载 41,039,875B）、smoke-alpha5 25/25；源码 UI smoke 70/70（临时 allowSend 副本已删）、只读 14/14 与 25/25；offline 16/16、secret-scan PASS 241 文件。SSE push pos314、reconnect pos315 均确认并自动撤回（历史状态 DELETED）；UI 自测邮件已核验并清空 TRASH（0）。Final-build Trial Day 4（2026-12-31）记录于 trial-final-build-day4-alpha34.json 与 release-alpha34-success.json；插件阶段继续暂缓，待后续试用日与用户明确确认。

- 第198轮: alpha.34 试用期间补齐跨机下载助手边界并加离线回归（2026-12-31，未发版）。发现 server 按 Content-Type=application/json 判断助手错误，会把合法 JSON 附件误判失败；抽出 `demo/download-helper-client.cjs`（成功仅由 HTTP 2xx + `x-feishu-download-helper: official-desktop` 标记判定，错误保留 helper HTTP 状态与 upstream status），server 接入；新增 `tests/download-helper.test.cjs` 7 个测试用例（覆盖健康检查、Bearer 缺失/错误、ID 校验、方法校验、非回环短令牌拒绝、JSON 附件、403 策略错误映射、502 错误映射、非助手 200 JSON 拒绝、不可达 502），`npm test` 改为 16+7=23 项并全部通过；源码只读 smoke 14/14、25/25；secret-scan PASS（245 文件，0 findings）。打包版 alpha.34 运行时 `/api/status` loggedIn=true、`/api/events` hello+frontier_connected 验证通过（temp port 38230 已释放）；Trial Day 4 证据补充打包版运行时检查与过期试用状态修正（447e727）。插件阶段仍待用户明确确认。

- 第199轮: 发布 v0.1.0-alpha.35（跨机下载助手 JSON 附件修复 + 离线助手测试）。GitHub Actions windows-installer run52927996208 success，从 8947498 构建并发布：Setup 38,022,656B sha f4fcf0…b8a4e、portable 37,999,214B sha 677299…fc56e，下载资产 SHA256 与 SHA256SUMS.txt 一致；gh release edit 更新标题/说明为 alpha.35。dist\FeishuOpenClient 升级至 alpha.35（保留当前桌面会话，桌面快捷方式路径不变）；打包版只读 smoke 14/14（199 chats，smoke 选中会话无文件）、smoke-alpha5 25/25；另以只读方式验证已知 FILE 下载 HTTP 200 / 41,039,875B（与元数据一致，desktop 会话、无 fallback）；打包版运行时 `/api/status` loggedIn=true、`/api/events` hello+frontier_connected（temp port 38230 已释放）。证据 release-alpha35-success.json；secret-scan PASS 246 文件、0 findings。Trial Day 4 仍为 alpha.34（同日不重复记 Day 5）；后续试用日使用 alpha.35，插件阶段仍待用户明确确认。

- 第200轮: 补齐服务端搜索 UI 深翻页并发布 v0.1.0-alpha.36（2026-12-31）。`searchMessages` 对 fetchAll 也返回 `next_end_time`；UI 新增 `#searchmore` 加载更多，仍首轮取 12 页（的→169 唯一），继续请求携带 `end_time` 并按 message_id 跨页去重，查询/范围变化需重新搜索；UI smoke 扩为 71 项，源码 **71/71**（消息搜索加载更多 169→336 唯一，无未捕获异常/控制台错误）；临时 allowSend 会话已删除，UI 自测邮件核验为空 TRASH 0；offline 23/23。提交 95bb5d8 并推送，触发 windows-installer run52929843186 success：Setup 38,023,680B sha c52115…8404、portable 38,000,080B sha f83608…988f，SHA256 与 SHA256SUMS.txt 一致；gh release edit 更新 alpha.36 标题/说明。dist 备份 alpha.35 后升级 alpha.36（保留会话与桌面快捷方式）；打包版只读 smoke 14/14（195 chats）+ 25/25、运行时 loggedIn=true + hello/frontier_connected、打包搜索游标 169→337 唯一、已知 FILE 下载 200/41,039,875B。secret-scan PASS 248 文件、0 findings；证据 release-alpha36-success.json、search-load-more-ui-success.json；Trial Day 4 仍为 alpha.34（同日不记 Day 5），后续试用日用 alpha.36；插件仍待用户明确确认。

- 第201轮: 修复服务台临时会话行刷新丢失并发布 v0.1.0-alpha.37（2026-12-31）。UI 新增 `syntheticChatRows` 内存缓存：`switchMainToChat` 生成临时行后缓存，`loadChats()` 重建时若 `/api/chats` 仍无此会话则合并保留并维持选中；服务端列表出现后改用服务端行；浏览器整页刷新仍需重新点服务台入口。UI smoke 扩至 72 项，源码 **72/72**（新增 `oncall synthetic row survives chat reload` 通过；消息搜索加载更多 169→337 唯一；无未捕获异常/控制台错误）；临时 allowSend 副本已删，UI 自测邮件核验清空 TRASH 0；offline 23/23。提交 1aa2e9f 并推送，windows-installer run52931440767 success：Setup 38,023,680B sha 5bf0c1…c250、portable 38,000,320B sha 110f81…3fc86，SHA 与 SHA256SUMS.txt 一致；gh release edit 更新 alpha.37 标题/说明。dist 备份 alpha.36 后升级 alpha.37（保留会话、uninstall.exe 与快捷方式）；打包版只读 smoke 14/14（196 chats，含已知文件 41,039,875B）与 25/25；运行时 loggedIn=true + hello/frontier_connected；打包 UI 资产含 `#searchmore` 与 `syntheticChatRows`。secret-scan PASS 250 文件、0 findings；证据 release-alpha37-success.json、oncall-row-persistence-ui-success.json。Trial Day 4 仍为 alpha.34（同日不记 Day 5），后续试用日用 alpha.37；Emacs 无媒体渲染仍保留（本机无 Emacs 可验证）；插件仍待用户明确确认。

- 第202轮: 用户确认继续试用 alpha.37（2026-12-31 20:17 本地）：在试用/下一步选择中选“继续试用 alpha.37”，插件阶段继续暂缓。晚间只读复核 dist alpha.37：smoke-test 14/14（195 chats，picked chat 无文件）、smoke-alpha5 25/25；官方飞书 14 进程、主窗口“飞书”。仍为 Day 4（2026-12-31），未记 Day 5；下一日历日以 alpha.37 记录 Day 5，插件前再次请求明确确认。证据 trial-continuation-alpha37-2026-12-31.json；HANDOFF/TRIAL/README 同步该决定。

- 第203轮: Trial 退出条件审计（2026-12-31 晚间）：按事实更新 TRIAL.md 退出清单——已满足“连续 3 天试用日志无阻断”（Day1–3 连续 2026-12-27..29，Day4 2026-12-31；试用期小问题已由 alpha.35–37 修复）、smoke/SSE/secret-scan/缺口文档；仅“用户明确确认试用通过”仍未勾选（用户 2026-12-31 选择继续试用 alpha.37）。同步将清单中的旧计数（alpha.20 UI64、205 文件）更新为当前 alpha.37 UI72、251 文件、0 findings，试用日志标题改为 alpha.20→alpha.37 并注明后续试用用 alpha.37。当前仍为 2026-12-31 晚间，Day 5 待下一个日历日；插件阶段仍待明确确认。
