#!/usr/bin/env python3
"""
Replay a month of Kiboga DEPOT's workbook through FCMS, then reconcile.

    tools/replay/run_depot.sh KIBOGA_NOVEMBER_DEPOT_REPORT.xlsx 2026-11

Each day of the Daily Stock Movement sheet becomes one FCMS depot day, opened
and closed on its dips through fn_open_depot_day / fn_close_depot_day on the
moved clock, as the app role, with the API's own SQL for deliveries (dipped
before and after), loads (bulk_sale, one per line of the dispatch register)
and transfers (fn_transfer_stock). FCMS then computes book stock and each
day's variance by its own rules -- and REFUSES a day whose variance is outside
tolerance with no reason. Every refusal is recorded, then the day is closed
with the reason "the workbook gives none", as a supervisor would have to.

Where the workbook does not say something FCMS needs, the replay makes the
smallest assumption and lists it in the report: nothing is silently made up.

Usage (inside run_depot.sh): replay_depot.py <workbook.xlsx> <month> <out.md>
"""
from __future__ import annotations

import collections
import datetime as dt
import json
import os
import re
import sys

import openpyxl

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "sim"))
import simulate as sim  # noqa: E402

from simulate import Db, q, KAMPALA  # noqa: E402

T = "b0000000-0000-4000-8000-000000000001"
DEPOT = "b1000000-0000-4000-8000-000000000001"
STATION = "b1000000-0000-4000-8000-000000000002"
PROD = {"PMS": "b2000000-0000-4000-8000-000000000001", "AGO": "b2000000-0000-4000-8000-000000000002",
        "BIK": "b2000000-0000-4000-8000-000000000003"}
TANK = {"PMS": "b3000000-0000-4000-8000-000000000001", "AGO": "b3000000-0000-4000-8000-000000000002",
        "BIK": "b3000000-0000-4000-8000-000000000003"}
CODE = {"PMS": "D1-PMS", "AGO": "D2-AGO", "BIK": "D3-BIK"}
STATION_TANK = {"PMS": "b3000000-0000-4000-8000-000000000011", "AGO": "b3000000-0000-4000-8000-000000000012"}
MGR, SUP = "b6000000-0000-4000-8000-000000000001", "b6000000-0000-4000-8000-000000000002"
SUPPLIER = "b7000000-0000-4000-8000-000000000001"
# PLACEHOLDER costs: the workbook carries none. Litres and invoice values
# reconcile; margins are not reported.
COST = {"PMS": 6000.0, "AGO": 6500.0, "BIK": 5500.0}
sim.T = T


def num(v) -> float:
    return float(v) if isinstance(v, (int, float)) else 0.0


# ---- the workbook ---------------------------------------------------------------
def read(path: str, month: str) -> dict:
    wb = openpyxl.load_workbook(path, data_only=True)
    days: dict[str, dict] = {}
    # Daily Stock Movement: per product, opening, receipts, dispatches, book, physical, variance.
    base = {"PMS": 1, "AGO": 10, "BIK": 19}
    for row in wb["Daily Stock Movement"].iter_rows(min_row=4, values_only=True):
        if not isinstance(row[0], dt.datetime) or row[0].strftime("%Y-%m") != month:
            continue
        d = row[0].date().isoformat()
        days[d] = {p: {"open": num(row[b]), "receipts": num(row[b + 1]), "dispatch": num(row[b + 2]),
                       "book": num(row[b + 3]), "physical": num(row[b + 4]), "variance": num(row[b + 5])}
                   for p, b in base.items()}
    meters = {}
    for row in wb["Meter Reading"].iter_rows(min_row=4, values_only=True):
        if isinstance(row[0], dt.datetime) and row[0].strftime("%Y-%m") == month:
            meters[row[0].date().isoformat()] = {"PMS": num(row[4]), "AGO": num(row[8]), "BIK": num(row[12])}
    deliveries = []
    for row in wb["Deliveries"].iter_rows(min_row=3, values_only=True):
        if isinstance(row[0], dt.datetime) and row[0].strftime("%Y-%m") == month:
            deliveries.append({"date": row[0].date().isoformat(), "product": str(row[1]).strip(), "truck": row[3],
                               "note": num(row[4]), "actual": num(row[5])})
    invoices = []
    for row in wb["INVOICES"].iter_rows(min_row=3, values_only=True):
        if isinstance(row[0], dt.datetime) and row[0].strftime("%Y-%m") == month:
            invoices.append({"date": row[0].date().isoformat(), "product": str(row[1]).strip(),
                             "customer": str(row[2]).strip(), "truck": str(row[3] or "").strip() or "UNKNOWN",
                             "litres": num(row[5]), "price": num(row[10]), "value": num(row[11])})
    return {"days": days, "meters": meters, "deliveries": deliveries, "invoices": invoices}


