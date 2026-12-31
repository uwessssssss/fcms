#!/usr/bin/env python3
"""
FCMS simulator -- months of trading at the demo station, through the REAL
database functions and the API's own SQL, on a movable clock.

Run it through tools/sim/run.sh, which starts a throwaway PostgreSQL server
with simclock.so preloaded. Before every action this script moves that
server's clock to the simulated moment, so now(), every column default and
every rule (meter plausibility, drops only while open, approval after close)
sees the time the action "happened". Nothing is backdated afterwards.

Each action runs as the app role (fcms_app) with app.tenant_id and
app.staff_id set, exactly as the API runs: row-level security, the station
scope, grants and triggers all apply. Where the API calls a function
(fn_open_shift, fn_close_shift, fn_record_cash_drop, fn_receive_delivery) so
does this; where the API runs an INSERT, this runs the same INSERT, column for
column (see the comments naming each service).

What a simulated day holds, deliberately imperfect:
  * DAY 06:00-18:00 and NIGHT 18:00-06:00, two attendants a shift, rotating
  * hourly sales on every nozzle, busier by day and at the weekend
  * cash dropped to the safe as it builds up, witnessed by the supervisor;
    now and then an attendant skips the last drop (CASH_HELD_OVER_CAP)
  * mobile money and card tenders; credit sales to the two station accounts
  * a morning pump test, returned to the tank
  * shop sales while stock lasts; a weekly restock
  * deliveries when a tank runs low, with a small transit loss
  * price changes every ~12 days, applied when the next shift opens (560)
  * dip noise on every close; now and then a real loss of fuel
  * now and then an attendant comes up short
  * the manager approves each shift the morning after, banks the takings,
    pays the bills; customers settle their accounts weekly
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import random
import struct
import subprocess
import sys
import time
import uuid
from zoneinfo import ZoneInfo

KAMPALA = ZoneInfo("Africa/Kampala")
T = "0a000000-0000-4000-8000-000000000001"
SITE = "0b000000-0000-4000-8000-000000000001"
MGR = ["10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000005"]
SUP = {"DAY": "10000000-0000-4000-8000-000000000002", "NIGHT": "10000000-0000-4000-8000-000000000003"}
ATT = ["10000000-0000-4000-8000-000000000010", "10000000-0000-4000-8000-000000000011",
       "10000000-0000-4000-8000-000000000012", "10000000-0000-4000-8000-000000000013"]
NAMES = {ATT[0]: "Moses", ATT[1]: "Peter", ATT[2]: "Alice", ATT[3]: "John"}
TANKS = {"PMS": "0d000000-0000-4000-8000-000000000001", "AGO": "0d000000-0000-4000-8000-000000000002"}
PRODUCTS = {"PMS": "0c000000-0000-4000-8000-000000000001", "AGO": "0c000000-0000-4000-8000-000000000002"}
NOZZLES = {f"N{i}": f"0f000000-0000-4000-8000-00000000000{i}" for i in range(1, 10)}
NOZZLE_PRODUCT = {n: ("PMS" if int(n[1:]) % 2 else "AGO") for n in NOZZLES}
CUSTOMERS = ["12000000-0000-4000-8000-000000000001", "12000000-0000-4000-8000-000000000002"]
DEPOT_MGR = "10000000-0000-4000-8000-0000000000d1"     # Brian Tumusiime: signs off the depot's shifts
DEPOT_SUP = "10000000-0000-4000-8000-0000000000d2"     # Agnes Akello: runs the depot day
# The depot (db/seed/depot.sql): its site, its two big tanks, its wholesalers.
DEPOT = "0b000000-0000-4000-8000-000000000002"
DEPOT_TANKS = {"PMS": "0d000000-0000-4000-8000-00000000d001", "AGO": "0d000000-0000-4000-8000-00000000d002"}
DEPOT_SAFE = {"PMS": 114000.0, "AGO": 142500.0}
WHOLESALERS = {"12000000-0000-4000-8000-00000000d001": ("Hoima", ["UBJ 447M", "UBJ 512M"]),
               "12000000-0000-4000-8000-00000000d002": ("Fort Portal", ["UAH 882K", "UAH 903K"]),
               "12000000-0000-4000-8000-00000000d003": ("Mubende", ["UBD 210P"])}
DEPOT_DRIVERS = ["Byaruhanga Peter", "Otim Charles", "Kato Ivan", "Nsubuga Paul"]
SUPPLIERS: list[str] = []   # the seed gives suppliers fresh ids; read at start
# (810) Who carries the fuel, and owes any shortage. Fictional names.
TRANSPORTERS = ["Lakeside Haulage", "Rwenzori Tankers", "Kyoga Fuel Transport"]
TRUCKS = {"Lakeside Haulage": ["UBH 214K", "UBH 377K"], "Rwenzori Tankers": ["UBF 902E", "UBF 118E"],
          "Kyoga Fuel Transport": ["UAZ 640P", "UAZ 655P"]}

# Litres a day across the station, before day-of-week and random swing.
# Kiboga's station sold about 2,100 L a day in August 2026 (director reports).
DAILY_LITRES = {"PMS": 1300.0, "AGO": 850.0}
HOURLY_SHAPE = [0.2, 0.15, 0.1, 0.1, 0.2, 0.5, 0.9, 1.3, 1.4, 1.3, 1.2, 1.2,
                1.3, 1.2, 1.1, 1.2, 1.4, 1.5, 1.3, 1.0, 0.8, 0.6, 0.4, 0.3]
SHOP_ITEMS = [  # sku-level ids from one_station.sql; weight, typical qty
    ("11000000-0000-4000-8000-000000000020", 6, 3), ("11000000-0000-4000-8000-000000000021", 4, 2),
    ("11000000-0000-4000-8000-000000000002", 3, 1), ("11000000-0000-4000-8000-000000000001", 1, 1),
    ("11000000-0000-4000-8000-000000000004", 1, 1), ("11000000-0000-4000-8000-000000000012", 1, 1),
]


class Db:
    """psql, one transaction per call, as the app role on the moved clock."""

    def __init__(self, clock_file: str, dbname: str, port: str):
        self.clock_file, self.dbname, self.port = clock_file, dbname, port
        self.calls = 0

    def at(self, when: dt.datetime) -> None:
        offset_us = int(when.timestamp() * 1e6 - time.time() * 1e6)
        with open(self.clock_file, "r+b") as f:
            f.write(struct.pack("<q", offset_us))

    def run(self, staff: str, sql: str) -> list[list[str]]:
        script = (
            "\\set ON_ERROR_STOP 1\nBEGIN;\nSET LOCAL ROLE fcms_app;\n"
            f"SELECT set_config('app.tenant_id', '{T}', true), set_config('app.staff_id', '{staff}', true) \\g /dev/null\n"
            f"{sql}\nCOMMIT;\n"
        )
        p = subprocess.run(
            ["psql", "-X", "-q", "-At", "-F", "\t", "-h", "localhost", "-p", self.port, "-U", "postgres",
             "-d", self.dbname, "-f", "-"],
            input=script, capture_output=True, text=True)
        self.calls += 1
        if p.returncode != 0:
            raise RuntimeError(f"SQL failed:\n{p.stderr.strip()}\n--- script ---\n{sql[:3000]}")
        return [line.split("\t") for line in p.stdout.splitlines() if line.strip()]

    def one(self, staff: str, sql: str) -> str:
        rows = self.run(staff, sql)
        return rows[-1][0] if rows else ""


def q(v) -> str:
    """A SQL literal."""
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, (int, float)):
        return repr(round(v, 3)) if isinstance(v, float) else str(v)
    return "'" + str(v).replace("'", "''") + "'"


def r2(x: float) -> float:
    """Round half away from zero to cents, like PostgreSQL's round(numeric, 2)."""
    return math.floor(abs(x) * 100 + 0.5) / 100 * (1 if x >= 0 else -1)


