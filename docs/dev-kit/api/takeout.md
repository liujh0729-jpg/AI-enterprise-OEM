<!-- 自动生成，请勿手改。源：packages/contracts/src；命令：pnpm api:index -->

# 业务域：takeout（`takeout`）

> 自动派生摘要。完整 schema 在 `docs/api/openapi.json` 按 path 查找；不要整份加载。

| 操作 ID | 方法 | 路径 | 动作 | 读写 | 通道 | 路径参数 | 查询 | 请求体 | 响应 |
|---|---|---|---|---|---|---|---|---|---|
| `Takeout_appDetail` | GET | `/enterprise/takeout/app/detail` | 申请详情 | 读 | session(会话) |  | shopId |  | data |
| `Takeout_appSave` | POST | `/enterprise/takeout/app/save` | 保存申请 | 写 | session(会话) |  |  | appId, appSecret, mchId, payApiV3Key, payCertSerial, payPrivateKey, payEnabled, mapKey, templates, shopId | data |
| `Takeout_appTest` | POST | `/enterprise/takeout/app/test` | 测试申请 | 写 | session(会话) |  |  | shopId | data |
| `Takeout_categoryList` | GET | `/enterprise/takeout/category/list` | 类目列表 | 读 | session(会话) |  | shopId |  | data |
| `Takeout_categoryRemove` | POST | `/enterprise/takeout/category/remove` | 删除类目 | 写 | session(会话) |  |  | shopId, id | data |
| `Takeout_categorySave` | POST | `/enterprise/takeout/category/save` | 保存类目 | 写 | session(会话) |  |  | shopId, id, name, icon, sortOrder, enabled | data |
| `Takeout_couponList` | GET | `/enterprise/takeout/coupon/list` | 优惠券列表 | 读 | session(会话) |  | shopId, keyword, status, page, pageSize |  | data |
| `Takeout_couponSave` | POST | `/enterprise/takeout/coupon/save` | 优惠券保存 | 写 | session(会话) |  |  | shopId, id, name, type, value, threshold, totalCount, perLimit, validType, startAt, endAt, validDays, scope, scopeIds, status | data |
| `Takeout_couponStatus` | POST | `/enterprise/takeout/coupon/status` | 优惠券状态 | 写 | session(会话) |  |  | shopId, id, status | data |
| `Takeout_orderAdvance` | POST | `/enterprise/takeout/order/advance` | 推进订单 | 写 | session(会话) |  |  | shopId, id, action | data |
| `Takeout_orderDetail` | GET | `/enterprise/takeout/order/detail` | 订单详情 | 读 | session(会话) |  | shopId, id |  | data |
| `Takeout_orderFinish` | POST | `/enterprise/takeout/order/finish` | 完成订单 | 写 | session(会话) |  |  | shopId, id | data |
| `Takeout_orderList` | GET | `/enterprise/takeout/order/list` | 订单列表 | 读 | session(会话) |  | shopId, status, orderMode, keyword, page, pageSize |  | data |
| `Takeout_orderMarkPaid` | POST | `/enterprise/takeout/order/mark-paid` | 订单MARKPAID | 写 | session(会话) |  |  | shopId, id | data |
| `Takeout_orderRemark` | POST | `/enterprise/takeout/order/remark` | 订单REMARK | 写 | session(会话) |  |  | shopId, id, sellerRemark | data |
| `Takeout_productDetail` | GET | `/enterprise/takeout/product/detail` | 商品详情 | 读 | session(会话) |  | shopId, id |  | data |
| `Takeout_productList` | GET | `/enterprise/takeout/product/list` | 商品列表 | 读 | session(会话) |  | shopId, keyword, categoryId, status, page, pageSize |  | data |
| `Takeout_productRemove` | POST | `/enterprise/takeout/product/remove` | 删除商品 | 写 | session(会话) |  |  | shopId, id | data |
| `Takeout_productSave` | POST | `/enterprise/takeout/product/save` | 保存商品 | 写 | session(会话) |  |  | shopId, id, categoryId, title, subtitle, coverImage, images, detail, price, marketPrice, stock, unit, specs, status, isHot, isNew, sortOrder, skus | data |
| `Takeout_scrmState` | GET | `/enterprise/takeout/scrm/state` | 企微STATE | 读 | session(会话) |  | shopId |  | data |
| `Takeout_scrmToggle` | POST | `/enterprise/takeout/scrm/toggle` | 企微启停 | 写 | session(会话) |  |  | shopId, enabled | data |
| `Takeout_shopCreate` | POST | `/enterprise/takeout/shop/create` | 新建SHOP | 写 | session(会话) |  |  | name, shopCode | data |
| `Takeout_shopDetail` | GET | `/enterprise/takeout/shop/detail` | SHOP详情 | 读 | session(会话) |  | shopId |  | data |
| `Takeout_shopList` | GET | `/enterprise/takeout/shop/list` | SHOP列表 | 读 | session(会话) |  |  |  | data |
| `Takeout_shopStatus` | POST | `/enterprise/takeout/shop/status` | SHOP状态 | 写 | session(会话) |  |  | shopId, status | data |
| `Takeout_shopTrade` | POST | `/enterprise/takeout/shop/trade` | SHOPTRADE | 写 | session(会话) |  |  | shopId, trade, takeout | data |
| `Takeout_shopUpdate` | POST | `/enterprise/takeout/shop/update` | 修改SHOP | 写 | session(会话) |  |  | shopId, name, logo, slogan, servicePhone, themeColor | data |

返回 `INDEX.md`。