class Replay:
    def __init__(self, db: Db, book: dict):
        self.db, self.book = db, book
        self.assumptions: list[str] = []
        self.findings: list[str] = []
        self.rows: list[dict] = []
        self.refused: list[tuple[str, str, float]] = []
        self.customers: dict[str, str] = {}
        self.transfers = collections.Counter()
        self.n = 0

    def note(self, s: str) -> None:
        if s not in self.assumptions:
            self.assumptions.append(s)

    def at(self, d: str, hour: float) -> dt.datetime:
        x = dt.date.fromisoformat(d)
        return dt.datetime(x.year, x.month, x.day, tzinfo=KAMPALA) + dt.timedelta(hours=hour)

    def dips(self, litres: dict, reasons: dict | None = None) -> str:
        rows = []
        for p, v in litres.items():
            item = {"tank_id": TANK[p], "product_litres": round(v, 2), "water_litres": 0, "dip_mm": None, "water_dip_mm": None}
            if reasons and p in reasons:
                item["variance_reason"] = reasons[p]
            rows.append(item)
        return q(json.dumps(rows)) + "::jsonb"

    # ---- the opening position --------------------------------------------
    def start(self) -> None:
        first = min(self.book["days"])
        self.db.at(self.at(first, 5))
        opening = {p: self.book["days"][first][p]["open"] for p in PROD}
        self.note("Tank sizes are not in the workbook: D1-PMS 70,000 L, D2-AGO 50,000 L, D3-BIK 35,000 L, dead stock 0 -- "
                  "above the highest stock the month reached, so size is never why a day fails.")
        self.note("Costs are placeholders (none in the workbook): PMS 6,000, AGO 6,500, BIK 5,500. "
                  "Litres and invoice values reconcile; margins are not reported.")
        self.note("Customers' credit limits are set high: the workbook records no payments, so every invoice stays owed.")
        self.note("The depot is held to FCMS's limits as shipped: a day's variance within 50 L AND 0.5% of what it loaded "
                  "out (no separate depot limits set). Head office can set wider depot limits on Administration.")
        self.note("The workbook gives no times: the depot opens at 07:00 on the previous evening's dip, a delivery is "
                  "decanted at 07:30, loads run from 09:00, and the day closes at 18:00 on that day's dip.")
        self.db.run(MGR, "RESET ROLE;\n" + "\n".join(f"""
INSERT INTO fuel_movement (tenant_id, site_id, tank_id, product_id, kind, litres, signed_litres, unit_cost, occurred_at, recorded_by)
VALUES ({q(T)}, {q(DEPOT)}, {q(TANK[p])}, {q(PROD[p])}, 'OPENING_BALANCE', {opening[p]}, {opening[p]}, {COST[p]}, now(), {q(MGR)});"""
                                                     for p in PROD))

    def customer(self, name: str) -> str:
        key = name.strip().lower().replace(" oil", "")
        if key not in self.customers:
            code = f"C{len(self.customers) + 1:02d}"
            self.customers[key] = self.db.one(MGR, f"""
INSERT INTO credit_customer (tenant_id, site_id, code, name, credit_limit, payment_terms_days)
VALUES ({q(T)}, {q(DEPOT)}, {q(code)}, {q(name.strip())}, 100000000000, 30) RETURNING id;""")
        return self.customers[key]

    # ---- one day ---------------------------------------------------------------
    def day(self, d: str) -> None:
        db, sheet = self.db, self.book["days"][d]
        db.at(self.at(d, 7))
        shift = db.one(SUP, f"SELECT fn_open_depot_day({q(DEPOT)}, {q(SUP)}, "
                            f"{self.dips({p: sheet[p]['open'] for p in PROD})}, NULL, 'DAY');")

        # Deliveries: loaded = the note, received = the dip after less the dip before.
        received = collections.Counter()
        for k, dl in enumerate(x for x in self.book["deliveries"] if x["date"] == d):
            p = dl["product"]
            db.at(self.at(d, 7.5) + dt.timedelta(minutes=k))
            self.n += 1
            did = db.one(SUP, f"""
INSERT INTO delivery (tenant_id, site_id, supplier_id, delivery_note_no, depot, truck_reg, status, arrived_at)
VALUES ({q(T)}, {q(DEPOT)}, {q(SUPPLIER)}, {q(f'NOV-{self.n:03d}')}, 'Supplier', {q(dl['truck'])}, 'ARRIVED', now()) RETURNING id;""")
            before = sheet[p]["open"]
            after = before + dl["actual"]
            db.run(SUP, f"""
INSERT INTO delivery_line (tenant_id, delivery_id, tank_id, product_id, loaded_litres, unit_cost)
VALUES ({q(T)}, {q(did)}, {q(TANK[p])}, {q(PROD[p])}, {dl['note']}, {COST[p]});
INSERT INTO dip_reading (tenant_id, site_id, tank_id, context, gross_litres, water_litres, product_litres, evidence, recorded_by, captured_at)
VALUES ({q(T)}, {q(DEPOT)}, {q(TANK[p])}, 'PRE_DELIVERY', {before}, 0, {before}, 'PENDING', {q(SUP)}, now()),
       ({q(T)}, {q(DEPOT)}, {q(TANK[p])}, 'POST_DELIVERY', {after}, 0, {after}, 'PENDING', {q(SUP)}, now());
UPDATE delivery_line SET
  dip_before_id = (SELECT id FROM dip_reading WHERE tank_id = {q(TANK[p])} AND context = 'PRE_DELIVERY' ORDER BY id DESC LIMIT 1),
  dip_after_id  = (SELECT id FROM dip_reading WHERE tank_id = {q(TANK[p])} AND context = 'POST_DELIVERY' ORDER BY id DESC LIMIT 1),
  received_litres = {round(after - before, 2)}, sold_during_decant = 0, rejected_litres = 0
 WHERE delivery_id = {q(did)};
UPDATE delivery SET seals_intact = TRUE, decant_ended_at = now(), status = 'DECANTING' WHERE id = {q(did)};
SELECT fn_receive_delivery({q(did)}, {q(shift)}, {q(SUP)})::text;""")
            received[p] += dl["actual"]
            if abs(dl["actual"] - sheet[p]["receipts"]) > 0.01:
                booked = "the note" if abs(sheet[p]["receipts"] - dl["note"]) < 0.01 else "neither"
                self.findings.append(
                    f"{d} {p}: the sheet books the receipt at {sheet[p]['receipts']:,.2f} L ({booked}); the dips "
                    f"say {dl['actual']:,.2f} L went in (note {dl['note']:,.2f}). FCMS books what the dips say, "
                    f"so {dl['actual'] - sheet[p]['receipts']:+,.2f} L that the sheet shows as a stock gain is the delivery's.")

        # Loads: one bulk sale per line of the dispatch register, metered.
        invoiced = collections.Counter()
        for k, inv in enumerate(x for x in self.book["invoices"] if x["date"] == d):
            p = inv["product"]
            db.at(self.at(d, 9) + dt.timedelta(minutes=10 * k))
            cust = self.customer(inv["customer"])
            self.n += 1
            sale = db.one(SUP, f"""
INSERT INTO bulk_sale (tenant_id, site_id, tank_id, product_id, customer_id, invoice_no, truck_reg, destination,
                       metered_litres, litres, basis, unit_price, amount, unit_cost, payment_terms, recorded_by)
VALUES ({q(T)}, {q(DEPOT)}, {q(TANK[p])}, {q(PROD[p])}, {q(cust)}, {q(f'REG-{self.n:03d}')}, {q(inv['truck'])}, NULL,
        {inv['litres']}, {inv['litres']}, 'METER', {inv['price']}, {round(inv['litres'] * inv['price'], 2)},
        round(COALESCE(fn_weighted_avg_cost({q(TANK[p])}), {COST[p]}), 2), 'CREDIT', {q(SUP)}) RETURNING id;""")
            db.run(SUP, f"""
INSERT INTO fuel_movement (tenant_id, site_id, tank_id, product_id, kind, litres, signed_litres, unit_cost, unit_price,
                           bulk_sale_id, occurred_at, recorded_by)
SELECT {q(T)}, {q(DEPOT)}, {q(TANK[p])}, {q(PROD[p])}, 'BULK_OUT', {inv['litres']}, -{inv['litres']}, bs.unit_cost,
       {inv['price']}, {q(sale)}, now(), {q(SUP)} FROM bulk_sale bs WHERE bs.id = {q(sale)};
SELECT fn_record_bulk_credit({q(sale)});""")
            invoiced[p] += inv["litres"]

        # What the meters show left with no invoice. Moved to the station, as
        # the only record FCMS has for metered fuel that is not a sale.
        meter = self.book["meters"].get(d, {})
        for p in ("PMS", "AGO"):
            gap = round(meter.get(p, 0) - invoiced[p], 2)
            if abs(meter.get(p, 0) - sheet[p]["dispatch"]) > 0.01:
                self.findings.append(f"{d} {p}: meters show {meter.get(p, 0):,.2f} L, the sheet's dispatches {sheet[p]['dispatch']:,.2f} L.")
            if gap < 0:
                self.findings.append(f"{d} {p}: the register invoices {invoiced[p]:,.0f} L but the meters show {meter.get(p, 0):,.0f} L "
                                     f"-- {-gap:,.0f} L invoiced that the meter never passed.")
            elif gap > 0:
                db.at(self.at(d, 17))
                self.n += 1
                db.run(SUP, f"SELECT fn_transfer_stock({q(f'GAP-{self.n:03d}')}, {q(TANK[p])}, {q(STATION_TANK[p])}, "
                            f"{gap}, {q(SUP)}, 'UNKNOWN', now());")
                self.transfers[p] += gap
        if self.transfers:
            self.note("Metered litres with no line in the dispatch register are recorded as transfers to Kiboga Station "
                      "(at cost). The workbook does not say what they were; FCMS has to be told something, and a "
                      "transfer is the only record for metered fuel that is not a sale.")
        if sheet["BIK"]["dispatch"] and not meter.get("BIK"):
            self.note("BIK leaves the tank every day with no meter movement and no invoice. Nothing is recorded for it: "
                      "FCMS sees it as what it is, stock that went with no record.")

        # Close on the evening's dip. A refusal is recorded, then the day is
        # closed with the reason a supervisor would have to write.
        db.at(self.at(d, 18))
        closing = {p: sheet[p]["physical"] for p in PROD}
        try:
            res = db.one(SUP, f"SELECT fn_close_depot_day({q(shift)}, {q(SUP)}, {self.dips(closing)}, 'SCHEDULED', NULL)::text;")
            refused = []
        except RuntimeError as e:
            m = re.search(r"UNEXPLAINED_VARIANCE: ([A-Z0-9, -]+?) is outside", str(e))
            if not m:
                raise
            refused = [c.strip() for c in m.group(1).split(",")]
            reasons = {p: "The workbook gives no reason" for p in PROD if CODE[p] in refused}
            res = db.one(SUP, f"SELECT fn_close_depot_day({q(shift)}, {q(SUP)}, {self.dips(closing, reasons)}, 'SCHEDULED', NULL)::text;")
        db.at(self.at(d, 18) + dt.timedelta(minutes=5))
        db.run(MGR, f"UPDATE shift SET state = 'APPROVED', approved_by = {q(MGR)}, approved_at = now() "
                    f"WHERE id = {q(shift)} AND state = 'DECLARED';")
        by_code = {r["tank"]: r for r in json.loads(res)["tanks"]}
        for p in PROD:
            r = by_code[CODE[p]]
            if CODE[p] in refused:
                self.refused.append((d, p, float(r["variance"])))
            self.rows.append({"date": d, "product": p, "sheet_variance": sheet[p]["variance"],
                              "fcms_variance": float(r["variance"]), "fcms_book": float(r["book"]),
                              "dipped": float(r["dipped"]), "loaded_out": float(r["loaded_out"]),
                              "within": bool(r["within_tolerance"]), "refused": CODE[p] in refused})

    def run(self) -> None:
        self.start()
        for d in sorted(self.book["days"]):
            self.day(d)
            print(f"  {d} closed", file=sys.stderr)


