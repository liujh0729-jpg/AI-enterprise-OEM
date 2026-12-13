# 手机 AWBot 与主机直连协议说明

本文说明手机 AWBot 与桌面主机之间的「直连」：不经过平台，手机直接连到主机自带的 HTTP 监听上完成配对，再用加密帧收发消息与 WebRTC 信令。事实以代码为准：主机实现见 `packages/client/awbotdsh-api-link/src/platform/direct-link.ts`，手机端见 `awbot-app/packages/awbot_link/lib/src/direct.dart`（载荷解析）与 `awbot-app/app/lib/awbot/direct_link.dart`（客户端）。

## 1. 用户怎么用

主机端在「手机 AWBot 与主机绑定」面板点「生成直连配对码」，得到一张二维码和一个 XXXX-XXXX 手输码；码 10 分钟内有效，且只能用一次。

手机端在同一入口扫码配对；扫到 `type: "awbotdsh-direct"` 的载荷就走直连，手输码与二维码是同一份载荷、同一个码。配对成功后手机每 3 秒向主机拉取一次消息，收到的消息交给本机 Agent 执行，回复再经直连发回主机。

平台与直连是两条独立的线：平台在线时手机另有平台会话（AWBOT 设备），直连既不读取也不需要它；反过来，没登录平台的手机也能直连。同一个主机可以同时对多台手机直连，每台手机各有一行设备记录。

断开有两种：手机端「断开直连」只清掉本机的密钥材料；主机端「解除直连」才真正作废该设备。

## 2. 协议怎么走

### 2.1 配对载荷与地址选择

二维码内容是一个 JSON 载荷：`{v:1, type:"awbotdsh-direct", host:{id,name,endpoint:[...]}, code}`。`host.id` 是主机身份，`endpoint` 是按顺序尝试的地址列表：先列本机真实网卡的 IPv4 内网地址（`http://<ip>:<port>`；排除 VMware/WSL/Hyper-V 等虚拟网卡与 169.254 链路本地地址，按 192.168 → 10 → 172.16/12 排序，识别不出真实网卡时退回全部），若共享 P2P 配置里设置了对外地址 `advertiseEndpoint`（默认为空），再去掉尾部斜杠追加在最后；都没有时退回 `127.0.0.1`。

主机监听 `0.0.0.0:47655`；端口被占用时退回系统分配的端口，二维码里写实际的端口。手机并行尝试列表中的地址，第一个成功的地址会被记住（地址本身是普通偏好，不是机密）；主机判定配对码无效或过期时手机立即失败并提示重新生成，不再等其余地址超时。面板展示的二维码带倒计时，过期后自动换新并与主机当前码保持同步。

### 2.2 配对

`POST /direct/pair {code, publicKey, name, platform}` 返回 `{ok, peerId, hostId, hostName, hostPublicKey, token, sealed}`，另可带 `platformOffer {site, claimCode, expiresAt}`（主机已登录平台时替手机取的挂账号码，D1）与 `relay {available}`（本机远程服务可用性）。

手输码先规范化（大写、去掉分隔符、按 4-4 分组），主机把期望码与输入各自做 sha256 后定时安全比较；错码或过期码直接拒绝，配对成功后码立即作废（一码一机）。`hostId` 取主机公钥 sha256 的前 20 个 hex，`peerId` 取手机 X25519 公钥 sha256 的前 20 个 hex。`token` 是 32 字节随机值的 hex，明文只出现在这一份应答里；主机只保存它的 sha256。`sealed` 是用会话密钥封好的 `{token}`，供手机校验自己派生出的密钥。

配对成功的同时主机会尝试为该设备建立 WebRTC 会话；建立失败只记录日志，不影响配对结果。

### 2.3 会话密钥与帧格式

双方各持一对 X25519 密钥（主机身份私钥落在 `$DSH_HOME/awbotdsh-link/direct-identity.json`，权限 0600），用 ECDH 得到共享密钥，再经 HKDF-SHA256 派生 32 字节会话密钥：salt 为 `"<hostId>|<peerId>"`，info 为 `"awbotdsh-direct-v1"`。

帧用 AES-256-GCM：AAD 为 `"awbotdsh-direct-v1"`，12 字节随机 nonce，16 字节 tag；传输时序列化为 `{n, c, t}`，三个字段都是 base64。每次请求都重新派生同一个会话密钥，不另存会话状态。

### 2.4 消息与信令

