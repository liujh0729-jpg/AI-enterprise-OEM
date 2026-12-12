# AWBot 直连与远程主机整合方案（N↔N，仅直连）

目标：手机与电脑只通过 AWBot 直连配对；一次扫码增加一台可用的远程主机。**一台手机可对接 N 台主机，一台主机也可对接 N 台手机**；手机同时只把其中一台作为当前主机。远程主机不再包含 SSH 主机，也不依赖 DSH Remote 账号主机列表。

## 1. 拓扑

- 手机 ⇄ 主机：每台手机保存 N 份直连配对记录（主机 id、地址、设备令牌、会话密钥），一份为当前主机；切换当前主机即切换远程执行端。
- 主机 ⇄ 手机：电脑保存 N 台手机（每台自己的 peerId、令牌、收发队列），可同时对多台下发；面板按手机逐台展示与选择。
- 平台：账号下可挂多台电脑、多台手机；AWBOT 设备行按台管理，不假设唯一。
- 远程主机页：只列 AWBot 直连配对过的电脑；一台手机可有多条记录，选中的一条是当前主机。

## 2. 手机端

### 2.1 数据

`DirectHostRecord`（存手机安全存储）：`hostId`、`name`、`endpoint`、`hostKey`、`localKey`、`peerId`、`token`、`privateKey`、`pairedAt`、`relayHostId`（可选）。另有 `activeDirectHostId` 偏好。

- 扫码配对：新增/更新一条记录，并设为当前主机；不删除其他记录，不再“通知旧电脑解除”。
- 切换：停掉当前主机的轮询/信令/消息，载入目标主机的密钥与令牌，更新 `pairedHostId`、开始轮询、同步 Key/模型；消息与指令只归属当前主机。
- 解除：只删指定那台；当前主机被删时自动切到下一台，没有则回到未配对状态并通知被删主机。
- 指令、消息、待确认邀请：按当前主机隔离；切换时清空上一台的临时状态，未送达内容留在对方 outbox。

### 2.2 远程主机

- `HostKind` 增加 `direct`；`DirectHostLink` 提供 `DshClient`，聊天/会话走直连隧道。
- 远程主机页只显示 `direct` 主机：列表、当前标记、切换、解除、扫码新增。
- 不再显示 SSH 主机、DSH Remote 账号主机列表或它们的登录入口；这些代码从手机 UI 下线。

### 2.3 直连隧道（远程主机的传输）

调研结论：可行。桌面进程已有可复用原语——可自注册的 AuthenticationProvider 铸造独立 Peer、进程内 `/api` fetch 注入、以及现成的“本机反向代理 dsh web（含 WebSocket upgrade、一次性票据、租约 cookie）”实现；launch token 只在主机进程内使用，不外发手机。

1. 传输：优先复用直连 RTC DataChannel（label `dsh`，JSON 单行帧）；HTTP 加密帧只作一元请求回退，不承担推送。
2. 帧：`{t:req|res|op|item|end|err|cancel|ping|pong, id, ...}`；流的 open/item/end/error/cancel 直接映射 mux 词汇，PC 侧转成 `/api/remote.mux` 的 WebSocket 帧。一元 `req{id,method,path,headers,bodyB64}`，PC 过滤 cookie/authorization/forwarded，拒绝 `/connect` 与带 token 的 URL，再用 Peer 调 `createSharedFetchHandler('/api')`。
3. 鉴权：32B 一次性 ticket、30 秒有效，兑换后在主机内存换租约 cookie；不落盘、可撤销。错误码沿用 401/409/413/502。
4. 手机：新增 `DshCarrier` 实现（`DirectTunnelCarrier`），经 `DshClient.withCarrier/connectCarrier` 接入；聊天事件强制 WebSocket，纯 HTTP 回退没有推送。
5. 背压/关闭：每流 in-flight ≤ 1、8 KiB 分片，沿用 mux inbox/outbox 预算与 DataChannel send watchdog；RTC 断链后重新 ICE/信令并重开 mux 流，保留 409 单通道保护。

安全边界：隧道等于把 owner 权限借给手机，必须白名单端点、剥头、拒绝 token URL 与 `/connect`，ticket 一次性可撤销；Electron 的 `dsh-desktop-session` 与 web launch token 认证不同，隧道必须使用自注册 provider，不能依赖 BrowserAuth。

#### 隧道帧契约 v1

统一走直连 RTC DataChannel，文本 JSON；HTTP 加密帧只回退一元请求。所有帧带 `{"awbotTunnel":1,...}`，与现有消息/信令区分。

- `auth {ticket}`：手机用 `/direct/tunnel/ticket`（token+sealed）换来的 32B 一次性票据认证通道，30 秒有效、单次使用。
- 一元：`req {id,method,path,headers,body(base64)}` → `res {id,status,headers,body(base64)}` 或 `err {id,status,code}`。
- 流：`open {id,path,headers}` → `opened {id}`；随后 `op {id,data}`（手机→电脑）、`item {id,data}`（电脑→手机）、`end {id}`、`cancel {id}`、`err {id,code}`。
- 心跳：`ping` / `pong`，15 秒；单流 in-flight ≤ 1，分片 8 KiB。
- PC 侧把流帧映射到 `/api/remote.mux` 的 WebSocket；一元请求经 `createSharedFetchHandler('/api')` 与隧道 Peer 注入，剥掉 cookie/authorization/forwarded，拒绝 `/connect` 与带 token 的 URL。