# ---- the reconciliation ------------------------------------------------------------
def report(r: Replay, month: str) -> str:
    b, db = r.book, r.db
    days = sorted(b["days"])
    last = days[-1]
    out = [f"# Kiboga depot, {month}: the workbook replayed through FCMS", ""]
    out.append(f"{len(days)} depot days opened and closed through FCMS's own functions; "
               f"{len(b['deliveries'])} deliveries; {len(b['invoices'])} loads from the dispatch register.")
    out.append("")
    out.append("## Month, by product")
    out.append("")
    out.append("| Product | Opening | In (dips) | Loaded, invoiced | Moved, no invoice | Closing dip | FCMS book | FCMS variance | Sheet variance |")
    out.append("|---|---:|---:|---:|---:|---:|---:|---:|---:|")
    for p in PROD:
        rows = [x for x in r.rows if x["product"] == p]
        received = sum(x["actual"] for x in b["deliveries"] if x["product"] == p)
        inv = sum(x["litres"] for x in b["invoices"] if x["product"] == p)
        fv = sum(x["fcms_variance"] for x in rows)
        sv = sum(x["sheet_variance"] for x in rows)
        book = float(db.one(MGR, f"SELECT round(fn_book_stock({q(TANK[p])}), 2);"))
        out.append(f"| {p} | {b['days'][days[0]][p]['open']:,.2f} | {received:,.2f} | {inv:,.2f} | {r.transfers[p]:,.2f} | "
                   f"{b['days'][last][p]['physical']:,.2f} | {book:,.2f} | {fv:+,.2f} | {sv:+,.2f} |")
    out.append("")
    out.append("FCMS variance is each day's dip against FCMS's own book, summed. The sheet's is its own column, summed.")
    out.append("")
    out.append("## Days FCMS would not close without a reason")
    out.append("")
    if not r.refused:
        out.append("None.")
    else:
        by = collections.defaultdict(list)
        for d, p, v in r.refused:
            by[p].append(f"{d[8:]} ({v:+,.2f} L)")
        for p in PROD:
            if by[p]:
                out.append(f"- **{p}**, {len(by[p])} of {len(days)} days: " + ", ".join(by[p]))
    out.append("")
    out.append("## Money")
    out.append("")
    inv_val = sum(x["value"] for x in b["invoices"])
    fcms_val = float(db.one(MGR, "SELECT COALESCE(sum(amount), 0) FROM bulk_sale;"))
    owed = float(db.one(MGR, f"SELECT COALESCE(sum(balance), 0) FROM credit_customer c, fn_customer_headroom(c.id);"))
    out.append(f"- Dispatch register value: {inv_val:,.2f}. FCMS's loads: {fcms_val:,.2f}. Difference {fcms_val - inv_val:+,.2f}.")
    out.append(f"- Owed by customers in FCMS at month end: {owed:,.2f} (the workbook records no payments).")
    flags = db.run(MGR, "SELECT code, count(*) FROM exception_flag GROUP BY 1 ORDER BY 2 DESC;")
    out.append("- Exceptions FCMS raised: " + (", ".join(f"{c} {n}" for c, n in flags) or "none") + ".")
    out.append("")
    out.append("## Findings")
    out.append("")
    out += [f"- {f}" for f in r.findings] or ["None."]
    out.append("")
    out.append("## Assumptions the replay had to make")
    out.append("")
    out += [f"- {a}" for a in r.assumptions]
    out.append("")
    out.append("## Day by day")
    out.append("")
    out.append("| Date | Product | Loaded out | FCMS book | Dip | FCMS variance | Sheet variance | Within | Refused |")
    out.append("|---|---|---:|---:|---:|---:|---:|---|---|")
    for x in r.rows:
        out.append(f"| {x['date']} | {x['product']} | {x['loaded_out']:,.0f} | {x['fcms_book']:,.2f} | {x['dipped']:,.2f} | "
                   f"{x['fcms_variance']:+,.2f} | {x['sheet_variance']:+,.2f} | {'yes' if x['within'] else 'no'} | "
                   f"{'yes' if x['refused'] else ''} |")
    return "\n".join(out) + "\n"


def main() -> None:
    path, month, out = sys.argv[1], sys.argv[2], sys.argv[3]
    db = Db(os.environ["SIMCLOCK_FILE"], os.environ.get("REPLAY_DB", "fcms_replay_depot"), os.environ.get("SIM_PORT", "5548"))
    r = Replay(db, read(path, month))
    r.run()
    open(out, "w").write(report(r, month))


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as e:
        print(str(e), file=sys.stderr)
        sys.exit(1)
