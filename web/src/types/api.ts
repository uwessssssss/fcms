/**
 * The shapes the server sends.
 *
 * Collected here rather than declared inline per screen, for a reason beyond
 * tidiness: `tools/check_types.py` compares this file against the C# records
 * and fails the build when they disagree. It has caught a renamed field and a
 * nullability mismatch that would otherwise have rendered as a blank cell —
 * which is the worst kind of failure, because a blank money column looks like
 * a zero rather than an error.
 *
 * That check resumes the moment this file exists. Keep shapes here as screens
 * are wired, and it keeps working.
 */

// --- session ----------------------------------------------------------------

export interface LoginResponse {
  token: string;
  expiresAt: string;
  staffId: string;
  fullName: string;
  role: string;
  siteId: string;
  mustChangePassword: boolean;
  permissions: string[];
}

export interface Session {
  staffId: string;
  name: string;
  role: string;
  siteId: string | null;
  permissions: string[];
}

// --- dashboard --------------------------------------------------------------

export interface SiteOverviewRow {
  /** STATION or DEPOT. */
  kind: string;
  id: string;
  name: string;
  location: string;
  manager: string;

  pumpsTotal: number;
  nozzlesActive: number;
  nozzlesIdle: number;

  lowestTankPct: number | null;
  lowestTankGrade: string | null;
  /** Tanks at or below their own reorder level. */
  tanksToOrder: number;

  todayRevenue: number;
  litresDispensed: number;
  alertCount: number;
  criticalAlerts: number;

  /**
   * Null on a manual station.
   *
   * An average transaction needs a per-transaction record, and a station that
   * reads meters by hand produces a shift total instead. Returned as null so
   * the card shows a dash rather than a figure derived from a guess.
   */
  avgTransaction: number | null;
  revenueTarget: number | null;
}

export interface DashboardOverview {
  businessDate: string;
  totalRevenue: number;
  totalLitres: number;
  sitesReporting: number;
  criticalTankAlerts: number;
  pumpsTotal: number;
  pumpsActive: number;
  /** Null on a station's first day — a percentage against nothing is not a comparison. */
  revenueVsYesterdayPct: number | null;
  litresVsYesterdayPct: number | null;
  sites: SiteOverviewRow[];
}

// --- statements -------------------------------------------------------------

export interface StatementMeta {
  key: string;
  title: string;
  purpose: string;
  group: string;
  needsDates: boolean;
}

export interface StatementColumn {
  key: string;
  label: string;
  /** text | figure | money | litres | date | pill */
  kind: string;
}

export interface StatementResult {
  key: string;
  title: string;
  purpose: string;
  from: string | null;
  to: string | null;
  columns: StatementColumn[];
  rows: Record<string, unknown>[];
  totals: Record<string, number>;
}

// --- inventory --------------------------------------------------------------

export interface TankInventoryRow {
  id: string;
  site: string;
  /** (1280) The other site that draws from this tank, if any. */
  sharedWith?: string | null;
  grade: string;
  gradeCode: string;
  code: string;

  capacityLitres: number;
  safeFill: number;
  deadStock: number;
  currentLitres: number;
  waterLitres: number | null;
  fillPct: number;

  /** normal | low | critical | replenishing */
  status: string;
  /** At or below this the tank is critical: order now. */
  reorderLitres: number;

  /**
   * An AVERAGE, not an instantaneous rate: a fortnight of sales over the hours
   * the station actually traded. A tank selling hard on a Friday afternoon and
   * nothing overnight has the same average as one selling steadily, and only
   * one of them runs dry before morning — so treat this as a planning figure.
   */
  drawRateLph: number | null;
  hoursToEmpty: number | null;
  /** Trading days the stock above dead stock lasts at the recent draw. */
  daysOfCover: number | null;

  lastDelivery: string | null;
  lastDipped: string | null;
}

// --- credit -----------------------------------------------------------------

export interface CustomerView {
  id: string;
  code: string;
  name: string;
  contactPhone: string | null;
  creditLimit: number;
  paymentTermsDays: number;
  balance: number;
  headroom: number;
  /** The oldest unsettled invoice. Null when nothing is owed. */
  oldestInvoice: string | null;
  isActive: boolean;
  /** The site that opened the account. */
  siteName: string;
}

// --- people -----------------------------------------------------------------

export interface StaffRow {
  id: string;
  employeeNo: string;
  fullName: string;
  role: string;
  phone: string | null;
  hiredOn: string | null;
  isActive: boolean;
  /**
   * TRUE FOR EVERYONE EXCEPT ATTENDANTS. The schema defines it as
   * role <> 'ATTENDANT': an operator is someone allowed to AUTHOR records
   * (meter readings, dips), which is what the composite foreign keys check.
   *
   * This comment used to say the opposite -- "an operator works a nozzle" --
   * and two screens inverted it as a result. To find attendants, compare the
   * role, not this flag.
   */
  isOperator: boolean;
  hasPassword: boolean;
  lastLoginAt: string | null;
  lockedUntil: string | null;
  activeSessions: number;
  /** Where they work. */
  siteName: string;
}

// --- alerts -----------------------------------------------------------------

export interface AlertRow {
  id: string;
  siteId: string;
  siteName: string;
  /** critical | warning | info */
  type: string;
  message: string;
  raisedAt: string;
  /**
   * Always false: this system has no acknowledged state. An exception is open
   * or resolved, and a half-state would let somebody quiet a red row without
   * answering it — which is what an exception log exists to prevent.
   */
  acknowledged: boolean;
  /** The screen that answers it: its shift, customer, delivery or tank. */
  link?: string | null;
  /** The trading-policy rule that raised it (a GET /api/v1/settings key), or null. */
  ruleKey?: string | null;
  /** exception: resolved in Shift Operations. stock: a tank at or below its reorder level, cleared by filling it. */
  kind: string;
}

export interface CustomerLedgerRow {
  id: string;
  customerId: string;
  at: string;
  /** The station's day it belongs to: a sale at 02:00 is the night before's. */
  businessDate: string;
  description: string;
  litres: number;
  /** Negative for a payment — it reduces what is owed. */
  amount: number;
  /** purchase | payment */
  kind: string;
  shift: string;
}

