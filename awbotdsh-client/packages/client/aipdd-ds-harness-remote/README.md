# AIPDD DSH Remote

AIPDD 品牌化的 DSH Remote Host 插件，复用 `ds-harness-remote` 的远程连接能力：
配对与远程访问、WebRTC 数据传输、终端与会话流，以及 AIPDD 平台侧的接入配置。

- 包名：`@aipdd/aipdd-ds-harness-remote`
- 依赖的远程协议库：`@dsh-remote/protocol`、`@dsh-remote/client-core`、`@dsh-remote/webrtc`、`@dsh-remote/crypto`
- 源码来自项目自有分支 `services/ds-harness-remote`，不追踪上游仓库

## 使用

作为 DSH 插件在 profile 中加载：

```yaml
- id: aipdd-ds-harness-remote
  name: '@aipdd/aipdd-ds-harness-remote'
```

## 许可

MIT
