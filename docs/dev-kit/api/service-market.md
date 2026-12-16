<!-- 自动生成，请勿手改。源：packages/contracts/src；命令：pnpm api:index -->

# 业务域：service-market（`service-market`）

> 自动派生摘要。完整 schema 在 `docs/api/openapi.json` 按 path 查找；不要整份加载。

| 操作 ID | 方法 | 路径 | 动作 | 读写 | 通道 | 路径参数 | 查询 | 请求体 | 响应 |
|---|---|---|---|---|---|---|---|---|---|
| `ServiceMarket_addressRemove` | POST | `/enterprise/service-market/address/remove` | 删除ADDRESS | 写 | session(会话) |  |  | id | data |
| `ServiceMarket_addressSave` | POST | `/enterprise/service-market/address/save` | 保存ADDRESS | 写 | session(会话) |  |  | id, receiverName, phone, province, city, district, detail, isDefault | data |
| `ServiceMarket_addresses` | GET | `/enterprise/service-market/addresses` | 地址 | 读 | session(会话) |  |  |  | data |
| `ServiceMarketAdmin_afterSaleResolve` | POST | `/enterprise/service-market/admin/after-sale/resolve` | AFTERSALERESOLVE | 写 | session(会话) |  |  | id, decision, refundPoints, note | data |
| `ServiceMarketAdmin_afterSales` | GET | `/enterprise/service-market/admin/after-sales` | AFTERSALES | 读 | session(会话) |  | status, keyword, page, pageSize |  | data |
| `ServiceMarketAdmin_categories` | GET | `/enterprise/service-market/admin/categories` | 类目 | 读 | session(会话) |  | domain |  | data |
| `ServiceMarketAdmin_categorySave` | POST | `/enterprise/service-market/admin/category/save` | 保存类目 | 写 | session(会话) |  |  | categoryId, domain, enabled, commissionRateBps, depositPoints, sortOrder | data |
| `ServiceMarketAdmin_depositRefund` | POST | `/enterprise/service-market/admin/deposit/refund` | DEPOSITREFUND | 写 | session(会话) |  |  | id, note | data |
| `ServiceMarketAdmin_deposits` | GET | `/enterprise/service-market/admin/deposits` | DEPOSITS | 读 | session(会话) |  | status, keyword, page, pageSize, providerUserId |  | data |
| `ServiceMarketAdmin_mallCategories` | GET | `/enterprise/service-market/admin/mall-categories` | MALL类目 | 读 | session(会话) |  |  |  | data |
| `ServiceMarketAdmin_mallCategoryRemove` | POST | `/enterprise/service-market/admin/mall-category/remove` | 删除MALL类目 | 写 | session(会话) |  |  | id | data |
| `ServiceMarketAdmin_mallCategorySave` | POST | `/enterprise/service-market/admin/mall-category/save` | 保存MALL类目 | 写 | session(会话) |  |  | id, parentId, name, icon, sortOrder, enabled | data |
| `ServiceMarketAdmin_officialStoreSave` | POST | `/enterprise/service-market/admin/official-store` | 保存OFFICIALSTORE | 写 | session(会话) |  |  | providerUserId, name, logo, intro | data |
| `ServiceMarketAdmin_orders` | GET | `/enterprise/service-market/admin/orders` | 订单 | 读 | session(会话) |  | status, keyword, page, pageSize, official |  | data |
| `ServiceMarketAdmin_priceGuide` | POST | `/enterprise/service-market/admin/price-guide` | 价格GUIDE | 写 | session(会话) |  |  | specId, guideMode, standardPoints, referencePoints | data |
| `ServiceMarketAdmin_productAudit` | POST | `/enterprise/service-market/admin/product/audit` | 审核商品 | 写 | session(会话) |  |  | id, status, note | data |
| `ServiceMarketAdmin_products` | GET | `/enterprise/service-market/admin/products` | 商品 | 读 | session(会话) |  | status, keyword, page, pageSize, domain, official |  | data |
| `ServiceMarketAdmin_settings` | GET | `/enterprise/service-market/admin/settings` | 设置 | 读 | session(会话) |  |  |  | data |
| `ServiceMarketAdmin_saveSettings` | POST | `/enterprise/service-market/admin/settings/save` | 保存设置 | 写 | session(会话) |  |  | defaultCommissionRateBps, withdrawFeeRateBps, withdrawFeeFixedPoints, withdrawMinPoints, withdrawMaxPoints, withdrawMinFeePoints, withdrawMaxFeePoints, autoConfirmDays, acceptTimeoutHours, refundWindowDays, onboardingOpen, verifyCodeTtlHours, refundWindowDaysByType, autoReceiveDaysByType, platformServiceDeskSiteId | data |
| `ServiceMarketAdmin_storeAudit` | POST | `/enterprise/service-market/admin/store/audit` | 审核STORE | 写 | session(会话) |  |  | providerUserId, status, note | data |
| `ServiceMarketAdmin_stores` | GET | `/enterprise/service-market/admin/stores` | STORES | 读 | session(会话) |  | status, keyword, page, pageSize |  | data |
| `ServiceMarketAdmin_withdrawAudit` | POST | `/enterprise/service-market/admin/withdraw/audit` | 审核撤回 | 写 | session(会话) |  |  | id, decision, note, voucher, voucherNo | data |
| `ServiceMarketAdmin_withdrawals` | GET | `/enterprise/service-market/admin/withdrawals` | WITHDRAWALS | 读 | session(会话) |  | status, keyword, page, pageSize |  | data |
| `ServiceMarket_afterSaleApply` | POST | `/enterprise/service-market/after-sale/apply` | 申请AFTERSALE | 写 | session(会话) |  |  | orderId, orderItemId, type, applyPoints, refundQuantity, reason, evidence | data |
| `ServiceMarket_afterSaleReturnShip` | POST | `/enterprise/service-market/after-sale/return` | 退回AFTERSALESHIP | 写 | session(会话) |  |  | id, returnCompany, returnTrackingNo | data |
| `ServiceMarket_afterSales` | GET | `/enterprise/service-market/after-sales` | AFTERSALES | 读 | session(会话) |  | status, page, pageSize |  | data |
| `ServiceMarket_categories` | GET | `/enterprise/service-market/categories` | 类目 | 读 | session(会话) |  | domain |  | data |
| `ServiceMarket_digitalAccess` | GET | `/enterprise/service-market/digital-access` | DIGITAL访问权限 | 读 | session(会话) |  |  |  | data |
| `ServiceMarket_mallCategories` | GET | `/enterprise/service-market/mall-categories` | MALL类目 | 读 | session(会话) |  |  |  | data |
| `ServiceMarket_orderDetail` | GET | `/enterprise/service-market/order` | 订单详情 | 读 | session(会话) |  | id |  | data |
| `ServiceMarket_orderCancel` | POST | `/enterprise/service-market/order/cancel` | 取消订单 | 写 | session(会话) |  |  | id, reason | data |
| `ServiceMarket_orderCode` | GET | `/enterprise/service-market/order/code` | 订单活码 | 读 | session(会话) |  | id |  | data |
| `ServiceMarket_orderConfirm` | POST | `/enterprise/service-market/order/confirm` | 确认订单 | 写 | session(会话) |  |  | id | data |
| `ServiceMarket_orderCreate` | POST | `/enterprise/service-market/order/create` | 新建订单 | 写 | session(会话) |  |  | productId, specId, quantity, addressId, remark | data |
| `ServiceMarket_orderReceive` | POST | `/enterprise/service-market/order/receive` | 订单核销 | 写 | session(会话) |  |  | id | data |
| `ServiceMarket_orders` | GET | `/enterprise/service-market/orders` | 订单 | 读 | session(会话) |  | status, page, pageSize |  | data |
| `ServiceMarket_productDetail` | GET | `/enterprise/service-market/product` | 商品详情 | 读 | session(会话) |  | id |  | data |
| `ServiceMarket_products` | GET | `/enterprise/service-market/products` | 商品 | 读 | session(会话) |  | domain, categoryId, mallCategoryId, type, keyword, minPoints, maxPoints, sort, page, pageSize |  | data |
| `ServiceMarket_afterSaleExchange` | POST | `/enterprise/service-market/provider/after-sale/exchange` | AFTERSALEEXCHANGE | 写 | session(会话) |  |  | id, expressCompany, trackingNo, note | data |
| `ServiceMarket_afterSaleHandle` | POST | `/enterprise/service-market/provider/after-sale/handle` | AFTERSALEHANDLE | 写 | session(会话) |  |  | id, decision, note, refundPoints | data |
| `ServiceMarket_afterSaleReceive` | POST | `/enterprise/service-market/provider/after-sale/receive` | AFTERSALE核销 | 写 | session(会话) |  |  | id, note | data |
| `ServiceMarket_providerAfterSales` | GET | `/enterprise/service-market/provider/after-sales` | 服务商AFTERSALES | 读 | session(会话) |  | status, page, pageSize |  | data |
| `ServiceMarket_bindAi` | POST | `/enterprise/service-market/provider/ai/bind` | 绑定AI | 写 | session(会话) |  |  | serviceDeskSiteId, serviceDeskAiAgentId | data |
| `ServiceMarket_depositPay` | POST | `/enterprise/service-market/provider/deposit/pay` | 支付DEPOSIT | 写 | session(会话) |  |  | categoryId, categoryIds | data |
| `ServiceMarket_deposits` | GET | `/enterprise/service-market/provider/deposits` | DEPOSITS | 读 | session(会话) |  |  |  | data |
| `ServiceMarket_income` | GET | `/enterprise/service-market/provider/income` | INCOME | 读 | session(会话) |  |  |  | data |
| `ServiceMarket_incomeTx` | GET | `/enterprise/service-market/provider/income/tx` | INCOMETX | 读 | session(会话) |  | status, page, pageSize |  | data |
| `ServiceMarket_orderAccept` | POST | `/enterprise/service-market/provider/order/accept` | 承接订单 | 写 | session(会话) |  |  | id | data |
| `ServiceMarket_orderDeliver` | POST | `/enterprise/service-market/provider/order/deliver` | 订单DELIVER | 写 | session(会话) |  |  | id, note, assetKey, cardBatch, licenseFile, licenseMeta | data |
| `ServiceMarket_ship` | POST | `/enterprise/service-market/provider/order/ship` | SHIP | 写 | session(会话) |  |  | id, expressCompany, trackingNo, note | data |
| `ServiceMarket_verify` | POST | `/enterprise/service-market/provider/order/verify` | 校验 | 写 | session(会话) |  |  | code | data |
| `ServiceMarket_providerOrders` | GET | `/enterprise/service-market/provider/orders` | 服务商订单 | 读 | session(会话) |  | status, page, pageSize |  | data |
| `ServiceMarket_providerProductDetail` | GET | `/enterprise/service-market/provider/product` | 服务商商品详情 | 读 | session(会话) |  | id |  | data |
| `ServiceMarket_productSave` | POST | `/enterprise/service-market/provider/product/save` | 保存商品 | 写 | session(会话) |  |  | id, domain, categoryId, title, subtitle, description, tags, type, digitalScope, specMode, priceGuideMode, deliveryMode, mallCategoryIds, province, city, responseTime, publish, specs | data |
| `ServiceMarket_productStatus` | POST | `/enterprise/service-market/provider/product/status` | 商品状态 | 写 | session(会话) |  |  | id, status | data |
| `ServiceMarket_providerProducts` | GET | `/enterprise/service-market/provider/products` | 服务商商品 | 读 | session(会话) |  | domain, categoryId, mallCategoryId, type, keyword, minPoints, maxPoints, sort, page, pageSize, status |  | data |
| `ServiceMarket_saveSettlementAccount` | POST | `/enterprise/service-market/provider/settlement-account` | 保存SETTLEMENT账号 | 写 | session(会话) |  |  | method, holder, accountNo, bankName | data |
| `ServiceMarket_storeMine` | GET | `/enterprise/service-market/provider/store` | STORE我的 | 读 | session(会话) |  |  |  | data |
| `ServiceMarket_storeClose` | POST | `/enterprise/service-market/provider/store/close` | STORE关闭 | 写 | session(会话) |  |  |  | data |
| `ServiceMarket_storeSave` | POST | `/enterprise/service-market/provider/store/save` | 保存STORE | 写 | session(会话) |  |  | name, logo, intro, serviceDeskSiteId, serviceDeskAiAgentId, categoryIds, shippingExcludedRegions | data |
| `ServiceMarket_withdrawApply` | POST | `/enterprise/service-market/provider/withdraw/apply` | 申请撤回 | 写 | session(会话) |  |  | points, currency | data |
| `ServiceMarket_withdrawals` | GET | `/enterprise/service-market/provider/withdrawals` | WITHDRAWALS | 读 | session(会话) |  | status, page, pageSize |  | data |
| `ServiceMarket_storeDetail` | GET | `/enterprise/service-market/store` | STORE详情 | 读 | session(会话) |  | id, providerUserId |  | data |

返回 `INDEX.md`。