// --- organisation -----------------------------------------------------------

export interface SiteApprovalRow {
  siteId: string;
  code: string;
  name: string;
  kind: string;
  managerCount: number;
  /**
   * False when a site has fewer than two managers. Not a fault — it means
   * head office must approve that site's shifts, and it is far better to know
   * that now than at eleven at night when a shift will not close.
   */
  canSelfApprove: boolean;
  note: string;
}

export interface CompanyRow {
  id: string;
  name: string;
  legalName: string | null;
  registrationNo: string | null;
  countryCode: string;
  baseCurrency: string;
  /** The company's clock: a new site takes it. */
  timezone: string;
  headOfficeId: string | null;
  headOfficeName: string | null;
  siteCount: number;
  staffCount: number;
  isActive: boolean;
  /** What its people type on the sign-in screen when the server holds more than one company. */
  signInCode: string;
  /** When it was switched off, and why; null while on. */
  deactivatedAt: string | null;
  deactivationReason: string | null;
  /** The company the administrator works in: never switched off. */
  isYours: boolean;
  /** (1090) The group it is read with, and that group's reporting currency. */
  groupName: string | null;
  groupCurrency: string | null;
}

// --- dry stock --------------------------------------------------------------

export interface DryItemView {
  itemId: string;
  sku: string;
  name: string;
  category: string;
  sellUnit: string;
  onHand: number;
  reorderLevel: number;
  needsReorder: boolean;
  unitPrice: number | null;
  /** LPG cylinders are tracked full/empty, which ordinary stock is not. */
  isCylinder: boolean;
  cylinderState: string | null;
  /**
   * The other half of a cylinder pair: a full 13kg and its empty counterpart
   * point at each other. An exchange moves one to the other rather than
   * selling stock, which is why a cylinder swap does not reduce the count.
   */
  exchangePairId: string | null;
  /** Sold at the site since the business month began. */
  soldThisMonth: number;
  /** What those sales were rung up at. */
  soldValueThisMonth: number;
}

// --- equipment --------------------------------------------------------------

export interface EquipmentRow {
  id: string;
  /** TANK | PUMP | NOZZLE */
  kind: string;
  code: string;
  /** Free text: a tank's product and capacity, a pump's make. */
  detail: string | null;
  /** The pump a nozzle hangs off, or the tank it draws from. */
  parentCode: string | null;
  isActive: boolean;
  /**
   * Whether anything references it. Equipment in use is deactivated, never
   * deleted — a nozzle with meter readings against it must keep existing or
   * those readings lose their subject.
   */
  inUse: boolean;
  /** A nozzle's tank; null for tanks and pumps. */
  tankId: string | null;
  /** A nozzle's last closing readings: what an opening carries when nothing is typed. */
  lastManual: number | null;
  lastElectronic: number | null;
}

// --- site operations --------------------------------------------------------

export interface NozzleState {
  id: string;
  pumpCode: string;
  nozzleCode: string;
  gradeCode: string;
  gradeName: string;
  /** active (somebody rostered on an open shift) | idle */
  status: string;
  attendantName: string | null;
  todayLitres: number;
  todayRevenue: number;
  lastReadingAt: string | null;
}

export interface SiteOperations {
  siteId: string;
  siteName: string;
  location: string;
  manager: string;
  shiftOpen: boolean;
  shiftLabel: string | null;
  shiftOpenedAt: string | null;
  shiftOpenedBy: string | null;
  todayRevenue: number;
  todayLitres: number;
  nozzles: NozzleState[];
}

// --- catalogue --------------------------------------------------------------

export interface IncomeRow {
  id: string;
  businessDate: string;
  site: string;
  category: string;
  categoryCode: string;
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  /** CASH | MOBILE_MONEY | CARD | ACCOUNT */
  settlement: string;
  reference: string | null;
  recordedBy: string;
}

export interface IncomeCategoryRow {
  id: string;
  code: string;
  name: string;
}

export interface ProductRow {
  id: string;
  code: string;
  name: string;
  /** The last EXECUTED price at this site. Null if none has ever been set. */
  pumpPrice: number | null;
  /** The books' average cost of a litre in stock, weighted by stock. */
  costPrice: number | null;
  stockLitres: number;
  tankCount: number;
  isActive: boolean;
}

/** POST /api/ops/prices/{id}/execute: the shift closed at the old price and the one opened at the new. */
export interface PriceBreakResult {
  executed: boolean;
  brokeShift: boolean;
  closedShiftId: string | null;
  nextShiftId: string | null;
}

/** A rule in force (GET /api/v1/settings): the trading policy, readable by anyone who reads reports. */
export interface SettingRow {
  key: string;
  category: string;
  label: string;
  description: string;
  /** Written out, except money: kind "money" carries amount, written with the company's currency. */
  value: string;
  kind: string;
  amount: number | null;
  /** Where the rule bites, in the user's words. */
  where: string;
}

export interface ChannelRef {
  id: string;
  code: string;
  name: string;
  /** MOBILE_MONEY | CARD | VOUCHER */
  kind: string;
  /** The merchant till an attendant quotes to a customer. */
  tillNumber: string | null;
  /** (1300) A card terminal: the bank account its takings are paid into. */
  moneyAccountId: string | null;
  /** (1300) That account's name. */
  bankAccountName: string | null;
}

/** (1300) A bank account a card terminal can pay into. */
export interface BankAccountRef {
  id: string;
  name: string;
  institution: string;
  accountRef: string | null;
}

// --- shift closure ----------------------------------------------------------
//
// Named exactly as the C# classes, so check_types.py compares them field by
// field. The close is where money is declared against named people; a renamed
// field here would render as a blank figure on the one screen that must not
// have any.

export interface ShiftSummary {
  id: string;
  businessDate: string;
  label: string;
  segment: number;
  state: string;
  closedReason: string | null;
  /** (1230) Who closed it: on an AUDIT close, head office's visitor. */
  closedByName?: string | null;
  openedAt: string;
  closedAt: string | null;
  openedByName: string;
  salesValue: number;
  salesLitres: number;
  openExceptions: number;
}