class Sim:
    def voucher(self, n: int) -> str:
        """A voucher book's number: random as a real book's look, but each one
        used once, as the database now insists (1170, DUPLICATE_VOUCHER)."""
        used = self.__dict__.setdefault('_vouchers', set())
        while n in used:
            n += 1
        used.add(n)
        return f'V-{n}'

    def __init__(self, db: Db, start: dt.date, days: int, seed: int):
        self.db, self.start, self.days = db, start, days
        self.rng = random.Random(seed)
        self.tot = {}           # nozzle -> totalizer
        self.elec = {}          # nozzle -> electronic head (730): its own scale, the same litres
        self.physical = {}      # product -> litres actually in the tank
        self.drop_book = 1
        self.receipt = 1
        self.dn = 1
        self.slip = 1
        self.stats = {k: 0 for k in ("shifts", "cutoffs", "drops", "credit_sales", "shop_sales", "deliveries",
                                     "price_changes", "shortages", "losses", "over_cap", "pump_tests",
                                     "bankings", "payments", "expenses", "restocks",
                                     "agreed_price_sales", "supplier_invoices", "supplier_payments",
                                     "withdrawals", "statement_lines", "bank_charges", "card_days",
                                     "depot_shifts", "depot_loads", "depot_cash_loads", "depot_below_cost",
                                     "depot_deliveries", "depot_payments", "transfers")}
        self.dphys: dict[str, float] = {}   # product -> litres actually in the depot tank
        self.invoice_no = 2100
        self.depot_cash = 0.0                 # cash loads of the shift in hand, banked after the close
        self.incoming: dict[str, float] = {}  # product -> litres sent from the depot, reaching the station's tank this morning
        self.transfer_no = 3
        self.pending_delivery: dict[str, float] = {}
        self.to_invoice: list[tuple] = []   # (delivery_id, supplier, amount, note no)
        self.to_pay: list[tuple] = []       # (invoice_id, supplier, amount, due date)
        self.next_price_day = 9
        # Statements as the bank and the networks would issue them (630).
        self.bank_lines: list[tuple] = []                       # (date, amount, text, ref)
        self.momo_lines: dict[str, list] = {"MTN_MOMO": [], "AIRTEL": []}   # (at, amount, text, ref)
        self.card_seq = 0          # (1320) the PDQ's running receipt number
        self.accounts: dict[str, str] = {}
        self.short_banked = False

    # ---- helpers -----------------------------------------------------------
    def local(self, d: dt.date, hour: float) -> dt.datetime:
        base = dt.datetime(d.year, d.month, d.day, tzinfo=KAMPALA)
        return base + dt.timedelta(hours=hour)

    def book(self, product: str) -> float:
        return float(self.db.one(SUP["DAY"], f"SELECT round(fn_book_stock({q(TANKS[product])}), 3);"))

    def load_start(self, when: dt.datetime) -> None:
        self.db.at(when)
        for n, nid in NOZZLES.items():
            v = self.db.one(SUP["DAY"], f"SELECT COALESCE(max(volume_totalizer), 0) FROM meter_reading WHERE nozzle_id = {q(nid)};")
            self.tot[n] = float(v) if float(v) > 0 else float(self.rng.randint(150_000, 600_000))
            e = self.db.one(SUP["DAY"], f"SELECT COALESCE(max(electronic_totalizer), 0) FROM meter_reading WHERE nozzle_id = {q(nid)};")
            # The electronic head reads a different total -- only its litres compare.
            self.elec[n] = float(e) if float(e) > 0 else round(self.tot[n] * 1.7 + self.rng.randint(1_000, 90_000), 2)
        for p in TANKS:
            self.physical[p] = self.book(p)
        for p, tid in DEPOT_TANKS.items():
            self.dphys[p] = float(self.db.one(MGR[0], f"SELECT round(fn_book_stock({q(tid)}), 3);"))
        # Wholesale limits sized to wholesale: a load is 40-100 million.
        self.db.run(MGR[0], "UPDATE credit_customer SET credit_limit = 400000000 WHERE code LIKE 'WHL-%';")
        SUPPLIERS[:] = [r[0] for r in self.db.run(SUP["DAY"], "SELECT id FROM supplier ORDER BY name;")]
        # (840) The company's transporters, as the deliveries screen adds them.
        for name in TRANSPORTERS:
            self.db.run(SUP["DAY"], f"""INSERT INTO transporter (tenant_id, name)
                SELECT {q(T)}, {q(name)} WHERE NOT EXISTS (SELECT 1 FROM transporter WHERE lower(name) = lower({q(name)}));""")
        # The money accounts (630): the collections account, and a wallet per network.
        self.accounts["BANK"] = self.db.one(MGR[0], f"""
INSERT INTO money_account (tenant_id, site_id, kind, name, institution, account_ref, is_default)
VALUES ({q(T)}, {q(SITE)}, 'BANK', 'Stanbic Kiboga collections', 'Stanbic Bank', 'Kiboga collections', TRUE) RETURNING id;""")
        for ch, net in (("MTN_MOMO", "MTN"), ("AIRTEL", "Airtel")):
            self.accounts[ch] = self.db.one(MGR[0], f"""
INSERT INTO money_account (tenant_id, site_id, kind, name, institution, channel_id)
SELECT {q(T)}, {q(SITE)}, 'MOBILE_MONEY', {q(net + ' merchant wallet')}, {q(net)}, pc.id
  FROM payment_channel pc WHERE pc.site_id = {q(SITE)} AND pc.code = {q(ch)} RETURNING id;""")
        # (1300) The card terminal pays into the collections account.
        self.db.run(MGR[0], f"""UPDATE payment_channel SET money_account_id = {q(self.accounts['BANK'])}
 WHERE site_id = {q(SITE)} AND code = 'VISA_MC';""")
        # What the seed already put in the bank is on the statement too.
        for d0, amt, memo in self.db.run(MGR[0], f"SELECT on_date, amount, memo FROM fn_money_account_book({q(self.accounts['BANK'])});"):
            self.bank_lines.append((dt.date.fromisoformat(d0), float(amt), memo or 'Opening', ''))
        if not SUPPLIERS:
            raise RuntimeError("no suppliers in the seed")
        # Agreed prices (600): the transporter on credit terms of pump + 80,
        # the farm on a fixed diesel price that the pump will drift away from.
        start_ago = float(self.db.one(MGR[0], f"""SELECT new_price FROM price_change
            WHERE product_id = {q(PRODUCTS['AGO'])} AND status = 'EXECUTED' ORDER BY effective_from DESC LIMIT 1;"""))
        self.db.run(MGR[0], f"""
INSERT INTO customer_price (tenant_id, customer_id, product_id, margin, reason, authorised_by)
VALUES ({q(T)}, {q(CUSTOMERS[1])}, {q(PRODUCTS['AGO'])}, 80, 'Credit terms: pump + 80, 30 days', {q(MGR[0])});
INSERT INTO customer_price (tenant_id, customer_id, product_id, price, reason, authorised_by)
VALUES ({q(T)}, {q(CUSTOMERS[0])}, {q(PRODUCTS['AGO'])}, {start_ago - 100}, 'Season contract, fixed', {q(MGR[0])});""")

    # ---- the day -------------------------------------------------------------
    def run(self) -> None:
        self.load_start(self.local(self.start, 5))
        for i in range(self.days):
            d = self.start + dt.timedelta(days=i)
            if i == self.next_price_day:
                self.price_change(d)
                self.next_price_day += self.rng.randint(9, 15)
            if i > 0:
                self.morning_office(d)
            # The depot first: its day (07:00) can send a station top-up at
            # 07:30, inside the station's day shift (06:00), which then counts
            # it. Each site's clock still only runs forward.
            self.depot_day(d, i)
            for label, open_h in (("DAY", 6.0), ("NIGHT", 18.0)):
                self.shift(d, i, label, open_h)
            dbook = {p: float(self.db.one(MGR[0], f"SELECT round(fn_book_stock({q(t)}), 1);")) for p, t in DEPOT_TANKS.items()}
            print(f"  {d}  shifts {self.stats['shifts']:4d}  PMS {self.physical['PMS']:8.0f} L  "
                  f"AGO {self.physical['AGO']:8.0f} L  depot PMS {self.dphys['PMS']:7.0f}/{dbook['PMS']:7.0f}  "
                  f"AGO {self.dphys['AGO']:7.0f}/{dbook['AGO']:7.0f}  ({self.db.calls} calls)", flush=True)

    def price_change(self, d: dt.date) -> None:
        """A manager schedules new pump prices the evening before (OperationsService)."""
        self.db.at(self.local(d, -8))  # 16:00 the day before
        mgr = MGR[0]
        sql = []
        for p in ("PMS", "AGO"):
            delta = self.rng.choice([-1, 1, 1]) * self.rng.randint(2, 8) * 10
            sql.append(f"""
INSERT INTO price_change (tenant_id, site_id, product_id, old_price, new_price, effective_from,
                          source, directive_ref, document_url, status, authorised_by)
SELECT {q(T)}, {q(SITE)}, {q(PRODUCTS[p])},
       (SELECT new_price FROM price_change WHERE site_id = {q(SITE)} AND product_id = {q(PRODUCTS[p])}
           AND status = 'EXECUTED' ORDER BY effective_from DESC LIMIT 1),
       (SELECT new_price FROM price_change WHERE site_id = {q(SITE)} AND product_id = {q(PRODUCTS[p])}
           AND status = 'EXECUTED' ORDER BY effective_from DESC LIMIT 1) + {delta},
       {q(self.local(d, 5).isoformat())}, 'OMC_DIRECTIVE', {q(f'OMC price notice {d:%d %b}')}, NULL, 'PENDING', {q(mgr)};""")
        self.db.run(mgr, "\n".join(sql))
        self.stats["price_changes"] += 1

    def morning_office(self, d: dt.date) -> None:
        """Bank yesterday's cash, pay bills, take customer payments, restock the shop."""
        y = d - dt.timedelta(days=1)
        mgr = MGR[d.toordinal() % 2]
        self.db.at(self.local(d, 9.5))
        cash = float(self.db.one(mgr, f"""
SELECT COALESCE(-SUM(mm.amount), 0) FROM money_movement mm JOIN shift sh ON sh.id = mm.shift_id
 WHERE sh.site_id = {q(SITE)} AND sh.business_date = {q(str(y))} AND mm.settlement = 'CASH';"""))
        till_paid = 0.0
        # Small cash bills come out of the till before banking.
        if self.rng.random() < 0.35:
            till_paid = float(self.rng.choice([15000, 20000, 35000, 50000]))
            self.expense(mgr, y, "CONSUMABLES", "Cleaning materials and toilet paper", till_paid, "TILL_CASH")
        if y.weekday() == 0:
            self.expense(mgr, y, "POWER", "UMEME token, forecourt and office", 180000, "BANK")
        if y.day == 1:
            self.expense(mgr, y, "SECURITY", "Night guard services, monthly", 600000, "BANK")
            self.expense(mgr, y, "RENT", "Plot rent, monthly", 1500000, "BANK")
        if y.day == 28:
            self.expense(mgr, y, "WAGES", "Forecourt wages, monthly", 4200000, "BANK")
        if y.day == 1:
            # CatalogueService.RecordIncomeAsync: the kiosk on the forecourt is
            # invoiced its rent; it pays later, so it is owed, not cash.
            self.db.run(mgr, f"""
INSERT INTO other_income (tenant_id, site_id, category_id, business_date, description,
                          quantity, unit_price, amount, settlement, reference, recorded_by)
SELECT {q(T)}, {q(SITE)}, c.id, {q(str(y))}, 'Kiosk rent, monthly', 1, 400000, 400000,
       'ACCOUNT', 'KIOSK-' || {q(y.strftime('%Y%m'))}, {q(mgr)}
  FROM income_category c WHERE c.tenant_id = {q(T)} AND c.code = 'RENT';""")
            self.stats["income"] = self.stats.get("income", 0) + 1
        if self.rng.random() < 0.08:
            self.expense(mgr, y, "REPAIRS", "Nozzle hose and swivel replaced", float(self.rng.choice([85000, 120000, 240000])), "BANK")
        to_bank = round(cash - till_paid, 2)
        if to_bank > 0:
            # OperationsService.RecordBankingAsync
            self.db.run(mgr, f"""
INSERT INTO banking (tenant_id, site_id, business_date, amount, currency, bank_name,
                     account_ref, slip_no, slip_url, banked_by)
SELECT {q(T)}, {q(SITE)}, {q(str(y))}, {to_bank}, t.base_currency, 'Stanbic Bank', 'Kiboga collections',
       {q(f'DS-{self.slip:05d}')}, NULL, {q(mgr)} FROM tenant t WHERE t.id = {q(T)};""")
            # Most deposits show the same day; some the next. Once, halfway,
            # the bank credits 50,000 less than the slip says (planted).
            credited = to_bank
            if not self.short_banked and d >= self.start + dt.timedelta(days=self.days // 2):
                credited, self.short_banked = to_bank - 50000, True
            self.bank_lines.append((d + dt.timedelta(days=self.rng.choice([0, 0, 0, 1])), credited,
                                    'CASH DEPOSIT KIBOGA', f'DS-{self.slip:05d}'))
            self.slip += 1
            self.stats["bankings"] += 1
        # Customers settle on Tuesdays and Fridays (CreditService.RecordPaymentAsync).
        if d.weekday() in (1, 4):
            for c in CUSTOMERS:
                bal = float(self.db.one(mgr, f"SELECT balance FROM fn_customer_headroom({q(c)});"))
                if bal > 0:
                    amt = round(bal * self.rng.choice([1.0, 1.0, 0.8, 0.6]), -3)
                    if amt > 0:
                        self.db.run(mgr, f"""
INSERT INTO credit_payment (tenant_id, customer_id, amount, method, reference, evidence_url, received_by)
VALUES ({q(T)}, {q(c)}, {amt}, 'BANK', {q(f'EFT {d:%Y%m%d}')}, NULL, {q(mgr)});""")
                        self.bank_lines.append((d, amt, 'INWARD EFT CUSTOMER', f'EFT {d:%Y%m%d}'))
                        self.stats["payments"] += 1
        # Supplier invoices for yesterday's deliveries; payments as they fall
        # due (AccountsService.RecordSupplierInvoiceAsync / RecordSupplierPaymentAsync).
        for delivery_id, supplier, amount, dn, *at in self.to_invoice:
            inv_site = at[0] if at else SITE
            # (1150) a depot's papers are kept by the depot's own manager
            by = DEPOT_MGR if inv_site == DEPOT else mgr
            inv = self.db.one(by, f"""
INSERT INTO supplier_invoice (tenant_id, site_id, supplier_id, invoice_no, invoice_date, due_date, amount, currency,
                              notes, recorded_by)
SELECT {q(T)}, {q(inv_site)}, {q(supplier)}, {q('INV-' + dn[3:])}, {q(str(y))}, {q(str(y + dt.timedelta(days=14)))},
       {amount}, t.base_currency, NULL, {q(by)} FROM tenant t WHERE t.id = {q(T)} RETURNING id;""")
            self.db.run(by, f"INSERT INTO supplier_invoice_delivery (invoice_id, delivery_id) VALUES ({q(inv)}, {q(delivery_id)});")
            self.to_pay.append((inv, supplier, amount, y + dt.timedelta(days=14), inv_site))
            self.stats["supplier_invoices"] += 1
        self.to_invoice.clear()
        for item in [x for x in self.to_pay if x[3] <= d]:
            inv, supplier, amount, due, pay_site = item
            by = DEPOT_MGR if pay_site == DEPOT else mgr   # (1150)
            self.db.run(by, f"""
INSERT INTO supplier_payment (tenant_id, site_id, supplier_id, invoice_id, amount, currency, method, reference,
                              paid_on, recorded_by)
SELECT {q(T)}, {q(pay_site)}, {q(supplier)}, {q(inv)}, {amount}, t.base_currency, 'BANK', {q('EFT ' + str(d))},
       {q(str(d))}, {q(by)} FROM tenant t WHERE t.id = {q(T)};""")
            self.bank_lines.append((d, -amount, 'OUTWARD EFT SUPPLIER', 'EFT ' + str(d)))
            self.to_pay.remove(item)
            self.stats["supplier_payments"] += 1

        # Mondays: the MoMo wallets are emptied to the bank, less a float, with
        # the network's fee (MoneyAccountService.TransferAsync).
        if d.weekday() == 0:
            for ch in ("MTN_MOMO", "AIRTEL"):
                bal = float(self.db.one(mgr, f"SELECT COALESCE(SUM(amount), 0) FROM fn_money_account_book({q(self.accounts[ch])});"))
                amount = math.floor((bal - 200_000) / 100_000) * 100_000
                if amount > 0:
                    fee = float(min(round(amount * 0.005, -2), 15000))
                    at = self.local(d, 10.5)
                    self.db.at(at)
                    self.db.run(mgr, f"""
INSERT INTO money_transfer (tenant_id, site_id, from_account, to_account, amount, fee, reference, transferred_at, recorded_by)
VALUES ({q(T)}, {q(SITE)}, {q(self.accounts[ch])}, {q(self.accounts['BANK'])}, {amount}, {fee},
        {q(f'WD {ch} {d:%Y%m%d}')}, now(), {q(mgr)});""")
                    self.momo_lines[ch].append((at, -(amount + fee), 'WITHDRAWAL TO BANK', f'WD {ch} {d:%Y%m%d}'))
                    self.bank_lines.append((d, amount, 'MOMO SETTLEMENT ' + ch, f'WD {ch} {d:%Y%m%d}'))
                    self.stats["withdrawals"] += 1
                    self.db.at(self.local(d, 9.5))
        # The bank's monthly fee, which only the statement knows about.
        if (d + dt.timedelta(days=1)).day == 1:
            self.bank_lines.append((d, -25000.0, 'MONTHLY LEDGER FEE', ''))
        # A standing order nobody recorded (planted, once).
        if d == self.start + dt.timedelta(days=self.days // 3):
            self.bank_lines.append((d, -180000.0, 'STANDING ORDER 0042', 'SO0042'))

        # Weekly shop restock (DryStockService.ReceiveAsync).
        if d.weekday() == 1:
            sql = []
            for item, _, _ in SHOP_ITEMS:
                sql.append(f"""
INSERT INTO dry_movement (tenant_id, site_id, item_id, kind, qty, signed_qty, unit_cost, note, recorded_by)
SELECT {q(T)}, {q(SITE)}, {q(item)}, 'PURCHASE_IN', n, n, round(fn_dry_price({q(SITE)}, {q(item)}) * 0.8, 2),
       'Weekly restock', {q(mgr)}
  FROM (SELECT GREATEST(0, CASE WHEN fn_dry_price({q(SITE)}, {q(item)}) > 50000 THEN 10 ELSE 60 END
                         - fn_dry_on_hand({q(item)}, {q(SITE)}))::int AS n) x WHERE n > 0;""")
            self.db.run(SUP["DAY"], "\n".join(sql))
            self.stats["restocks"] += 1

    def expense(self, who: str, d: dt.date, cat: str, desc: str, amount: float, paid_from: str) -> None:
        # AccountsService.RecordExpenseAsync
        self.db.run(who, f"""
INSERT INTO expense (tenant_id, site_id, business_date, category, description, amount, currency,
                     paid_from, reference, supplier_id, receipt_url, recorded_by)
SELECT {q(T)}, {q(SITE)}, {q(str(d))}, {q(cat)}::expense_category, {q(desc)}, {amount}, t.base_currency,
       {q(paid_from)}, NULL, NULL, NULL, {q(who)} FROM tenant t WHERE t.id = {q(T)};""")
        if paid_from == "BANK":
            self.bank_lines.append((d + dt.timedelta(days=1), -amount, 'CHEQUE/EFT ' + desc[:20].upper(), ''))
        self.stats["expenses"] += 1

    # ---- one shift ---------------------------------------------------------
    def shift(self, d: dt.date, day_i: int, label: str, open_h: float) -> None:
        rng, db = self.rng, self.db
        sup = SUP[label]
        week = (d.toordinal() // 7) % 2
        pair = (ATT[0:2] if (label == "DAY") ^ bool(week) else ATT[2:4])
        # Two attendants share nine nozzles: first takes the odd pumps' side.
        roster = {n: pair[0] if int(n[1:]) <= 5 else pair[1] for n in NOZZLES}

        t_open = self.local(d, open_h) + dt.timedelta(minutes=2)
        db.at(t_open)
        dips = [{"tank_id": TANKS[p], "product_litres": round(self.physical[p] + rng.gauss(0, 2.5), 1),
                 "water_litres": 0} for p in TANKS]
        ros = [{"nozzle_id": NOZZLES[n], "attendant_id": roster[n], "volume_totalizer": round(self.tot[n], 3),
                "electronic_totalizer": round(self.elec[n], 2)}
               for n in NOZZLES]
        # ShiftService.OpenAsync -> fn_open_shift
        shift_id = db.one(sup, f"SELECT fn_open_shift({q(SITE)}, {q(label)}, {q(sup)}, "
                               f"{q(json.dumps(dips))}::jsonb, {q(json.dumps(ros))}::jsonb, NULL, NULL);")
        rows = db.run(sup, f"""
SELECT n.code, na.id FROM nozzle_assignment na JOIN nozzle n ON n.id = na.nozzle_id WHERE na.shift_id = {q(shift_id)};
SELECT 'price', p.code, fn_shift_price({q(shift_id)}, p.id) FROM product p WHERE p.id IN ({q(PRODUCTS['PMS'])}, {q(PRODUCTS['AGO'])});""")
        assign = {r[0]: r[1] for r in rows if r[0] != "price"}
        price = {r[1]: float(r[2]) for r in rows if r[0] == "price"}

        # Per attendant running money, and per nozzle litres.
        metered = {n: 0.0 for n in NOZZLES}
        tested = {n: 0.0 for n in NOZZLES}
        owed = {a: 0.0 for a in pair}          # value of everything they sold (unrounded running)
        credit = {a: 0.0 for a in pair}
        tenders = {a: {"MTN_MOMO": 0.0, "AIRTEL": 0.0, "VISA_MC": 0.0} for a in pair}
        # (1320) Where this shift's lines start on each network's statement,
        # and the PDQ's last receipt this shift.
        momo_from = {ch: len(lines) for ch, lines in self.momo_lines.items()}
        last_card = None
        shop = {a: 0.0 for a in pair}
        dropped = {a: 0.0 for a in pair}
        held = {a: 0.0 for a in pair}
        skip_last_drop = {a: rng.random() < 0.05 for a in pair}
        self.stats["over_cap"] += sum(skip_last_drop.values())   # expected CASH_HELD_OVER_CAP

        swing = rng.uniform(0.8, 1.2) * (1.12 if d.weekday() >= 5 else 1.0)
        delivery_hour = 3 if (label == "DAY" and self.pending_delivery) else None

        # Morning pump test on one nozzle, poured back (ForecourtService).
        if label == "DAY":
            n = rng.choice(list(NOZZLES))
            meas = round(rng.uniform(19.92, 20.08), 2)
            db.at(t_open + dt.timedelta(minutes=35))
            db.run(sup, f"""
INSERT INTO pump_test (tenant_id, site_id, shift_id, nozzle_id, can_size_litres, measured_litres,
                       returned_to_tank, tested_by, witnessed_by, photo_url)
SELECT {q(T)}, s.site_id, {q(shift_id)}, {q(NOZZLES[n])}, 20, {meas}, TRUE, {q(sup)}, NULL, NULL
  FROM shift s WHERE s.id = {q(shift_id)};""")
            metered[n] += meas
            tested[n] += meas
            self.physical[NOZZLE_PRODUCT[n]] -= meas   # out through the meter; poured back at close
            self.stats["pump_tests"] += 1

        for h in range(12):
            hour_of_day = int(open_h + h) % 24
            t_hour = t_open + dt.timedelta(hours=h)
            hour_sales = {a: 0.0 for a in pair}
            for n in NOZZLES:
                p = NOZZLE_PRODUCT[n]
                share = DAILY_LITRES[p] / (5 if p == "PMS" else 4)
                lit = max(0.0, rng.gauss(share * HOURLY_SHAPE[hour_of_day] / 21.0 * swing, share * 0.02))
                lit = round(lit, 2)
                metered[n] += lit
                v = lit * price[p]
                owed[roster[n]] += v
                hour_sales[roster[n]] += v
                self.physical[p] -= lit

            # A credit sale now and then, on a diesel nozzle (CreditService.RecordSaleAsync).
            if rng.random() < (0.12 if label == "DAY" else 0.04):
                n = rng.choice([x for x in NOZZLES if NOZZLE_PRODUCT[x] == "AGO"])
                a = roster[n]
                lit = round(rng.choice([40, 60, 80, 100, 150, 200]) + rng.uniform(-3, 3), 2)
                db.at(t_hour + dt.timedelta(minutes=rng.randint(5, 55)))
                cust = rng.choices(CUSTOMERS, weights=[1, 3])[0]   # the transporter buys most
                # Priced as CreditService does: the agreement in force, else the pump.
                row = db.run(sup, f"SELECT customer_price_id, price FROM fn_customer_price({q(cust)}, "
                                  f"{q(PRODUCTS['AGO'])}, {price['AGO']}, now());")
                cp_id, unit = (row[0][0], float(row[0][1])) if row and row[0][0] else (None, price["AGO"])
                amount = r2(lit * unit)
                db.run(sup, f"""
INSERT INTO credit_sale (tenant_id, site_id, shift_id, customer_id, vehicle_id, staff_id, attendant_id,
                         nozzle_id, product_id, litres, unit_price, amount, voucher_no, odometer, signed_by, evidence_url,
                         customer_price_id)
VALUES ({q(T)}, {q(SITE)}, {q(shift_id)}, {q(cust)}, NULL, {q(sup)}, {q(a)}, {q(NOZZLES[n])},
        {q(PRODUCTS['AGO'])}, {lit}, {unit}, {amount}, {q(self.voucher(rng.randint(1000, 9999)))}, NULL, 'Driver', NULL,
        {q(cp_id)});""")
                self.stats["agreed_price_sales"] += 1 if cp_id else 0
                # As the API does: over the customer's limit raises a flag, never a refusal.
                db.run(sup, f"""
SELECT fn_raise_flag({q(T)}, {q(SITE)}, {q(shift_id)}, 'credit_sale', cs.id::text, 'CREDIT_LIMIT_EXCEEDED', 'WARN',
                     jsonb_build_object('customer', cc.name, 'balance', h.balance, 'this_sale', cs.amount))
  FROM credit_sale cs JOIN credit_customer cc ON cc.id = cs.customer_id
 CROSS JOIN LATERAL fn_customer_headroom(cs.customer_id) h
 WHERE cs.id = (SELECT id FROM credit_sale WHERE shift_id = {q(shift_id)} ORDER BY recorded_at DESC LIMIT 1)
   AND h.headroom < 0;""")
                metered[n] += lit
                owed[a] += lit * price["AGO"]
                # The attendant answers for the PUMP value: credit at the agreed
                # price plus the agreed-price line make exactly that at close.
                credit[a] += r2(lit * price["AGO"])
                self.physical["AGO"] -= lit
                self.stats["credit_sales"] += 1

            # Shop sale (DryStockService.RecordSaleAsync).
            if rng.random() < 0.18:
                a = rng.choice(pair)
                item, _, qty = rng.choices(SHOP_ITEMS, weights=[w for _, w, _ in SHOP_ITEMS])[0]
                db.at(t_hour + dt.timedelta(minutes=rng.randint(5, 55)))
                rows = db.run(sup, f"SELECT fn_dry_on_hand({q(item)}, {q(SITE)}), fn_dry_price({q(SITE)}, {q(item)});")
                on_hand, unit = float(rows[0][0]), float(rows[0][1])
                if on_hand >= qty:
                    total = r2(qty * unit)
                    sale_id, line_id = str(uuid.uuid4()), str(uuid.uuid4())
                    db.run(sup, f"""
INSERT INTO dry_sale (id, tenant_id, site_id, shift_id, seller_id, receipt_no, customer_ref, total_amount, currency, recorded_by)
VALUES ({q(sale_id)}, {q(T)}, {q(SITE)}, {q(shift_id)}, {q(a)}, {q(f'R-{self.receipt:05d}')}, NULL, {total}, 'UGX', {q(sup)});
INSERT INTO dry_sale_line (id, tenant_id, sale_id, item_id, qty, unit_price, line_amount, exchange_in_item_id)
VALUES ({q(line_id)}, {q(T)}, {q(sale_id)}, {q(item)}, {qty}, {unit}, {total}, NULL);
INSERT INTO dry_movement (tenant_id, site_id, item_id, shift_id, kind, qty, signed_qty, unit_price, dry_sale_line_id, recorded_by)
VALUES ({q(T)}, {q(SITE)}, {q(item)}, {q(shift_id)}, 'SALE_OUT', {qty}, -{qty}, {unit}, {q(line_id)}, {q(sup)});""")
                    self.receipt += 1
                    shop[a] += total
                    hour_sales[a] += total
                    self.stats["shop_sales"] += 1

            # The tenders this hour: some customers pay by phone or card.
            for a in pair:
                momo = round(hour_sales[a] * rng.uniform(0.08, 0.2), -2)
                ch = "MTN_MOMO" if rng.random() < 0.7 else "AIRTEL"
                tenders[a][ch] += momo
                # On the network's statement, the customers' own payments,
                # each at its minute.
                left, k = momo, rng.randint(1, 3)
                for j in range(k):
                    part = left if j == k - 1 else round(left * rng.uniform(0.2, 0.6), -2)
                    if part > 0:
                        self.momo_lines[ch].append((t_hour + dt.timedelta(minutes=rng.randint(1, 58)), part,
                                                    'MERCHANT PAYMENT', f'MP{rng.randint(10**8, 10**9 - 1)}'))
                    left = round(left - part, 2)
                card = round(hour_sales[a] * 0.03, -3) if rng.random() < 0.1 else 0.0
                tenders[a]["VISA_MC"] += card
                if card > 0:
                    self.card_seq += 1
                    last_card = (f"RRN{self.card_seq:06d}", card)
                held[a] += hour_sales[a] - momo - card

            # The delivery, mid-morning (DeliveryService create + receive).
            # Fuel sent from the depot at 07:30 is in the tank from then on.
            if label == "DAY" and h == 2 and self.incoming:
                for p, litres in self.incoming.items():
                    self.physical[p] += litres
                self.incoming.clear()
            if delivery_hour is not None and h == delivery_hour:
                self.delivery(d, shift_id, sup, t_hour + dt.timedelta(minutes=20))

            # Cash drops, witnessed by the supervisor (CashDropService -> fn_record_cash_drop).
            # An attendant walks to the safe on reaching about 400,000, not on
            # the hour -- so a busy hour means two or three drops, each of what
            # they had on them then.
            for a in pair:
                last_hours = h >= 8
                if last_hours and skip_last_drop[a]:
                    continue
                minute = 10
                while held[a] >= 400_000:
                    amt = 400_000 if held[a] < 800_000 else math.floor(held[a] / 2 / 100_000) * 100_000
                    amt = min(amt, 400_000)
                    minute = min(58, minute + rng.randint(8, 20))
                    db.at(t_hour + dt.timedelta(minutes=minute))
                    db.run(sup, f"SELECT fn_record_cash_drop({q(shift_id)}, {q(a)}, {amt}, {q(sup)}, "
                                f"{q(f'p.{self.drop_book // 30 + 1} l.{self.drop_book % 30 + 1}')}, {q(sup)});")
                    self.drop_book += 1
                    dropped[a] += amt
                    held[a] -= amt
                    self.stats["drops"] += 1

        # ---- close (ShiftClosureService -> fn_close_shift) ----
        t_close = t_open + dt.timedelta(hours=12)
        db.at(t_close)
        for n in NOZZLES:
            self.tot[n] = round(self.tot[n] + metered[n], 3)
            # Two healthy meters: the same litres to within a few tenths (730 allows 1 L).
            self.elec[n] = round(self.elec[n] + metered[n] + max(-0.6, min(0.6, rng.gauss(0, 0.2))), 2)
        for n in NOZZLES:
            self.physical[NOZZLE_PRODUCT[n]] += tested[n]   # poured back
        loss = None
        if rng.random() < 0.025:
            p = rng.choice(["PMS", "AGO"])
            loss = (p, round(rng.uniform(60, 160), 1))
            self.physical[p] -= loss[1]
            self.stats["losses"] += 1
        readings = [{"assignment_id": assign[n], "volume_totalizer": self.tot[n],
                     "electronic_totalizer": self.elec[n], "is_rollover": False} for n in NOZZLES]
        close_dips = [{"tank_id": TANKS[p], "product_litres": round(self.physical[p] + rng.gauss(0, 2.0), 1),
                       "water_litres": 0} for p in TANKS]
        # (1220) A loss past tolerance needs the station's explanation to close.
        if loss:
            for dip in close_dips:
                if dip["tank_id"] == TANKS[loss[0]]:
                    dip["variance_reason"] = "Found short at the closing dip; reported to the manager"

        # What each attendant owes, as the close bills it: one rounded line per
        # nozzle (litres sold = metered less returned tests) plus shop sales.
        bill = {a: 0.0 for a in pair}
        for n in NOZZLES:
            bill[roster[n]] += r2(round(metered[n] - tested[n], 3) * price[NOZZLE_PRODUCT[n]])
        cashups = []
        for a in pair:
            owes = r2(bill[a] + shop[a])
            electronic = sum(tenders[a].values())
            cash = r2(owes - credit[a] - electronic - dropped[a])
            reason = None
            if rng.random() < 0.05 and cash > 60_000:
                short = float(rng.choice([2000, 5000, 10000, 20000, 35000, 50000]))
                cash = r2(cash - short)
                reason = "Counted twice with the supervisor; short"
                self.stats["shortages"] += 1
            cashups.append({"attendant_id": a, "cash": cash,
                            "tenders": [{"channel_code": c, "amount": v, "reference": f"{c}-{d:%m%d}-{a[-2:]}"}
                                        for c, v in tenders[a].items() if v > 0],
                            **({"shortage_reason": reason} if reason else {})})
        # (1320) Before closing, the supervisor records each till's and the
        # PDQ's last transaction: the network's own last payment this shift
        # (its reference and amount, as on the statement) and the last receipt.
        cutoffs = {}
        for ch, lines in self.momo_lines.items():
            paid = [ln for ln in lines[momo_from[ch]:] if ln[2] == 'MERCHANT PAYMENT']
            if paid:
                last = max(paid, key=lambda ln: ln[0])
                cutoffs[ch] = (last[3], last[1])
        if last_card:
            cutoffs["VISA_MC"] = last_card
        for ch, (ref, amt) in cutoffs.items():
            db.run(sup, f"SELECT fn_set_channel_cutoff({q(shift_id)}, "
                        f"(SELECT id FROM payment_channel WHERE site_id = {q(SITE)} AND code = {q(ch)}), "
                        f"{q(ref)}, {amt}, {q(sup)});")
            self.stats["cutoffs"] += 1
        db.one(sup, f"SELECT fn_close_shift({q(shift_id)}, {q(sup)}, 'SCHEDULED', {q(json.dumps(readings))}::jsonb, "
                    f"{q(json.dumps(close_dips))}::jsonb, {q(json.dumps(cashups))}::jsonb)::text;")
        self.stats["shifts"] += 1

        # The manager signs it off (ShiftService.ApproveAsync). A minute after
        # close, before the next shift opens: the clock must never run
        # backwards, or rows written "earlier" fall outside what was booked.
        db.at(t_close + dt.timedelta(minutes=1))
        mgr = MGR[d.toordinal() % 2]
        db.run(mgr, f"UPDATE shift SET state = 'APPROVED', approved_by = {q(mgr)}, approved_at = now() "
                    f"WHERE id = {q(shift_id)} AND state = 'DECLARED';")

        # Order fuel when a tank will not last two days.
        for p in TANKS:
            if self.physical[p] < DAILY_LITRES[p] * 2.6 + 300 and p not in self.pending_delivery:
                self.pending_delivery[p] = 0

    def delivery(self, d: dt.date, shift_id: str, sup: str, when: dt.datetime) -> None:
        rng, db = self.rng, self.db
        self.db.at(when)
        dn = f"DN-{d:%y%m}{self.dn:03d}"
        self.dn += 1
        supplier = rng.choice(SUPPLIERS)
        lines = []
        nominal = {"PMS": 19000, "AGO": 28500}
        for p in list(self.pending_delivery):
            room = nominal[p] - self.physical[p] - 500
            loaded = min(room, 10000 if p == "PMS" else 15000)
            loaded = math.floor(loaded / 1000) * 1000
            if loaded < 3000:
                continue
            cost = round(self.current_price(p, shift_id) * rng.uniform(0.895, 0.915))
            lines.append((p, loaded, cost))
        self.pending_delivery.clear()
        if not lines:
            return
        # (840) A transporter runs a few trucks of its own: a truck's record is worth reading.
        carrier = rng.choice(TRANSPORTERS)
        truck = rng.choice(TRUCKS[carrier])
        delivery_id = db.one(sup, f"""
INSERT INTO delivery (tenant_id, site_id, supplier_id, delivery_note_no, invoice_no, depot, transporter, transporter_id,
                      truck_reg, driver_name, seal_numbers, status, arrived_at)
SELECT {q(T)}, {q(SITE)}, {q(supplier)}, {q(dn)}, {q('INV-' + dn[3:])}, 'Jinja', tr.name, tr.id,
        {q(truck)}, 'Driver', NULL, 'ARRIVED', now() FROM transporter tr WHERE tr.name = {q(carrier)} RETURNING id;""")
        sql = []
        for p, loaded, cost in lines:
            sql.append(f"""
INSERT INTO delivery_line (tenant_id, delivery_id, tank_id, product_id, loaded_litres, unit_cost)
SELECT {q(T)}, {q(delivery_id)}, {q(TANKS[p])}, t.product_id, {loaded}, {cost} FROM tank t WHERE t.id = {q(TANKS[p])};""")
        db.run(sup, "\n".join(sql))
        sql = []
        for p, loaded, cost in lines:
            before = round(self.physical[p] + rng.gauss(0, 2), 1)
            # (810) Most trucks land a little short; some a little over (the
            # dips are compared as measured, not at 20 C).
            received = round(loaded * (1 + rng.uniform(-0.0025, 0.002)), 1)
            self.physical[p] += received
            # Pumps on this tank kept selling during the offload half the time:
            # the after dip misses those litres, so they are added back. They
            # are counted again by the meters, as the station's sales.
            sold = rng.choice([0, 0, rng.randint(5, 40)])
            after = round(self.physical[p] - sold + rng.gauss(0, 2), 1)
            for ctx, litres in (("PRE_DELIVERY", before), ("POST_DELIVERY", after)):
                sql.append(f"""
INSERT INTO dip_reading (tenant_id, site_id, tank_id, context, dip_mm, water_dip_mm, gross_litres, water_litres,
                         product_litres, evidence, recorded_by, captured_at)
SELECT {q(T)}, t.site_id, {q(TANKS[p])}, {q(ctx)}::dip_context, NULL, 0, {litres}, 0, {litres}, 'PENDING', {q(sup)}, now()
  FROM tank t WHERE t.id = {q(TANKS[p])};""")
            sql.append(f"""
UPDATE delivery_line SET
  dip_before_id = (SELECT id FROM dip_reading WHERE tank_id = {q(TANKS[p])} AND context = 'PRE_DELIVERY' ORDER BY id DESC LIMIT 1),
  dip_after_id  = (SELECT id FROM dip_reading WHERE tank_id = {q(TANKS[p])} AND context = 'POST_DELIVERY' ORDER BY id DESC LIMIT 1),
  received_litres = {round(after - before + sold, 1)}, sold_during_decant = {sold}, rejected_litres = 0, rejection_reason = NULL
 WHERE delivery_id = {q(delivery_id)} AND tank_id = {q(TANKS[p])};""")
        sql.append(f"UPDATE delivery SET seals_intact = TRUE, seal_photo_url = NULL, decant_ended_at = now(), status = 'DECANTING' WHERE id = {q(delivery_id)};")
        sql.append(f"SELECT fn_receive_delivery({q(delivery_id)}, {q(shift_id)}, {q(sup)})::text;")
        db.run(sup, "\n".join(sql))
        self.stats["deliveries"] += 1
        # The supplier bills what was loaded, at the agreed cost.
        self.to_invoice.append((delivery_id, supplier, sum(round(loaded * cost, 2) for _, loaded, cost in lines), dn))

    # ---- the depot (130, 490, 820) -----------------------------------------
    def depot_dips(self, reason: bool) -> str:
        """Every depot tank dipped: what is there, read to within a few litres."""
        rows = []
        for p, tid in DEPOT_TANKS.items():
            litres = round(self.dphys[p] + self.rng.gauss(0, 4), 1)
            item = {"tank_id": tid, "product_litres": litres, "water_litres": 0, "dip_mm": None, "water_dip_mm": None}
            if reason:
                item["variance_reason"] = "Dip reading"
            rows.append(item)
        return q(json.dumps(rows)) + "::jsonb"

    def depot_day(self, d: dt.date, i: int) -> None:
        """The depot's day shift, and on some nights a night shift (DepotService)."""
        mgr = DEPOT_SUP
        self.db.at(self.local(d, 7))
        shift = self.db.one(mgr, f"SELECT fn_open_depot_day({q(DEPOT)}, {q(mgr)}, {self.depot_dips(False)}, NULL, 'DAY');")
        self.stats["depot_shifts"] += 1
        if d.weekday() in (0, 3):
            self.depot_payments(d)
        low = [p for p in DEPOT_TANKS if self.dphys[p] < 45000]
        if low:
            self.depot_delivery(d, shift, low, self.local(d, 7.5))   # before the first load: stock is checked as at each load
        self.depot_transfers(d)
        hours = sorted(self.rng.sample(range(8, 17), self.rng.choice([1, 2, 2, 2, 3])))
        for h in hours:
            self.depot_load(d, self.local(d, h + self.rng.random() * 0.8))
        self.depot_close(d, shift, self.local(d, 17.5))
        if i % 3 == 1:
            self.db.at(self.local(d, 18.5))
            night = self.db.one(mgr, f"SELECT fn_open_depot_day({q(DEPOT)}, {q(mgr)}, {self.depot_dips(False)}, NULL, 'NIGHT');")
            self.stats["depot_shifts"] += 1
            self.depot_load(d, self.local(d, 21 + self.rng.random() * 3))
            self.depot_close(d, night, self.local(d, 29.5))   # 05:30 the next morning

    def depot_close(self, d: dt.date, shift: str, when: dt.datetime) -> None:
        """Close on dips, bank the cash loads, and the manager signs it off
        (DepotService.CloseDayAsync, OperationsService.RecordBankingAsync,
        ShiftService.ApproveAsync) -- a minute apart, the clock running forward."""
        # Closed by the depot's supervisor, signed off by its manager: whoever
        # closes a shift cannot approve it, and a manager approves only their
        # own site (trg_shift_approval_segregation).
        mgr, closer = DEPOT_MGR, DEPOT_SUP
        self.db.at(when)
        self.db.run(closer, f"SELECT fn_close_depot_day({q(shift)}, {q(closer)}, {self.depot_dips(True)}, 'SCHEDULED', NULL)::text;")
        if self.depot_cash > 0:
            self.db.at(when + dt.timedelta(minutes=20))
            slip = f'DS-{self.slip:05d}'
            self.db.run(mgr, f"""
INSERT INTO banking (tenant_id, site_id, business_date, amount, currency, bank_name,
                     account_ref, slip_no, slip_url, banked_by)
SELECT {q(T)}, {q(DEPOT)}, {q(str(d))}, {round(self.depot_cash, 2)}, t.base_currency, 'Stanbic Bank', 'Kiboga collections',
       {q(slip)}, NULL, {q(mgr)} FROM tenant t WHERE t.id = {q(T)};""")
            self.bank_lines.append((when.date(), round(self.depot_cash, 2), 'CASH DEPOSIT KIBOGA DEPOT', slip))
            self.slip += 1
            self.stats["bankings"] += 1
            self.depot_cash = 0.0
        self.db.at(when + dt.timedelta(minutes=21))
        self.db.run(mgr, f"UPDATE shift SET state = 'APPROVED', approved_by = {q(mgr)}, approved_at = now() "
                         f"WHERE id = {q(shift)} AND state = 'DECLARED';")

    def depot_transfers(self, d: dt.date) -> None:
        """A station that needs fuel is sometimes topped up from the depot, at
        cost, instead of from a supplier (DepotService.RecordTransferAsync ->
        fn_transfer_stock). 07:30: after the depot opens and before its first
        load; inside the station's day shift, whose close counts it."""
        nominal = {"PMS": 19000, "AGO": 28500}
        for p in list(self.pending_delivery):
            room = nominal[p] - self.physical[p] - 500
            litres = math.floor(min(room, 10000 if p == "PMS" else 15000) / 1000) * 1000
            if litres < 3000 or self.dphys[p] - litres < 30000 or self.rng.random() >= 0.4:
                continue
            self.db.at(self.local(d, 7.5))
            # The database's count, not ours: fn_transfer_stock moves only what the
            # depot's BOOK holds above dead stock, into what the station's book can
            # take below its safe fill. dphys is physical and can run ahead of the
            # book -- a delivery due at the same 07:30 -- and on the window
            # ending 2026-12-07 a 15,000 L move met a depot holding 11,551.
            fits = self.db.one(DEPOT_SUP, f"""SELECT (fn_book_stock(f.id) - f.dead_stock >= {litres} + 1000
                                                  AND fn_book_stock(t.id) + {litres} <= t.safe_fill)::text
                                                FROM tank f, tank t WHERE f.id = {q(DEPOT_TANKS[p])} AND t.id = {q(TANKS[p])};""")
            if fits != 'true':
                continue
            self.db.run(DEPOT_SUP, f"""SELECT fn_transfer_stock({q(f'TRF-{self.transfer_no:04d}')}, {q(DEPOT_TANKS[p])},
                {q(TANKS[p])}, {litres}, {q(DEPOT_SUP)}, 'UAX 001A', now());""")
            self.transfer_no += 1
            self.dphys[p] -= litres
            self.incoming[p] = self.incoming.get(p, 0.0) + litres
            del self.pending_delivery[p]
            self.stats["transfers"] += 1

    def depot_load(self, d: dt.date, when: dt.datetime) -> None:
        """A wholesaler's truck loads (DepotService.RecordBulkSaleAsync)."""
        rng, mgr = self.rng, DEPOT_SUP
        self.db.at(when)
        p = "AGO" if rng.random() < 0.6 else "PMS"
        tank = DEPOT_TANKS[p]
        room = self.dphys[p] - 2500
        litres = min(rng.choice([8000, 10000, 12000, 15000, 18000, 20000]), math.floor(room / 1000) * 1000)
        if litres < 5000:
            return
        cust = rng.choice(list(WHOLESALERS))
        dest, trucks = WHOLESALERS[cust]
        cost = float(self.db.one(mgr, f"SELECT round(COALESCE(fn_weighted_avg_cost({q(tank)}), 0), 2);"))
        below = rng.random() < 1 / 30
        price = round(cost - rng.randint(10, 40) if below else cost + rng.randint(40, 160), -1)
        # A calibrated meter and the dip agree to a few litres on a load. The
        # depot is held to the station's tolerance (50 L and 0.5%, both), so
        # wider noise here reads as losses that were never planted.
        dipped = round(litres + rng.gauss(0, 5), 1)
        basis = "DIP" if rng.random() < 1 / 6 else "METER"
        billed = dipped if basis == "DIP" else float(litres)
        amount = round(billed * price, 2)
        head = float(self.db.one(mgr, f"SELECT headroom FROM fn_customer_headroom({q(cust)});"))
        terms = "CREDIT" if rng.random() < 0.8 and head >= amount else "CASH"
        self.invoice_no += 1
        sale = self.db.one(mgr, f"""
INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg, driver_name,
                       destination, metered_litres, dipped_litres, litres, basis, unit_price, amount, unit_cost,
                       payment_terms, recorded_by)
SELECT {q(T)}, {q(DEPOT)}, {q(tank)}, t.product_id, {q(cust)}, {q(f'INV-{self.invoice_no}')}, {q(rng.choice(trucks))},
       {q(rng.choice(DEPOT_DRIVERS))}, {q(dest)}, {litres}, {dipped}, {billed}, {q(basis)}, {price}, {amount}, {cost},
       {q(terms)}, {q(mgr)} FROM tank t WHERE t.id = {q(tank)} RETURNING id;""")
        sql = [f"""
INSERT INTO fuel_movement (tenant_id, site_id, tank_id, product_id, kind, litres, signed_litres, unit_cost,
                           unit_price, bulk_sale_id, occurred_at, recorded_by)
SELECT {q(T)}, {q(DEPOT)}, {q(tank)}, t.product_id, 'BULK_OUT', {billed}, -{billed}, {cost}, {price},
       {q(sale)}, now(), {q(mgr)} FROM tank t WHERE t.id = {q(tank)};""",
               f"SELECT fn_record_bulk_credit({q(sale)});"]
        if below:
            sql.append(f"""
SELECT fn_raise_flag({q(T)}, {q(DEPOT)}, NULL, 'bulk_sale', {q(sale)}, 'SOLD_BELOW_COST', 'CRITICAL',
       jsonb_build_object('invoice', {q(f'INV-{self.invoice_no}')}, 'litres', {billed}, 'price', {price},
                          'cost', {cost}, 'loss', round(({cost} - {price}) * {billed}, 2)));""")
            self.stats["depot_below_cost"] += 1
        self.db.run(mgr, "\n".join(sql))
        self.dphys[p] -= dipped
        self.stats["depot_loads"] += 1
        if terms == "CASH":
            self.stats["depot_cash_loads"] += 1
            self.depot_cash += amount

    def depot_delivery(self, d: dt.date, shift_id: str, products: list[str], when: dt.datetime) -> None:
        """A supplier's truck tops up the depot, dipped before and after (810)."""
        rng, db, mgr = self.rng, self.db, DEPOT_SUP
        db.at(when)
        dn = f"DN-{d:%y%m}{self.dn:03d}"
        self.dn += 1
        supplier = rng.choice(SUPPLIERS)
        lines = []
        for p in products:
            loaded = math.floor(min(DEPOT_SAFE[p] - self.dphys[p] - 3000, 36000) / 1000) * 1000
            if loaded < 10000:
                continue
            cost = float(db.one(mgr, f"SELECT round(COALESCE(fn_weighted_avg_cost({q(DEPOT_TANKS[p])}), 0), 2);"))
            lines.append((p, loaded, round(cost * rng.uniform(0.99, 1.015))))
        if not lines:
            return
        carrier = rng.choice(TRANSPORTERS)
        delivery_id = db.one(mgr, f"""
INSERT INTO delivery (tenant_id, site_id, supplier_id, delivery_note_no, invoice_no, depot, transporter, transporter_id,
                      truck_reg, driver_name, seal_numbers, status, arrived_at)
SELECT {q(T)}, {q(DEPOT)}, {q(supplier)}, {q(dn)}, {q('INV-' + dn[3:])}, 'Jinja', tr.name, tr.id,
       {q(rng.choice(TRUCKS[carrier]))}, 'Driver', NULL, 'ARRIVED', now() FROM transporter tr WHERE tr.name = {q(carrier)} RETURNING id;""")
        sql = []
        for p, loaded, cost in lines:
            sql.append(f"""
INSERT INTO delivery_line (tenant_id, delivery_id, tank_id, product_id, loaded_litres, unit_cost)
SELECT {q(T)}, {q(delivery_id)}, {q(DEPOT_TANKS[p])}, t.product_id, {loaded}, {cost} FROM tank t WHERE t.id = {q(DEPOT_TANKS[p])};""")
        db.run(mgr, "\n".join(sql))
        sql = []
        for p, loaded, cost in lines:
            tid = DEPOT_TANKS[p]
            before = round(self.dphys[p] + rng.gauss(0, 4), 1)
            received = round(loaded * (1 + rng.uniform(-0.0025, 0.0015)), 1)
            self.dphys[p] += received
            after = round(self.dphys[p] + rng.gauss(0, 4), 1)
            for ctx, litres in (("PRE_DELIVERY", before), ("POST_DELIVERY", after)):
                sql.append(f"""
INSERT INTO dip_reading (tenant_id, site_id, tank_id, context, dip_mm, water_dip_mm, gross_litres, water_litres,
                         product_litres, evidence, recorded_by, captured_at)
VALUES ({q(T)}, {q(DEPOT)}, {q(tid)}, {q(ctx)}::dip_context, NULL, 0, {litres}, 0, {litres}, 'PENDING', {q(mgr)}, now());""")
            sql.append(f"""
UPDATE delivery_line SET
  dip_before_id = (SELECT id FROM dip_reading WHERE tank_id = {q(tid)} AND context = 'PRE_DELIVERY' ORDER BY id DESC LIMIT 1),
  dip_after_id  = (SELECT id FROM dip_reading WHERE tank_id = {q(tid)} AND context = 'POST_DELIVERY' ORDER BY id DESC LIMIT 1),
  received_litres = {round(after - before, 1)}, sold_during_decant = 0, rejected_litres = 0, rejection_reason = NULL
 WHERE delivery_id = {q(delivery_id)} AND tank_id = {q(tid)};""")
        sql.append(f"UPDATE delivery SET seals_intact = TRUE, seal_photo_url = NULL, decant_ended_at = now(), status = 'DECANTING' WHERE id = {q(delivery_id)};")
        sql.append(f"SELECT fn_receive_delivery({q(delivery_id)}, {q(shift_id)}, {q(mgr)})::text;")
        db.run(mgr, "\n".join(sql))
        self.stats["depot_deliveries"] += 1
        self.to_invoice.append((delivery_id, supplier, sum(round(loaded * cost, 2) for _, loaded, cost in lines), dn, DEPOT))

    def depot_payments(self, d: dt.date) -> None:
        """Wholesalers settle by EFT on Mondays and Thursdays (CreditService.RecordPaymentAsync)."""
        mgr = DEPOT_MGR
        for c in WHOLESALERS:
            bal = float(self.db.one(mgr, f"SELECT balance FROM fn_customer_headroom({q(c)});"))
            if bal <= 0:
                continue
            amt = round(bal * self.rng.choice([1.0, 0.8, 0.6, 0.5]), -3)
            if amt <= 0:
                continue
            ref = f"EFT {d:%Y%m%d} W{c[-1]}"
            self.db.run(mgr, f"""
INSERT INTO credit_payment (tenant_id, customer_id, amount, method, reference, evidence_url, received_by)
VALUES ({q(T)}, {q(c)}, {amt}, 'BANK', {q(ref)}, NULL, {q(mgr)});""")
            self.bank_lines.append((d, amt, 'INWARD EFT CUSTOMER', ref))
            self.stats["depot_payments"] += 1

    def current_price(self, p: str, shift_id: str) -> float:
        return float(self.db.one(SUP["DAY"], f"SELECT fn_shift_price({q(shift_id)}, {q(PRODUCTS[p])});"))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--days", type=int, default=90)
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--db", default="fcms_sim")
    ap.add_argument("--port", default=os.environ.get("SIM_PORT", "5546"))
    ap.add_argument("--clock", default=os.environ.get("SIMCLOCK_FILE", "/tmp/fcms_simclock.offset"))
    ap.add_argument("--start", help="first day, YYYY-MM-DD (default: --days before yesterday)")
    a = ap.parse_args()
    today = dt.datetime.now(KAMPALA).date()
    start = dt.date.fromisoformat(a.start) if a.start else today - dt.timedelta(days=a.days + 1)
    sim = Sim(Db(a.clock, a.db, a.port), start, a.days, a.seed)
    t0 = time.time()
    sim.run()
    reconcile_money(sim)
    print(f"\nSimulated {a.days} days from {start} in {time.time() - t0:.0f}s: "
          + ", ".join(f"{k.replace('_', ' ')} {v}" for k, v in sim.stats.items()))
    detected(sim)


ACCOUNTANT = "10000000-0000-4000-8000-000000000004"


def reconcile_money(sim: Sim) -> None:
    """The month-end routine: import each statement, match it, post what only
    the bank knew (its fees), and require every account to reconcile to nil
    (MoneyAccountService.ImportStatementAsync / AutoMatchAsync / PostLineAsync)."""
    db = sim.db
    for key, acct in sim.accounts.items():
        if key == "BANK":
            card_lines, planted_card = card_settlements(sim, acct)
            rows = [(d, None, amt, text, ref) for d, amt, text, ref in sim.bank_lines + card_lines]
        else:
            rows = [(at.astimezone(KAMPALA).date(), at, amt, text, ref) for at, amt, text, ref in sim.momo_lines[key]]
        rows.sort(key=lambda r: (r[0], r[1] or dt.datetime.min.replace(tzinfo=KAMPALA)))
        if not rows:
            continue
        stmt = db.one(ACCOUNTANT, f"""
INSERT INTO bank_statement (tenant_id, money_account_id, period_from, period_to, source_name, imported_by)
VALUES ({q(T)}, {q(acct)}, {q(str(rows[0][0]))}, {q(str(rows[-1][0]))}, 'simulated statement', {q(ACCOUNTANT)})
RETURNING id;""")
        for i in range(0, len(rows), 400):
            values = ",\n".join(
                f"({q(T)}, {q(stmt)}, {q(acct)}, {q(str(r[0]))}, {q(r[1].isoformat() if r[1] else None)}, "
                f"{q(r[3])}, {q(r[4])}, {r[2]}, {n})"
                for n, r in enumerate(rows[i:i + 400], i + 1))
            db.run(ACCOUNTANT, f"""
INSERT INTO bank_statement_line (tenant_id, statement_id, money_account_id, txn_date, txn_at, description,
                                 reference, amount, line_no)
VALUES {values}
ON CONFLICT DO NOTHING;""")
        sim.stats["statement_lines"] += len(rows)
        db.run(ACCOUNTANT, f"SELECT fn_bank_auto_match({q(acct)}, {q(ACCOUNTANT)});")
        for (line,) in db.run(ACCOUNTANT, f"""
SELECT sl.id FROM bank_statement_line sl
 WHERE sl.money_account_id = {q(acct)} AND sl.description = 'MONTHLY LEDGER FEE'
   AND sl.id NOT IN (SELECT line_id FROM v_bank_matched_statement);"""):
            db.run(ACCOUNTANT, f"SELECT fn_bank_post_statement_line({q(line)}, '6100', 'Bank ledger fee', {q(ACCOUNTANT)});")
            sim.stats["bank_charges"] += 1
        if key == "BANK" and planted_card:
            receive_card_by_hand(sim, acct, *planted_card)
        r = db.run(ACCOUNTANT, f"""
SELECT statement_balance, in_transit, not_presented, statement_only, book_balance, difference,
       unmatched_book, unmatched_statement, stale_book
  FROM fn_bank_reconciliation({q(acct)}, current_date);""")[0]
        print(f"  {key:9s} statement {float(r[0]):>15,.2f}  in transit {float(r[1]):>13,.2f}  "
              f"not presented {float(r[2]):>12,.2f}  books {float(r[4]):>15,.2f}  difference {float(r[5]):,.2f}  "
              f"(open: {r[6]} book, {r[7]} statement)")
        # The wallets have nothing planted: nothing may be open.
        if key != "BANK" and (int(r[7]) or int(r[8])):
            raise RuntimeError(f"RECONCILIATION FAILED: {key} has {r[7]} statement and {r[8]} stale book items open")
        if key == "BANK":
            # Exactly what was planted, and nothing else: the short-credited
            # deposit (one book item, one statement line) and the standing order.
            planted_statement = 1 + (1 if sim.short_banked else 0)
            planted_book = 1 if sim.short_banked else 0
            if int(r[7]) != planted_statement or int(r[8]) != planted_book:
                raise RuntimeError(f"RECONCILIATION FAILED: bank shows {r[7]} statement and {r[8]} stale book items "
                                   f"open; planted {planted_statement} and {planted_book}")
            print(f"  bank: caught the deposit credited 50,000 short and the unrecorded standing order")


def card_settlements(sim: Sim, acct: str):
    """(1300) The bank pays each day's card takings into the account the next
    day. Once, it takes its charge off first (planted): the automatic match
    must leave that credit, and it is received by hand with the charge."""
    db = sim.db
    today = dt.date.fromisoformat(db.one(ACCOUNTANT, "SELECT current_date;"))
    days = db.run(ACCOUNTANT, f"""SELECT o.on_date, SUM(o.amount) FROM fn_card_takings_open({q(acct)}) o
 GROUP BY o.on_date ORDER BY o.on_date;""")
    lines, planted = [], None
    for d0, amt in days:
        d, gross = dt.date.fromisoformat(d0), float(amt)
        paid = min(d + dt.timedelta(days=1), today)
        if planted is None and gross > 10000:
            fee = round(gross * 0.015)
            planted = (d, gross - fee, fee)
            lines.append((paid, gross - fee, 'POS SETTLEMENT VISA MC LESS MSC', f'PDQ {d:%Y%m%d}'))
        else:
            lines.append((paid, gross, 'POS SETTLEMENT VISA MC', f'PDQ {d:%Y%m%d}'))
        sim.stats["card_days"] += 1
    return lines, planted


def receive_card_by_hand(sim: Sim, acct: str, day: dt.date, net: float, fee: float) -> None:
    """The credit with the bank's charge taken off: the automatic match left
    it; the accountant receives it against that day's takings
    (MoneyAccountService.SettleCardsAsync)."""
    db = sim.db
    line = db.one(ACCOUNTANT, f"""SELECT sl.id FROM bank_statement_line sl
 WHERE sl.money_account_id = {q(acct)} AND sl.description = 'POS SETTLEMENT VISA MC LESS MSC'
   AND sl.id NOT IN (SELECT line_id FROM v_bank_matched_statement);""")
    if not line:
        raise RuntimeError("CARD: the credit less the bank's charge was matched automatically, or is missing")
    sid = db.one(ACCOUNTANT, f"""SELECT fn_card_settle({q(acct)}, ARRAY[{q(line)}]::uuid[],
  (SELECT array_agg(x) FROM fn_card_takings_open({q(acct)}) o CROSS JOIN LATERAL unnest(o.gl_line_ids) x
    WHERE o.on_date = {q(str(day))}), {q(ACCOUNTANT)}, 'Card takings less the bank''s charge');""")
    kept = float(db.one(ACCOUNTANT, f"SELECT fee FROM card_settlement WHERE id = {q(sid)};"))
    if abs(kept - fee) > 0.005:
        raise RuntimeError(f"CARD: the bank kept {fee:,.2f}; the settlement says {kept:,.2f}")
    left = db.one(ACCOUNTANT, f"SELECT count(*) FROM fn_card_takings_open({q(acct)});")
    if int(left) != 0:
        raise RuntimeError(f"CARD: {left} card takings still not received after the statement")
    print(f"  card: every day's takings received from the bank; {fee:,.0f} kept by the bank posted to charges")


def detected(sim: Sim) -> None:
    """Did the system catch what the simulator planted -- and nothing else?"""
    rows = sim.db.run(MGR[0], f"""
SELECT 'losses',    count(*) FROM exception_flag WHERE code = 'STOCK_VARIANCE' AND level = 'CRITICAL' AND shift_id IS NOT NULL
UNION ALL SELECT 'noise', count(*) FROM exception_flag WHERE code = 'STOCK_VARIANCE' AND level = 'WARN'
UNION ALL SELECT 'noise_max', COALESCE(round(max(abs((detail->>'variance_litres')::numeric))), 0)
            FROM exception_flag WHERE code = 'STOCK_VARIANCE' AND level = 'WARN'
UNION ALL SELECT 'shortages', count(*) FROM staff_shortage
UNION ALL SELECT 'over_cap',  count(*) FROM exception_flag WHERE code = 'CASH_HELD_OVER_CAP';""")
    got = {r[0]: int(r[1]) for r in rows}
    problems = []
    if got["losses"] != sim.stats["losses"]:
        problems.append(f"{sim.stats['losses']} fuel losses planted, {got['losses']} CRITICAL variances raised")
        for r in sim.db.run(MGR[0], """SELECT si.code, sh.business_date, sh.label, sh.is_depot_day, t.code,
                                             ef.detail::text
                                        FROM exception_flag ef JOIN shift sh ON sh.id = ef.shift_id
                                        JOIN site si ON si.id = sh.site_id LEFT JOIN tank t ON t.id::text = ef.entity_id
                                       WHERE ef.code = 'STOCK_VARIANCE' AND ef.level = 'CRITICAL' ORDER BY sh.business_date;"""):
            problems.append("  flagged: " + " ".join(r))
    # Dip noise alone (sigma 2.5 L at the open dip, 2.0 L at the close, so about
    # 3.2 L on a shift's variance) crosses the 10 L warning floor at about 3.1
    # sigma: roughly once in a few hundred tank-shifts. A WARN now and then is
    # what a real dipstick gives too. What noise cannot do is make many, or a
    # large one -- that is the book stock being wrong. (Audit Nov 2026: the old
    # "none at all" made the result depend on the seed: 1234 raised one at 10.5 L.)
    noise_allowed = 1 + sim.days // 30
    noise_ceiling = 10 + 4 * 3.2
    if got["noise"] > noise_allowed:
        problems.append(f"{got['noise']} stock warnings on dip noise alone; noise explains at most {noise_allowed}")
    if got["noise_max"] > noise_ceiling:
        problems.append(f"a stock warning of {got['noise_max']} L with no loss planted; "
                        f"dip noise does not reach {noise_ceiling:.0f} L -- the book stock is wrong")
    if got["shortages"] != sim.stats["shortages"]:
        problems.append(f"{sim.stats['shortages']} cash shortages planted, {got['shortages']} raised")
    if got["over_cap"] > sim.stats["over_cap"]:
        problems.append(f"{got['over_cap']} over-cap flags, but only {sim.stats['over_cap']} attendants skipped drops")
    print(f"Detected: {got['losses']} of {sim.stats['losses']} losses, {got['shortages']} of "
          f"{sim.stats['shortages']} shortages, {got['over_cap']} over-cap (at most {sim.stats['over_cap']}), "
          f"{got['noise']} false stock alarms")
    if problems:
        raise RuntimeError("DETECTION FAILED:\n  " + "\n  ".join(problems))


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as e:
        print(str(e), file=sys.stderr)
        sys.exit(1)
