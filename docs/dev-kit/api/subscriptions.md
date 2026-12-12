<!-- 自动生成，请勿手改。源：packages/contracts/src；命令：pnpm api:index -->

# 业务域：subscriptions（`subscriptions`）

> 自动派生摘要。完整 schema 在 `docs/api/openapi.json` 按 path 查找；不要整份加载。

| 操作 ID | 方法 | 路径 | 动作 | 读写 | 通道 | 路径参数 | 查询 | 请求体 | 响应 |
|---|---|---|---|---|---|---|---|---|---|
| `Plan_myOrders` | GET | `/enterprise/subscriptions/orders` | 我的订单 | 读 | session(会话) |  |  |  | data |
| `Plan_createOrder` | POST | `/enterprise/subscriptions/orders` | 新建订单 | 写 | session(会话) |  |  | planCode, cycle, seats, payMethod | data |
| `Plan_queryOrder` | POST | `/enterprise/subscriptions/orders/query` | QUERY订单 | 写 | session(会话) |  |  | orderNo | data |
| `Plan_myPeriods` | GET | `/enterprise/subscriptions/periods` | 我的PERIODS | 读 | session(会话) |  |  |  | data |
| `Plan_quote` | POST | `/enterprise/subscriptions/quote` | 报价 | 写 | session(会话) |  |  | planCode, cycle, seats | data |
| `Plan_bindSeat` | POST | `/enterprise/subscriptions/seats/bind` | 绑定SEAT | 写 | session(会话) |  |  | orderId, seatNo, memberUserId | data |

返回 `INDEX.md`。