export interface AssignmentView {
  id: string;
  nozzleId: string;
  nozzleCode: string;
  pumpCode: string;
  productCode: string;
  attendantId: string;
  attendantName: string;
  employeeNo: string;
  state: string;
  /** Carried from the last close. The close is closing minus this. */
  openingTotalizer: number | null;
  closingTotalizer: number | null;
  /** The electronic head (730): its own total; only the litres compare. */
  openingElectronic: number | null;
  closingElectronic: number | null;
  grossLitres: number | null;
  divergenceLitres: number | null;
}

export interface TankView {
  tankId: string;
  code: string;
  productCode: string;
  bookLitres: number;
  /** The dip taken when this shift opened; null if none was taken. */
  openingLitres: number | null;
  /** Litres posted into the tank by deliveries decanted in this shift. */
  receivedLitres: number;
  actualLitres: number | null;
  varianceLitres: number | null;
  variancePct: number | null;
  withinTolerance: boolean | null;
  nominalLitres: number;
  safeFill: number;
  deadStock: number;
}

export interface CashUpView {
  cashUpId: string;
  staffId: string;
  fullName: string;
  status: string;
  salesValue: number;
  cashDeclared: number;
  electronicDeclared: number;
  creditTotal: number;
  discountTotal: number;
  shortageRaised: number;
  overageRaised: number;
  /** Money the server could not account for. Must be zero, or be a named shortage. */
  /** Short (+) or over (-) against the expected cash. */
  unallocated: number;
  /** Handed in exactly what was owed. */
  isBalanced: boolean;
  // the statement (730): from the meters to the cash in hand
  meteredLitres: number;
  testLitres: number;
  ownUseLitres: number;
  returnedLitres: number;
  soldLitres: number;
  fuelValue: number;
  shopValue: number;
  mobileMoney: number;
  cardAndVouchers: number;
  agreedPrices: number;
  cashDropped: number;
  cashAtClose: number;
  /** fuel + shop - mobile money - card - credit - agreed prices - discounts - drops */
  /** Less than the currency's smallest unit, settled as rounding. */
  rounding: number;
  expectedCash: number;
}

export interface ShiftDetail {
  shift: ShiftSummary;
  assignments: AssignmentView[];
  tanks: TankView[];
  cashUps: CashUpView[];
  /** How far the two meters on a nozzle may differ, in litres (company policy). */
  meterToleranceLitres: number;
}

/** close-preview runs the real close and rolls it back. This is its answer. */
export interface PreviewResult {
  shiftId: string;
  meterEvents: number;
  tanksReconciled: number;
  exceptions: number;
  cashUps: CashUpView[];
  tanks: TankView[];
}

export interface CloseResult {
  shiftId: string;
  meterEvents: number;
  tanksReconciled: number;
  cashUps: number;
  exceptions: number;
}

export interface ShiftPriceRow {
  productCode: string;
  unitPrice: number;
}

export interface ReturnToTankRow {
  id: string;
  nozzleId: string;
  nozzleLabel: string;
  litres: number;
  reason: string;
  recordedBy: string;
  witnessedBy: string | null;
  recordedAt: string;
}

export interface ClosureContext {
  prices: ShiftPriceRow[];
  returns: ReturnToTankRow[];
}

// --- shift operations -------------------------------------------------------

export interface ExceptionView {
  /** bigint on the server; carried as a number because it is small and local. */
  id: number;
  entity: string;
  entityId: string;
  code: string;
  level: string;
  detail: string;
  raisedAt: string;
  resolvedByName: string | null;
  resolvedAt: string | null;
  resolution: string | null;
  /** (1100) Why you may not clear it (your own shift; CRITICAL below manager), or null. */
  cannotResolve: string | null;
}

// --- admin and operations ---------------------------------------------------