- 拉取：`POST /direct/inbox {token, frame?}` 返回 `{ok, frame:{messages:[{id,at,text}]}}`。请求里的 `frame` 若是 `{ids:[...]}`，表示已读回执，主机据此从待发队列删除对应消息。
- 发送：`POST /direct/send {token, frame:{text}}` 返回 `{ok}`，消息进入主机侧该设备的收件箱。
- 一张网络（2026-12-12 起）：消息与任务优先走 DSH Remote 连接——手机调 RPC `awbot.message.send {text, peerId?}`，主机以协议事件 `{event:"awbot.message", data:{id,at,text}}` 推送；`awbot.task.result` 回报执行结果；`awbot.settings.get` 把本机 AIPDD Key（明文只走加密连接）与平台同步下来的模型配置下发给已配对的手机；指令（§2.6）另有 `awbot.command.*` 与 `awbot.message.pull/ack`。上面的 HTTP 加密帧与 WebRTC 数据通道降级为未上连接时的兜底。
- 中继配对桥（一条配对同时建立远程通道）：`POST /direct/relay-start {token, frame:{}}` 返回 `{ok, frame:{pairingText}}`（主机 Remote 配对二维码文本，状态 created 时的 qrPayload）；`POST /direct/relay-confirm {token, frame:{verificationCode, sessionId?}}` 返回 `{ok}`。两者都经既有 AES-GCM 帧密封，直连不可用时手机退回用码内/面板的中继配对流程，由人在电脑输入 8 位码。
- 信令：`POST /direct/signal {token, frame?:{kind:"offer"|"answer"|"ice", body}}` 返回 `{ok, frame:{signals:[...]}}`。回包即消费，主机待发的信令在这一次应答中全部带出；手机投来的信令由主机每秒取一次交给 WebRTC 会话。

每台设备保留最近 200 条消息、50 条信令，超出丢掉最旧的。

### 2.5 WebRTC 与回退

主机是应答方（`@dsh-remote/webrtc` 的 `RtcDataChannelTransport`，role 为 responder，工厂由 werift 实现），手机是发起方。offer / answer / ICE 候选就是普通加密负载，经 `/direct/signal` 中转，这条路径同样不需要平台。

DataChannel 打开后（`statusRtc` 的 `ready`）消息优先走它；通道未打开或发送失败时调用方回退到 HTTP 加密帧。werift 不可用（本机 WebRTC 不可用、模块缺失）时只用 HTTP 通道。

手机端已提供 `DirectLinkClient.exchangeSignal`，但当前直连轮询链路还没有接入 WebRTC 协商，实际投递仍以 HTTP 加密帧为准；主机侧的会话与信令中继已就绪，等手机侧接上即可。

### 2.6 指令路由（手机 → 电脑）

同一套加密帧也承载手机下发的指令：电脑在自己的 Agent 工作区里执行，进度与终态回传手机。契约与手机端共用（`docs/双工作区-指令路由方案.md` §3.2）：`commandId` 为 `^[A-Za-z0-9._-]{8,64}$`，来源端生成，执行端按「来源 + commandId」去重；`text` 1–4000 字；状态为 `queued | running | blocked | done | failed | canceled`。

- 受理：`POST /direct/command {token, frame:{commandId, text, workspaceId?}}` 返回 `{ok, taskId, sessionId?}`，受理即返回，执行在后台进行。
- 查询：`POST /direct/command-status {token, frame:{commandId}}` 返回 `{ok, frame:{status, progress, result?, taskId, sessionId?}}`；未知编号回 `{ok:false, error}`。
- 回报：`POST /direct/report {token, frame:{taskId, status, progress?, text?}}` 返回 `{ok}`，`taskId` 是电脑下发给手机时的消息编号，状态只接受 `running / blocked / done / failed / canceled`。
- 中继连接可用时同样这件事走 RPC：`awbot.command.submit {commandId, text, workspaceId?, peerId?}`、`awbot.command.cancel {commandId, peerId?}`、`awbot.task.progress {taskId, text, peerId?}`、`awbot.task.result {taskId, status, text?, peerId?}`；电脑以事件 `awbot.command.progress {commandId, text}` 与 `awbot.command.result {commandId, status, text?, sessionId?}` 推送进度与终态。
- 待发消息兜底：`awbot.message.pull {peerId?, limit?}` 只读不清空（默认最近 50 条），`awbot.message.ack {ids, peerId?}` 才把确认过的消息从队列删除。

`workspaceId` 只命中本机工作区登记表里的记录，未知编号拒绝；没带时取最近更新的工作区，一个工作区都没有时按无 cwd 执行。执行是无人值守的：权限预设 `workspace-write`、`approval/policy` 为 `never`，由沙箱兜底，超过 10 分钟按 `failed` 收口。任务板留一条来源「手机」的记录，`blocked` 显示为「已暂停」并注明等待手机确认。手机回报来源无法确定时按编号处理，不因多台手机拒收回执。

### 2.7 只读浏览（手机看电脑）

