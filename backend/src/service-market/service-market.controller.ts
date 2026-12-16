import type { CurrentUser } from '../auth/current-user';
import type { IdentityService } from '../identity/identity.service';
import type { ServiceMarketService } from './service-market.service';

/** 买家 / 服务商侧：全部以当前账号为数据边界。 */
export class ServiceMarketController {
  constructor(
    private readonly market: ServiceMarketService,
    private readonly identity: IdentityService,
  ) {}

  categories(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.categories(user, query);
  }

  products(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.products(user, query);
  }

  productDetail(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.productDetail(user, query as { id: number });
  }

  storeDetail(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.storeDetail(user, query);
  }

  orderCreate(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.orderCreate(user, body);
  }

  orders(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.orders(user, query);
  }

  orderDetail(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.orderDetail(user, query as { id: number });
  }

  orderConfirm(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.orderConfirm(user, body);
  }

  orderCancel(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.orderCancel(user, body);
  }

  afterSaleApply(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.afterSaleApply(user, body);
  }

  afterSales(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.afterSales(user, query);
  }

  digitalAccess(user: CurrentUser) {
    return this.market.digitalAccess(user);
  }

  mallCategories() {
    return this.market.mallCategories();
  }

  addresses(user: CurrentUser) {
    return this.market.addresses(user);
  }

  addressSave(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.addressSave(user, body);
  }

  addressRemove(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.addressRemove(user, body);
  }

  orderCode(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.orderCode(user, query as { id: number });
  }

  orderReceive(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.orderReceive(user, body);
  }

  afterSaleReturnShip(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.afterSaleReturnShip(user, body);
  }

  storeMine(user: CurrentUser) {
    return this.market.storeMine(user);
  }

  storeSave(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.storeSave(user, body);
  }

  storeClose(user: CurrentUser) {
    return this.market.storeClose(user);
  }

  providerProducts(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.providerProducts(user, query);
  }

  providerProductDetail(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.providerProductDetail(user, query as { id: number });
  }

  productSave(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.productSave(user, body);
  }

  productStatus(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.productStatus(user, body);
  }

  providerOrders(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.providerOrders(user, query);
  }

  orderAccept(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.orderAccept(user, body);
  }

  orderDeliver(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.orderDeliver(user, body);
  }

  ship(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.ship(user, body);
  }

  verify(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.verifyCode(user, body);
  }

  afterSaleReceive(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.afterSaleReceive(user, body);
  }

  afterSaleExchange(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.afterSaleExchange(user, body);
  }

  income(user: CurrentUser) {
    return this.market.income(user);
  }

  incomeTx(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.incomeTx(user, query);
  }

  deposits(user: CurrentUser) {
    return this.market.deposits(user);
  }

  depositPay(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.depositPay(user, body);
  }

  withdrawals(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.withdrawals(user, query);
  }

  withdrawApply(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.withdrawApply(user, body);
  }

  providerAfterSales(user: CurrentUser, query: Record<string, unknown>) {
    return this.market.providerAfterSales(user, query);
  }

  afterSaleHandle(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.afterSaleHandle(user, body);
  }

  bindAi(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.bindAi(user, body);
  }

  saveSettlementAccount(user: CurrentUser, body: Record<string, unknown>) {
    return this.market.saveSettlementAccount(user, body);
  }
}

/** 平台侧：审核、费率/保证金、价格指导、提现与纠纷判定。 */
export class ServiceMarketAdminController {
  constructor(
    private readonly market: ServiceMarketService,
    private readonly identity: IdentityService,
  ) {}

  private admin(user: CurrentUser) {
    this.identity.requireAdmin(user);
  }

  categories(user: CurrentUser, query: Record<string, unknown>) {
    this.admin(user);
    return this.market.adminCategories(user, query);
  }

  categorySave(user: CurrentUser, body: Record<string, unknown>) {
    this.admin(user);
    return this.market.saveCategory(user, body);
  }

  mallCategories(user: CurrentUser) {
    this.admin(user);
    return this.market.adminMallCategories();
  }

  mallCategorySave(user: CurrentUser, body: Record<string, unknown>) {
    this.admin(user);
    return this.market.saveMallCategory(user, body);
  }

  mallCategoryRemove(user: CurrentUser, body: Record<string, unknown>) {
    this.admin(user);
    return this.market.removeMallCategory(user, body);
  }

  officialStoreSave(user: CurrentUser, body: Record<string, unknown>) {
    this.admin(user);
    return this.market.adminOfficialStore(user, body);
  }

  stores(user: CurrentUser, query: Record<string, unknown>) {
    this.admin(user);
    return this.market.adminStores(user, query);
  }

  storeAudit(user: CurrentUser, body: Record<string, unknown>) {
    this.admin(user);
    return this.market.storeAudit(user, body);
  }

  products(user: CurrentUser, query: Record<string, unknown>) {
    this.admin(user);
    return this.market.adminProducts(user, query);
  }

  productAudit(user: CurrentUser, body: Record<string, unknown>) {
    this.admin(user);
    return this.market.productAudit(user, body);
  }

  priceGuide(user: CurrentUser, body: Record<string, unknown>) {
    this.admin(user);
    return this.market.priceGuide(user, body);
  }

  orders(user: CurrentUser, query: Record<string, unknown>) {
    this.admin(user);
    return this.market.adminOrders(user, query);
  }

  afterSales(user: CurrentUser, query: Record<string, unknown>) {
    this.admin(user);
    return this.market.adminAfterSales(user, query);
  }

  afterSaleResolve(user: CurrentUser, body: Record<string, unknown>) {
    this.admin(user);
    return this.market.afterSaleResolve(user, body);
  }

  withdrawals(user: CurrentUser, query: Record<string, unknown>) {
    this.admin(user);
    return this.market.adminWithdrawals(user, query);
  }

  withdrawAudit(user: CurrentUser, body: Record<string, unknown>) {
    this.admin(user);
    return this.market.withdrawAudit(user, body);
  }

  deposits(user: CurrentUser, query: Record<string, unknown>) {
    this.admin(user);
    return this.market.adminDeposits(user, query);
  }

  depositRefund(user: CurrentUser, body: Record<string, unknown>) {
    this.admin(user);
    return this.market.depositRefund(user, body);
  }

  settings(user: CurrentUser) {
    this.admin(user);
    return this.market.adminSettings();
  }

  saveSettings(user: CurrentUser, body: Record<string, unknown>) {
    this.admin(user);
    return this.market.saveAdminSettings(user, body);
  }
}