export interface SessionRow {
  id: string;
  fullName: string;
  employeeNo: string;
  issuedAt: string;
  expiresAt: string;
  lastSeenAt: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface AuditRow {
  /** bigint on the server, carried as a number: it is only ever displayed. */
  id: number;
  actorName: string | null;
  entity: string;
  entityId: string;
  action: string;
  occurredAt: string;
  ipAddress: string | null;
}

export interface PendingPriceView {
  id: string;
  productCode: string;
  oldPrice: number | null;
  newPrice: number;
  /** When it should take effect. The shift is cut at this point, not before. */
  effectiveFrom: string;
  source: string;
  directiveRef: string | null;
}

// --- loss reporting ---------------------------------------------------------

export interface DailyLossRow {
  businessDate: string;
  productCode: string;
  tankCode: string;
  soldLitres: number;
  receivedLitres: number;
  /** What the books say should be in the tank. */
  bookLitres: number;
  /** What the dip found. */
  actualLitres: number;
  /** Book minus actual. Negative means more fuel than expected. */
  lossLitres: number;
  lossPct: number | null;
  lossValue: number;
  /** Head office sees every site's tanks: whose this is. */
  siteName: string;
}

export interface DivergenceRow {
  businessDate: string;
  nozzleLabel: string;
  productCode: string;
  /** The legal figure: what the attendant is billed on. */
  mechanicalLitres: number;
  electronicLitres: number | null;
  divergenceLitres: number | null;
  divergencePct: number | null;
  attendantName: string;
}

// --- analytics ---------------------------------------------------------------

export interface RevenuePoint {
  date: string;
  siteName: string;
  revenue: number;
  litres: number;
}

export interface FuelGradeSlice {
  gradeCode: string;
  gradeName: string;
  litres: number;
  revenue: number;
}

// --- sales during the shift ---------------------------------------------------

export interface CreditSaleView {
  id: string;
  customerName: string;
  plateNo: string | null;
  attendantName: string;
  productCode: string;
  litres: number;
  /** The shift's price for the grade, applied by the server. */
  unitPrice: number;
  amount: number;
  voucherNo: string | null;
  recordedAt: string;
}

export interface DrySaleView {
  id: string;
  /** Who sold it. The close needs a cash-up for everyone who sold. */
  sellerId: string;
  sellerName: string;
  receiptNo: string | null;
  totalAmount: number;
  recordedAt: string;
}

// --- depot ----------------------------------------------------------------

export interface DepotDayRow {
  shiftId: string;
  businessDate: string;
  state: string;
  openedAt: string;
  closedAt: string | null;
  loads: number;
  litresOut: number;
  revenue: number;
  /** Null without report.view: cost is not a forecourt figure. */
  cost: number | null;
  /** Null without report.view: revenue less margin is the cost. */
  margin: number | null;
  loadsBelowCost: number;
  transfersOut: number;
  transferLitres: number;
  deliveriesIn: number;
  deliveredLitres: number;
  /** DAY or NIGHT (820). */
  label: string;
}

export interface BulkSaleRow {
  /** The buyer: a load opens their statement. */
  customerId: string;
  id: string;
  invoiceNo: string;
  truckReg: string;
  driverName: string | null;
  destination: string | null;
  customerName: string;
  productCode: string;
  tankCode: string;
  litres: number;
  meteredLitres: number | null;
  dippedLitres: number | null;
  /** METER or DIP: which figure the customer is billed on. */
  basis: string;
  unitPrice: number;
  /** What the fuel cost, carried with the sale so a loss is visible. Null without report.view. */
  unitCost: number | null;
  /** Sold under cost: sent to everyone, without the figure. */
  belowCost: boolean;
  amount: number;
  paymentTerms: string;
  loadedAt: string;
  recordedByName: string;
  /** The depot's day the load belongs to: a load at 02:00 is the night before's. */
  businessDate: string;
  /** The time it loaded on the depot's own clock. */
  loadedClock: string | null;
  siteId: string;
}

export interface TransferRow {
  id: string;
  reference: string;
  fromSite: string;
  fromTank: string;
  toSite: string;
  toTank: string;
  productCode: string;
  litres: number;
  /** (1250) What reached the receiving tank, and why any is missing. */
  receivedLitres: number;
  lossReason: string | null;
  /** Null without report.view. */
  unitCost: number | null;
  /** Null without report.view. */
  value: number | null;
  truckReg: string | null;
  movedAt: string;
  recordedByName: string;
}

export interface BelowCostRow {
  id: string;
  invoiceNo: string;
  truckReg: string;
  customerName: string;
  productCode: string;
  loadedAt: string;
  litres: number;
  unitPrice: number;
  unitCost: number;
  marginPerLitre: number;
  margin: number;
}

// --- stock counts ---------------------------------------------------------

export interface StockCountLine {
  tankId: string;
  tankCode: string;
  productCode: string;
  /** What the ledger says is in the tank at the moment of counting. */
  bookLitres: number;
  countedLitres: number;
  /** Counted minus book. */
  varianceLitres: number;
  varianceReason: string | null;
}

export interface DryCountLineView {
  itemId: string;
  sku: string;
  name: string;
  bookQty: number;
  countedQty: number;
  varianceQty: number;
  varianceReason: string | null;
}

// --- suppliers and the profit statement ----------------------------------------

export interface SupplierBalanceRow {
  supplierId: string;
  code: string;
  name: string;
  billed: number;
  paid: number;
  /** Billed minus paid: what is still owed to them. */
  balance: number;
  oldestInvoice: string | null;
  earliestDue: string | null;
  overdue: boolean;
}

export interface DeliveryView {
  id: string;
  deliveryNoteNo: string;
  supplierName: string | null;
  truckReg: string | null;
  status: string;
  sealsIntact: boolean | null;
  arrivedAt: string | null;
  settleUntil: string | null;
  /** What the note says was loaded. */
  loadedLitres: number;
  /** What the dips say arrived. */
  receivedLitres: number | null;
  /** Received minus loaded. Negative is fuel lost between depot and tank. */
  transitVariance: number | null;
  /** (1160) When a manager approved the received truck; null while it waits. */
  approvedAt: string | null;
  approvedByName: string | null;
  approvalNote: string | null;
  /** Who dipped it in: they cannot approve it. */
  receivedBy: string | null;
}

export interface CategoryTotal {
  category: string;
  amount: number;
  fromTill: number;
  entries: number;
}

export interface ProfitStatement {
  from: string;
  to: string;
  fuelRevenue: number;
  fuelCost: number;
  fuelMargin: number;
  shopRevenue: number;
  shopCost: number;
  shopMargin: number;
  grossMargin: number;
  expenses: number;
  expensesFromTill: number;
  stockLossValue: number;
  shortagesRaised: number;
  shortagesRecovered: number;
  discountsGiven: number;
  ownUseLitres: number;
  ownUseCost: number;
  netPosition: number;
  expenseBreakdown: CategoryTotal[];
  /** Fuel paid for on the note and never received, at the invoice price. */
  transitLossValue: number;
  /** Litres sold whose cost is unknown: counted apart, NOT costed at 0 (540). */
  uncostedFuelLitres: number;
}

// --- credit ageing and statements ---------------------------------------------

export interface AgeingRow {
  customerId: string;
  code: string;
  name: string;
  creditLimit: number;
  paymentTermsDays: number;
  balance: number;
  current30: number;
  days31To60: number;
  days61To90: number;
  over90: number;
  oldestDays: number | null;
  /** Owed beyond the customer's own agreed terms. */
  pastTerms: number;
  headroom: number;
  isActive: boolean;
  /** Paid beyond everything billed: money on account. */
  unappliedCredit: number;
}

export interface StatementLineRow {
  at: string;
  kind: string;
  reference: string;
  vehicle: string | null;
  litres: number | null;
  debit: number;
  credit: number;
  runningBalance: number;
  /** The screen of the record behind the line: a purchase opens its shift. */
  link: string | null;
  /** The station's day the line belongs to: what the statement is dated and filtered by. */
  businessDate: string;
  /** The time of day on the clock of the site where it happened. */
  clock: string | null;
  /** The sale, load or payment behind the line. */
  recordId: string;
}

/** One customer payment, with what it paid off and where it sits in the books. */
export interface PaymentDetail {
  id: string;
  customerId: string;
  customerName: string;
  amount: number;
  method: string;
  reference: string | null;
  evidenceUrl: string | null;
  receivedByName: string;
  receivedAt: string;
  businessDate: string;
  clock: string | null;
  balanceBefore: number;
  balanceAfter: number;
  applied: PaymentApplied[];
  journal: PaymentJournalLine[];
  bank: PaymentBankLine | null;
}

export interface PaymentApplied {
  chargeId: string;
  /** FORECOURT or DEPOT */
  source: string;
  businessDate: string;
  reference: string | null;
  chargeAmount: number;
  appliedAmount: number;
  link: string | null;
}

export interface PaymentJournalLine {
  accountCode: string;
  accountName: string;
  amount: number;
  postingDate: string;
}

export interface PaymentBankLine {
  txnDate: string;
  description: string;
  reference: string;
  amount: number;
  accountName: string;
}

// --- management reports --------------------------------------------------------

export interface SiteLine {
  siteName: string;
  siteKind: string;
  litres: number;
  revenue: number;
  margin: number;
  marginPerLitre: number | null;
}
export interface ApprovalItem {
  kind: string;
  description: string;
  amount: number | null;
  since: string;
  ageDays: number;
}
export interface ConcentrationRow {
  name: string;
  balance: number;
  sharePct: number;
  oldestDays: number | null;
  overdue: boolean;
}

export interface DirectorsSummary {
  from: string;
  to: string;
  revenue: number;
  grossMargin: number;
  netPosition: number;
  marginPerLitre: number;
  totalLitres: number;
  stockLossLitres: number;
  stockLossValue: number;
  stockLossPct: number | null;
  receivables: number;
  receivablesPastTerms: number;
  payables: number;
  payablesOverdue: number;
  cashOnHand: number;
  workingCapital: number;
  openExceptions: number;
  criticalExceptions: number;
  loadsBelowCost: number;
  belowCostValue: number;
  sites: SiteLine[];
  awaiting: ApprovalItem[];
  concentration: ConcentrationRow[];
}

export interface LossSummary {
  productCode: string;
  totalSold: number;
  totalLoss: number;
  totalLossValue: number;
  lossPct: number | null;
  daysWithLoss: number;
  daysMeasured: number;
  worstDayLitres: number;
  worstDate: string | null;
  /** The company's monthly loss tolerance, % of litres sold. */
  tolerancePct: number | null;
  /** This period lost more than the tolerance allows. */
  overTolerance: boolean;
}
export interface CumulativeLossRow {
  businessDate: string;
  productCode: string;
  dayLossLitres: number;
  dayLossValue: number;
  daySoldLitres: number;
  cumulativeLossLitres: number;
  cumulativeLossValue: number;
  cumulativeSoldLitres: number;
  cumulativeLossPct: number | null;
}
/** (1160) One tank on one business day: dip gain or loss, trucks' gain and loss, running total. */
export interface GainLossDayRow {
  siteName: string;
  tankCode: string;
  productCode: string;
  businessDate: string;
  /** Positive a gain, negative a loss. */
  dipLitres: number;
  dipValue: number;
  truckGainLitres: number;
  /** Litres short on the day's trucks, as a positive figure. */
  truckLossLitres: number;
  truckLossValue: number;
  trucks: number;
  /** Dip + truck gain - truck loss. */
  dayLitres: number;
  /** The tank's running total from the first day shown. */
  cumulativeLitres: number;
}
/** (1160) One grade in one month: what the month's stock adjustment comes to. */
export interface GainLossMonthRow {
  siteName: string;
  productCode: string;
  month: string;
  dipLitres: number;
  dipValue: number;
  truckGainLitres: number;
  truckLossLitres: number;
  truckLossValue: number;
  trucks: number;
  monthLitres: number;
}
export interface AttendantScoreRow {
  staffId: string;
  fullName: string;
  shifts: number;
  litresSold: number;
  salesValue: number;
  shortagesRaised: number;
  shortageRate: number;
  exceptionsAgainst: number;
  /** Their badge: a row opens their shortages. */
  employeeNo: string;
}
export interface StockCardRow {
  movementId: number;
  occurredAt: string;
  kind: string;
  signedLitres: number;
  runningLitres: number;
  tankCode: string;
  productCode: string;
  /** The record behind the movement. */
  link: string | null;
}
export interface SitePerformanceRow {
  siteId: string;
  siteCode: string;
  siteName: string;
  siteKind: string;
  businessDate: string;
  retailLitres: number;
  retailRevenue: number;
  retailCost: number;
  bulkLitres: number;
  bulkRevenue: number;
  bulkCost: number;
  revenue: number;
  cost: number;
  margin: number;
}
export interface DutyPeriodRow {
  businessDate: string;
  label: string;
  segments: number;
  startedAt: string;
  endedAt: string | null;
  fullySignedOff: boolean;
  firstShiftId: string | null;
  /** Every shift in the duty period, in order. */
  shiftIds: string[];
  /** Why each segment was cut: a price change, a handover. */
  cutReasons: string[] | null;
}
/**
 * One shift's measured sales on a business date. Sales are known per shift --
 * meters are read at close -- so this is the finest honest breakdown.
 */
export interface ShiftSalesPoint {
  shiftId: string;
  label: string;
  segment: number;
  state: string;
  openedAt: string;
  closedAt: string | null;
  litres: number;
  revenue: number;
}

// --- administration -----------------------------------------------------------

/** The trading policy: every tolerance the variance checks read. */
export interface PolicyRow {
  shiftVariancePct: number;
  shiftVarianceLitres: number;
  /** The depot's own limits; null = the station's. */
  depotVariancePct: number | null;
  depotVarianceLitres: number | null;
  monthlyVariancePct: number;
  dipAgreementMm: number;
  waterAlarmMm: number;
  waterAlarmLitres: number;
  allowDipAboveChart: boolean;
  meterDivergencePct: number;
  pumpTestTolerancePct: number;
  transitLossPct: number;
  postDecantSettleMin: number;
  cashVarianceAlert: number;
  /** Most cash an attendant should carry between drops (580/590); 0 = off. */
  attendantCashCap: number | null;   // nullable on save: left out, the setting stays
  /** A stock variance this small is dipstick noise and is not raised (590). */
  dipNoiseLitres: number | null;
  /** The most the two meters' litres may differ at a close (730). */
  meterPairToleranceLitres: number | null;
  maxShortageCarry: number;
  requireSecondApproverAbove: number;
  breakShiftOnPriceChange: boolean;
  allowCreditSales: boolean;
  evidenceGraceHours: number;
}

// --- equipment, as the save accepts it (and load-for-edit returns it) ---------

export interface UpsertTank {
  code: string;
  productId: string;
  nominalLitres: number;
  safeFill: number;
  deadStock: number;
  maxDipMm: number;
  /** Left out: a new tank starts at 3,000 L, an existing one keeps its level. */
  reorderLitres?: number | null;
}

export interface UpsertPump {
  code: string;
  make: string | null;
  serialNo: string | null;
}

export interface UpsertNozzle {
  code: string;
  pumpId: string;
  tankId: string;
  integerDigits: number;
  maxFlowLpm: number;
  /** Set after the person confirms a pump with other than 1, 2 or 4 nozzles. */
  confirmNozzleCount?: boolean;
}

// --- cash position, shift detail, rosters ----------------------------------------

export interface CashPositionView {
  businessDate: string;
  cashCollected: number;
  cashBanked: number;
  /** That day's collected minus that day's banked. Negative on a day that banked earlier cash. */
  onHand: number;
  /** Cash in the station at the end of this day, over all history. The figure to read. */
  runningOnHand: number;
}

export interface ActivityItem {
  kind: string;
  description: string;
  litres: number | null;
  amount: number | null;
  recordedBy: string;
  at: string;
}

export interface ShiftActivity {
  pumpTests: number;
  pumpTestLitres: number;
  ownUseDraws: number;
  ownUseLitres: number;
  creditSales: number;
  creditValue: number;
  drySales: number;
  dryValue: number;
  handovers: number;
  items: ActivityItem[];
}

export interface AttendantTenderRow {
  cashUpId: string;
  attendantName: string;
  employeeNo: string;
  settlement: string;
  channelCode: string | null;
  channelName: string | null;
  tillNumber: string | null;
  amount: number;
  reference: string | null;
}

export interface RosterTemplateLine {
  nozzleId: string;
  nozzleCode: string;
  pumpCode: string;
  attendantId: string;
  attendantName: string;
}

export interface RosterTemplateView {
  id: string;
  name: string;
  label: string | null;
  lines: RosterTemplateLine[];
}

/** A closed shift with its money and tank variance -- the shift report, in one query. */
export interface GradeFigure {
  code: string;
  litres: number;
  value: number;
  varianceLitres: number;
}

export interface ShiftReportRow {
  id: string;
  businessDate: string;
  label: string;
  state: string;
  openedByName: string;
  /** (1230) SCHEDULED, AUDIT, PRICE_CHANGE...; and who closed it. */
  closedReason?: string | null;
  closedByName?: string | null;
  siteName: string;
  /** Fuel sold, as charged to the attendants: each line rounded. */
  salesValue: number;
  salesLitres: number;
  /** Shop and lubricant sales, charged to their sellers. */
  shopValue: number;
  openExceptions: number;
  cashDeclared: number;
  electronicDeclared: number;
  creditTotal: number;
  /** Credit at an agreed price: the pump value less what the customer owes. */
  priceAgreementTotal: number;
  discountTotal: number;
  shortageRaised: number;
  /** fuel + shop = cash + electronic + credit + agreed-price + discounts + shortage - overage */
  overageRaised: number;
  /** Closing dip minus book as at the close. Negative is fuel missing. */
  varianceLitres: number;
  /** The variance at each tank's average cost. */
  varianceValue: number;
  /** Each fuel on its own; they sum to the litres, value and variance above. */
  grades: GradeFigure[];
}

// --- cash drops (580) ---------------------------------------------------------

export interface CashDropRow {
  id: string;
  seqNo: number;
  attendantId: string;
  attendant: string;
  amount: number;
  witness: string;
  bookRef: string | null;
  droppedAt: string;
  recordedBy: string;
  voidedAt: string | null;
  voidReason: string | null;
}

export interface CashDropTotal {
  attendantId: string;
  dropped: number;
  drops: number;
}

export interface DropWitness {
  id: string;
  fullName: string;
  role: string;
}

/**
 * GET /api/shifts/{id}/channel-cutoffs (1320): each card terminal, mobile-money
 * till and voucher channel of the station, with the shift's last transaction
 * on it and the one the shift before recorded.
 */
export interface ChannelCutoffRow {
  channelId: string;
  code: string;
  name: string;
  kind: string;
  tillNumber: string | null;
  lastTxnRef: string | null;
  lastTxnAmount: number | null;
  recordedBy: string | null;
  recordedAt: string | null;
  previousRef: string | null;
  previousAmount: number | null;
  previousShiftId: string | null;
}

/** GET /api/shifts/{id}/cash-drops */
export interface CashDropList {
  cap: number;
  drops: CashDropRow[];
  byAttendant: CashDropTotal[];
  witnesses: DropWitness[];
}

// --- agreed customer prices (600) -------------------------------------------

/** GET /api/credit/customers/{id}/prices */
export interface CustomerPriceRow {
  id: string;
  productId: string;
  product: string;
  /** A fixed agreed price, or null for a margin. */
  price: number | null;
  /** Per litre on the pump price, or null for a fixed price. */
  margin: number | null;
  validFrom: string;
  validTo: string | null;
  reason: string;
  authorisedBy: string;
  inForce: boolean;
}

// --- the books (610/620) -----------------------------------------------------

export interface LedgerLine {
  postingDate: string | null;
  eventAt: string | null;
  journalId: string | null;
  source: string;
  memo: string;
  party: string | null;
  qty: number | null;
  debit: number | null;
  credit: number | null;
  balance: number;
  /** The screen of the record behind the line: a line opens its cause. */
  link: string | null;
}
export interface ReceivableRow {
  customerId: string;
  code: string;
  name: string;
  creditLimit: number;
  billed: number;
  paid: number;
  subledger: number;
  ledger: number;
  difference: number;
  /** Credit sales on shifts still open: on the account, not yet in the books. */
  inOpenShifts: number;
  current0To30: number;
  days31To60: number;
  days61To90: number;
  over90: number;
  lastPayment: string | null;
  oldestUnpaid: string | null;
}
export interface ControlRow {
  control: string;
  detail: string;
  ledger: number;
  record: number | null;
  difference: number | null;
  unit: string;
  /** true agrees, false differs, null for information */
  ok: boolean | null;
}
export interface JournalRow {
  id: string;
  postingDate: string;
  eventAt: string;
  source: string;
  memo: string;
  total: number;
  reversesId: string | null;
  reversed: boolean;
  postedBy: string | null;
  /** The screen of the record behind the journal. */
  link: string | null;
}
export interface JournalLineRow {
  code: string;
  account: string;
  debit: number | null;
  credit: number | null;
  qty: number | null;
  party: string | null;
  memo: string | null;
}
export interface AccountRow {
  code: string;
  name: string;
  type: string;
  control: string | null;
}
export interface StatementLine {
  code: string;
  name: string;
  amount: number;
}
export interface ProfitAndLoss {
  from: string;
  to: string;
  income: StatementLine[];
  totalIncome: number;
  costOfSales: StatementLine[];
  grossProfit: number;
  expenses: StatementLine[];
  totalExpenses: number;
  netProfit: number;
}

// --- bank and mobile money (630) ---------------------------------------------

export interface MoneyAccountRow {
  id: string;
  kind: string;
  name: string;
  institution: string;
  accountRef: string | null;
  channelCode: string | null;
  isDefault: boolean;
  bookBalance: number;
  lastStatement: string | null;
  /** (1300) Card terminals that pay into this account. */
  cardTerminals: number;
  /** (1300) Their takings not yet received from the bank. */
  cardTakingsDue: number;
}
/** (1300) One terminal's card takings for one shift, not yet received. */
export interface CardTakingsRow {
  channelId: string;
  terminal: string;
  tillNumber: string | null;
  onDate: string;
  memo: string | null;
  amount: number;
  glLineIds: number[];
  link: string | null;
  /** (1320) The channel's last transaction that shift: where its takings end on the statement. */
  lastTxnRef: string | null;
  lastTxnAmount: number | null;
  /** (1320) The last transaction the shift before recorded: where they start. */
  previousRef: string | null;
}
export interface BankRecSummary {
  statementBalance: number;
  statementDate: string | null;
  inTransit: number;
  notPresented: number;
  statementOnly: number;
  bookBalance: number;
  difference: number;
  unmatchedBook: number;
  unmatchedStatement: number;
  staleBook: number;
}
export interface BankRecItem {
  side: string;
  id: string;
  onDate: string;
  amount: number;
  description: string | null;
  reference: string | null;
  /** For a books item, the record behind it. */
  link: string | null;
  /** (1320) The channel's last transaction that shift: where its takings end on the statement. */
  lastTxnRef: string | null;
  lastTxnAmount: number | null;
  /** (1320) The last transaction the shift before recorded: where they start. */
  previousRef: string | null;
}
export interface BankReconciliation {
  summary: BankRecSummary;
  items: BankRecItem[];
}

/** One person's holding of one nozzle in one shift, by both meters (GET /api/shifts/pump-history). */
export interface PumpHistoryRow {
  shiftId: string;
  businessDate: string;
  shiftLabel: string;
  shiftState: string;
  nozzleCode: string;
  productCode: string;
  attendantName: string;
  openingManual: number;
  closingManual: number | null;
  openingElectronic: number | null;
  closingElectronic: number | null;
  manualLitres: number;
  electronicLitres: number | null;
  divergenceLitres: number | null;
  reason: string | null;
  rolledOver: boolean;
}

/** A pump and its nozzles' holdings, newest first. */
export interface PumpHistory {
  pumpId: string;
  pumpCode: string;
  make: string | null;
  serialNo: string | null;
  siteName: string;
  /** How far the two meters may differ, in litres (company policy). */
  toleranceLitres: number;
  rows: PumpHistoryRow[];
}

/** One delivery line on a truck's statement (GET /api/deliveries/trucks). */
export interface TruckStatementRow {
  deliveryId: string;
  siteName: string;
  siteKind: string;
  deliveredOn: string;
  truckReg: string;
  transporter: string;
  driverName: string | null;
  deliveryNoteNo: string;
  supplierName: string | null;
  productCode: string;
  tankCode: string;
  /** The delivery note's quantity at 20 C. */
  at20Litres: number;
  dipBeforeLitres: number | null;
  dipAfterLitres: number | null;
  soldDuringLitres: number;
  /** Into the tank: dip after - dip before + sold during the offload. */
  receivedLitres: number;
  gainLitres: number;
  lossLitres: number;
  unitCost: number | null;
  /** The loss at cost: what the transporter owes. */
  lossValue: number;
  /** (1160) The manager's approval of the truck; null while it waits. */
  approvedAt: string | null;
  approvedByName: string | null;
  approvalNote: string | null;
  /** (1240) What the tank should read after: dip before + note at 20 C - sold during. */
  expectedAfterLitres?: number | null;
  transporterId?: string | null;
}

/** (1240) A transporter's short trucks: owed once approved, cleared, left to deduct. */
export interface TransporterBalanceRow {
  transporterId: string;
  name: string;
  owedApproved: number;
  awaitingApproval: number;
  shortTrucks: number;
  deducted: number;
  paid: number;
  waived: number;
  toDeduct: number;
}

/** A transporter on the company's list (GET /api/deliveries/transporters). */
export interface TransporterChoice {
  id: string;
  name: string;
  phone: string | null;
}

/** An invoice or a payment on a supplier's account, and the balance owed after it. */
export interface SupplierStatementLine {
  onDate: string;
  kind: string;
  reference: string;
  billed: number;
  paid: number;
  balance: number;
  due: string | null;
}

/** A received delivery no supplier invoice has claimed yet. */
export interface UninvoicedDelivery {
  deliveryId: string;
  deliveryNoteNo: string;
  deliveredOn: string;
  value: number;
}

/** One supplier's account (GET /api/accounts/suppliers/{id}/statement). */
export interface SupplierStatement {
  supplierId: string;
  code: string;
  name: string;
  contact: string | null;
  lines: SupplierStatementLine[];
  uninvoiced: UninvoicedDelivery[];
}

/** One movement on an item's stock card (GET /api/dry-stock/items/{id}/card). */
export interface DryCardLine {
  businessDate: string;
  occurredAt: string;
  kind: string;
  qty: number;
  onHandAfter: number;
  unitPrice: number | null;
  unitCost: number | null;
  shiftId: string | null;
  note: string | null;
}

// ---------------------------------------------------------------------------
// Opening balances (/api/opening-balances): what the company had on the day
// before it started in FCMS.
// ---------------------------------------------------------------------------
export interface OpeningSite {
  id: string;
  code: string;
  name: string;
}

export interface OpeningTank {
  tankId: string;
  siteId: string;
  siteName: string;
  tankCode: string;
  productName: string;
  nominalLitres: number;
  /** The tank already has stock movements: correct it with a stock count. */
  hasHistory: boolean;
  litres: number | null;
  unitCost: number | null;
  asOf: string | null;
  recordedByName: string | null;
}

export interface OpeningItem {
  itemId: string;
  sku: string;
  name: string;
  hasHistory: boolean;
  qty: number | null;
  unitCost: number | null;
  asOf: string | null;
}

export interface OpeningParty {
  partyId: string;
  code: string;
  name: string;
  siteId: string | null;
  siteName: string | null;
}

export interface OpeningAccount {
  id: string;
  kind: 'CUSTOMER' | 'SUPPLIER';
  partyId: string;
  partyCode: string;
  partyName: string;
  siteId: string;
  siteName: string;
  asOf: string;
  /** Positive: owed (to us by a customer, by us to a supplier). Negative: paid ahead. */
  amount: number;
  reference: string;
  recordedByName: string;
  recordedAt: string;
  voidedAt: string | null;
  voidReason: string | null;
}

export interface OpeningOverview {
  sites: OpeningSite[];
  /** The site whose shop stock is listed; null when head office has not chosen one. */
  shopSiteId: string | null;
  tanks: OpeningTank[];
  items: OpeningItem[];
  customers: OpeningParty[];
  suppliers: OpeningParty[];
  accounts: OpeningAccount[];
}

// ---------------------------------------------------------------------------
// Signing in on a server with several companies; first and temporary
// passwords (migration 1020).
// ---------------------------------------------------------------------------
export interface SignInOptions {
  /** True when the server holds more than one company: ask for its sign-in code. */
  askCompany: boolean;
}

export interface FirstPassword {
  employeeNo: string;
  fullName: string;
  signInCode: string;
  /** Shown once; only its hash is kept. */
  password: string;
}

export interface TemporaryPasswordIssued {
  employeeNo: string;
  /** Shown once; only its hash is kept. */
  password: string;
}

// ---------------------------------------------------------------------------
// Switching a company off; bank matches (migration 1040).
// ---------------------------------------------------------------------------
export interface CompanySwitched {
  name: string;
  isActive: boolean;
  /** Sessions ended when it was switched off. */
  sessionsEnded: number;
}

export interface BankMatchRow {
  id: string;
  kind: 'AUTO' | 'MANUAL' | 'POSTED';
  matchedAt: string;
  matchedBy: string | null;
  firstDate: string | null;
  lastDate: string | null;
  bookTotal: number;
  statementTotal: number;
  bookLines: number;
  statementLines: number;
  description: string | null;
}

// ---------------------------------------------------------------------------
// The group view (/api/group, 1090): companies in several countries read
// together, each converted at the group's own monthly rates.
// ---------------------------------------------------------------------------
export interface GroupSummaryRow {
  groupName: string;
  reportingCurrency: string;
  /** The currencies, other than the reporting one, that need a rate. */
  currencies: string[];
}

/** One company for a month, in its OWN currency; rates are units of it per 1 of the reporting currency, null when none entered. */
export interface GroupCompanyRow {
  tenantId: string;
  company: string;
  country: string;
  currency: string;
  isActive: boolean;
  reportingCurrency: string;
  averageRate: number | null;
  closingRate: number | null;
  sales: number;
  grossMargin: number;
  stockGainLoss: number;
  netResult: number;
  litresSold: number;
  cashAndBank: number;
  receivables: number;
  fuelStock: number;
  fuelStockLitres: number;
  payables: number;
}

export interface SetGroupRate {
  currency: string;
  month: string;
  averageRate: number;
  closingRate: number;
}

export interface SetCompanyGroup {
  groupName: string | null;
  reportingCurrency: string | null;
}

/** (1260) Head office's lowest depot price for a product. */
export interface FloorPriceRow {
  productId: string;
  productCode: string;
  siteId: string | null;
  siteName: string | null;
  unitPrice: number;
  effectiveFrom: string;
  setByName: string;
}

/** (1260) A depot load below the floor, waiting for head office. */
export interface PriceRequestRow {
  id: string;
  siteName: string;
  customerId: string;
  customerName: string;
  productId: string;
  productCode: string;
  unitPrice: number;
  floorPrice: number;
  litres: number;
  reason: string;
  requestedByName: string;
  requestedAt: string;
  status: 'PENDING' | 'APPROVED' | 'REFUSED' | 'USED';
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}

/** (1270) Shop stock given to a named person for one shift. */
export interface DryCustodyRow {
  id: string;
  holderId: string;
  holderName: string;
  place: 'NOZZLE_DISPLAY' | 'SHOP';
  nozzleCode: string | null;
  itemId: string;
  itemName: string;
  issuedQty: number;
  soldQty: number;
  countedQty: number | null;
  shortQty: number | null;
  charged: number | null;
  countedByName: string | null;
  countedAt: string | null;
}

/** (1270) A shop stock write-off waiting for head office's accountant. */
export interface DryWriteoffRow {
  id: string;
  siteName: string;
  itemName: string;
  kind: string;
  qty: number;
  valueAtCost: number;
  reason: string;
  requestedByName: string;
  requestedAt: string;
  status: 'PENDING' | 'APPROVED' | 'REFUSED';
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}

/** (1290) One thing waiting for head office. */
export interface ApprovalRow {
  kind: 'TRUCK' | 'STOCK_COUNT' | 'PRICE' | 'WRITEOFF';
  id: string;
  siteName: string;
  summary: string;
  litres: number | null;
  gainLitres: number | null;
  amount: number | null;
  requestedByName: string | null;
  waitingSince: string;
  actAt: string;
}