手机可以只读查看电脑的工作区、最近会话与会话文本记录（`docs/双工作区-指令路由方案.md` §3.2）。三条直连路由与三个中继 RPC 读的是同一份数据（`src/platform/workspace-browser.ts`），都不写会话日志、不建会话、不推进设备台账，也不接受任意路径或任意文件。

- 工作区：`POST /direct/workspaces {token}` 返回 `{ok, frame:{workspaces:[{id,title,path}]}}`，列表顺序跟工作区登记表。
- 会话：`POST /direct/sessions {token, frame:{workspaceId?, limit?}}` 返回 `{ok, frame:{sessions:[{id,title,createdAt}]}}`，最近在前，默认 20 条、上限 50；只保留 `header.cwd` 与目标工作区目录完全一致的会话，排除 subagent 与 side 会话。`createdAt` 是 Unix epoch 毫秒（与 `SessionHeader.createdAt` 同口径）。标题取会话日志里的标题事件，取不到时用目录名，再取不到用「未命名会话」。
- 记录：`POST /direct/transcript {token, frame:{sessionId, limit?}}` 返回 `{ok, frame:{session:{id,title?}, messages:[{role,text}]}}`，取会话最后若干条，默认 40 条、上限 100；只取真人 `user/message` 与 `assistant/message` 的文本块，注入型上下文（文件变更提示、AGENTS.md、技能正文）与工具调用、推理块都不上手机，单条消息超过 8000 字截断。
- 中继同名方法：`awbot.workspace.list {}`、`awbot.session.list {workspaceId?, limit?}`、`awbot.session.transcript {sessionId, limit?}`，回包除 `ok` 外字段与直连帧明文一致。

未配对令牌、未知会话、未登记工作区与会话查询服务缺失都回明确原因（原样透传读取面的中文错误）；三条路由都不需要电脑上有可用的 Agent。

## 3. 边界与限制

**令牌存储。** 手机端把设备令牌、配对私钥、主机公钥等放在系统安全存储里（Android Keystore / iOS Keychain，OpenHarmony 走 HUKS 通道），只有地址存在普通偏好中。主机端台账 `$DSH_HOME/awbotdsh-link/direct-peers.json` 只存令牌哈希、手机公钥与消息队列，权限 0600，经临时文件加 rename 原子写入。令牌没有过期时间，只有主机侧撤销才会失效。

**一码一机与撤销。** 配对码用一次即作废，错码或过期码被拒；主机日志会写明原因（没有待用码 / 已过期 / 不匹配）。主机侧解除直连会删除设备行并结束它的 WebRTC 会话，此后该令牌的拉取、发送、信令全部返回「设备令牌无效」。手机端断开只清本机，主机那一行还在，需要在电脑上另外解除。

**暴露面。** 主机监听 `0.0.0.0`，同一网络中任何人都能访问 `/direct/info`（只回主机 id 与名称）与 `/direct/pair`（需要码）。HTTP 外层本身不加密，只有帧负载加密；对外地址若经反向代理，TLS 由代理提供。配对码是 8 位、约 32^8 的空间、10 分钟窗口，目前没有按地址限速。

**加密边界。** 静态 X25519 长期密钥派生会话密钥，配对后同一对密钥一直有效，没有前向保密；帧没有序号或计数器，GCM 保证完整性与来源，但不防同一帧的重放。主机台账里的收件箱是解密后的明文，靠 0600 保护。

**需要真机验证。** 目前只有主机侧单测（`tests/direct-link.host.spec.ts`）覆盖配对、加密往返、信令中转与撤销，指令受理/状态/回报与 outbox 拉取确认另由同一份单测与 `tests/link-bridge.host.spec.ts`、`tests/command-runner.host.spec.ts` 覆盖（执行器用替身，未接真实 Agent 与工作区）；只读浏览由 `tests/workspace-browser.host.spec.ts` 用替身服务覆盖（未接真实 `workspaceRegistry` 与 `sessionQuery`，会话事件结构按现有日志类型读取）；手机端的地址遍历、WebRTC 协商与整条链路还没有真机端到端验证。

**NAT 与 TURN。** 传输层默认不配置 ICE 服务器，也没有 TURN；跨 NAT 时 WebRTC 很可能建不起来，此时只能走 HTTP 通道，要求手机与主机同网段，或主机的对外地址有端口映射/反向代理可达。要从外网直连，需要让主机的对外地址可达（在共享 P2P 配置里设置 `advertiseEndpoint`，例如做好端口映射或反向代理后）。

**平台组合。** 直连载荷只带主机信息与一次性码，不含平台地址；平台配对与直连配对在手机上分别完成，组合码只覆盖平台配对加主机名展示。

**送达语义。** 主机待发队列在收到已读回执后才删除，回执丢失会导致重复拉取，手机按消息 id 去重；每设备 200 条的上限会丢掉更旧的消息。