手机侧已按下列字段编码实现，PC 侧照同一份对齐：

- 帧类型字段是 `t`，每帧都带 `"awbotTunnel": 1`；不是隧道帧的文本（AWBot 消息、信令）双方各自跳过。
- 一元 `req`：`method` 固定 `POST`，`path` 是 `/api/<endpoint>`，`body` 是 base64 的 client-request 信封（与本地 `DshHttpCarrier` 同一个信封）；`res` 的 `body` 同样 base64，`status != 200` 与 `err {status,code}` 沿用 401/403/404/415 那套含义。
- 流 `open`：`path` 是 `/api/remote.mux/<endpoint>`（`endpoint` 为 `$events`、`session/follow` 等 mux 端点），第一帧 `op.data` 是 mux 的 `payload`（`{args:…}`），之后的 `op.data` / `item.data` 就是 mux 的 value（上行 / 下行），`end` / `cancel` / `err` 同名同义。
- 心跳由手机每 15 秒发 `ping`，PC 回 `pong`；两个周期内手机没有收到任何入帧即判通道已死，按断链重连（重新取票、重开通道）。
- 手机端每台电脑只有一条 DataChannel（PC 端每台手机一条）：隧道复用 AWBot 已经开好的那条，不另开；取票失败或通道打不开时直接报错，不回落到 HTTP 加密帧。

### 2.4 配对握手信息交换

配对是同一次握手，双方把远程主机所需信息一起带过来：

- 手机 → 电脑：`name`、`platform`、`deviceCode`、`clientVersion`、`capabilities`。
- 电脑 → 手机：`sealed` 帧内与明文回执同时携带 `remoteHost`：`{ v, id, name, platform, version, capabilities, endpoints }`。`sealed` 用本次配对派生的会话密钥打开，令牌与主机信息一起加密。
- 手机把 `remoteHost` 存入该条直连记录；远程主机页直接显示平台/版本，后续隧道按 `capabilities` 判断可用能力，不再依赖平台或 DSH Remote 查询。

## 3. 电脑端

- 直连台账支持 N 台手机（现有实现已满足）：每台独立 peerId、令牌、outbox/inbox；配对码仍是一码一机。
- 「手机与主机」卡显示 N 台手机，逐台解除；「向手机发指令」勾选一台或多台。
- 新增直连隧道端点与票据；不依赖 DSH Remote 账号作为手机远程主机的前置条件。
- 移除“只能连一台手机/手机只能连一台电脑”的文案与限制（如仍有残留）。

## 4. Web / 平台

- AWBOT 设备行：一个账号 N 台手机、N 台电脑；列表、删除、下发按 `hostId` 逐台处理，不做唯一性假设。
- 配对：电脑出码、手机扫码；一个码只绑定一台手机，可继续出码绑下一台。
- 平台不参与直连隧道；直连连不上时，手机仍可登录平台使用平台指令与账号能力（不是远程主机）。
- 文案与接口说明去掉“唯一手机/唯一电脑”的表述；与 N↔N 口径一致。

## 5. 落地阶段

1. P1 手机多主机：直连记录列表、扫码新增、当前主机切换与解除；远程主机页改为直连主机列表（先只展示状态与切换，聊天仍等隧道）。
2. P2 直连隧道：HTTP 代理 + `HostKind.direct`，聊天与远程执行真正跑在这台电脑上。
3. P3 流式与体验：SSE/WebSocket 续传、附件、审批、切换时的状态恢复。
4. P4 清理：下掉手机端 SSH/DSH Remote 主机入口；PC/Web 的旧单一主机假设与文案清理。

## 6. 验收

1. 手机依次扫码两台电脑，远程主机页出现两条记录；切换后指令与聊天目标随之切换。
2. 两台电脑可同时各连多台手机；任一台电脑对多台手机下发，互不串台。
3. 手机只通过直连扫码即可把电脑作为远程主机，不要求 SSH 配置或 DSH Remote 账号。
4. 解除其中一台不影响其他记录；当前主机被解除时自动回退。
5. 平台账号下多台 AWBOT 设备可独立列出、下发与删除。

## 7. 当前实现状态

- 已落地：电脑端 N 台手机；手机端直连记录列表、扫码新增、当前主机切换与逐台解除；「向主机发送指令」先单选目标电脑；配对握手交换手机版本/能力与电脑的 `remoteHost` 信息（加密帧内）；手机端远程主机页只列直连电脑；直连隧道的手机侧（`DirectTunnelCarrier` + `HostKind.direct` + `DirectHostLink`），选中一台电脑后聊天与会话跑在它自己的 `dsh web` 上。
- 待落地：直连隧道的 PC 侧（`/direct/tunnel/ticket` 与 `awbotTunnel` 帧转发）；流式续传、附件与切换时的状态恢复；清理手机端不再使用的 SSH/DSH Remote 主机入口代码。
- 当前安装包若早于这些改动，需要重新打包 APK；PC 侧发布新 EXE 后手机才能读到 `remoteHost`。
