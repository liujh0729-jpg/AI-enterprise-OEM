<!-- 自动生成，请勿手改。源：packages/contracts/src；命令：pnpm api:index -->

# 业务域：agents（`agents`）

> 自动派生摘要。完整 schema 在 `docs/api/openapi.json` 按 path 查找；不要整份加载。

| 操作 ID | 方法 | 路径 | 动作 | 读写 | 通道 | 路径参数 | 查询 | 请求体 | 响应 |
|---|---|---|---|---|---|---|---|---|---|
| `Agent_adminList` | GET | `/enterprise/agents/admin/list` | 管理列表 | 读 | session(会话) |  | province, city, keyword |  | data |
| `Agent_adminSave` | POST | `/enterprise/agents/admin/save` | 保存管理 | 写 | session(会话) |  |  | userId, province, city, serviceRegions, commissionPercent, openBonusPoints, status, remark | data |
| `Agent_directory` | GET | `/enterprise/agents/directory` | 通讯录 | 读 | session(会话) |  | province, city, keyword |  | data |
| `Agent_myEnterprises` | GET | `/enterprise/agents/enterprises` | 我的企业 | 读 | session(会话) |  |  |  | data |
| `Agent_leave` | POST | `/enterprise/agents/leave` | LEAVE | 写 | session(会话) |  |  |  | data |
| `Agent_myProfile` | GET | `/enterprise/agents/me` | 我的档案 | 读 | session(会话) |  |  |  | data |
| `Agent_linksForMe` | GET | `/enterprise/agents/my-links` | 短链FOR本人 | 读 | session(会话) |  |  |  | data |
| `Agent_provision` | POST | `/enterprise/agents/provision` | PROVISION | 写 | session(会话) |  |  | username, email, phone, password, enterpriseName, uscc, subjectType, province, city, industry | data |
| `Agent_switch` | POST | `/enterprise/agents/switch` | 切换 | 写 | session(会话) |  |  | enterpriseUserId | data |
| `Agent_setSwitch` | POST | `/enterprise/agents/switch-permission` | 设置切换 | 写 | session(会话) |  |  | agentUserId, allowed | data |

返回 `INDEX.md`。

