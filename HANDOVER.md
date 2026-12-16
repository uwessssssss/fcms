# FCMS v2 — where this stands

Written to be read by whoever picks this up next, including you in three
months. It says what is finished, what is half-finished, and which parts to
distrust. The last of those is the most useful section.

---

## The shape of it

| | |
|---|---|
| Database | PostgreSQL 16, **107 migrations**, **101 integrity tests** plus 18 more test files in `db/test` (security: attacks that must fail; concurrency; rounding; dates; the books), **every closed shift recomputed from its readings** (`tools/audit/shift_math.sql`) |
| API | .NET 8 + Dapper, **173 endpoints**, a statements engine |
| Web | Next.js 15, **32 pages**, light by default with a dark mode, every screen on the real API |
| Checks | `verify.sh` (static), `tools/runtime` (client logic), the database tests, and CI's browser run: **343 checks**, every screen for every role at desktop and phone width, values against the database, a whole shift closed through the screens |

CI (`.github/workflows/ci.yml`) runs all of it on every push, including
`dotnet build`, `npx tsc --noEmit` and a 90-day simulated trading history. **A
change is finished when CI is green.** How to run it on a machine is in
`START-HERE.md`; how to go live is in `GO-LIVE.md`.

---

## What is solid

**The database.** This is the part to trust. Every rule that matters is a
constraint, a trigger or a policy rather than application code, so it holds
regardless of which client writes:

- Fuel cannot go unaccounted: a meter event that does not classify every litre
  will not commit.
- A cash-up that does not balance cannot close a shift. The gap becomes a named
  receivable against a named person, or it does not close at all.
- Attendants are **subjects, not authors** — a composite foreign key makes it
  structurally impossible for one to author a reading.
- The person who closes a shift cannot approve it.
- Ledgers are append-only, including for the unrestricted role.
- Two simultaneous credit sales cannot both pass the limit — the headroom read
  takes a row lock.
- Tenant isolation is row-level security, verified as `fcms_app` rather than as
  a superuser, which is the mistake that made an earlier version of those tests
  meaningless.

The integrity tests assert these, and CI runs them against a fresh database on
every push.

**The controls hold as at every day, not only today** (1030). Replaying
Kiboga station's real October workbook showed the controls cut a day at
Kampala midnight while the books file a shift under its business day: the
night shift for the 31st closes at 06:00 on the 1st, so as at the 31st fuel
stock and shortages showed false differences. The 90-day demo had them on
all 89 days. A bank or wallet match also counted before both its sides were
dated. Both now date everything as the ledger does; the simulator's hard
checks require every control to agree as at every closed day, and fail on
592 lines without the fix.

**Onboarding a client company** (ONBOARDING.md): the administrator creates
it and gives its head office a first password from the Companies screen;
that person signs in with the company's code and gives each of their people a
temporary password from Users. Nothing sends email: the Users screen used to
promise an emailed password that never came. Proved end to end in CI with two
companies that both have an `HO01`.

**Installing, backing up, restoring, starting.** `deploy/` installs an empty
company (`FCMS_MODE=production`), backs up every night and restores onto the
same or a new machine; CI's `deploy` job does all three on every push. A
company's starting position (fuel, shop stock, customers, suppliers) is
entered on **Opening balances** (1010) and posts against equity; cash and bank
openings stay in the accounting package. The order of setting up a company
and the parallel run are in `GO-LIVE.md`.

**The group view (1090).** One company per country, each in its own currency
for its own tax authority, read together: `/group`, for head office and
auditors of a company the platform administrator has put in a group (Companies,
"Put in a group"). Every figure is its company's ledger, converted into the
group's reporting currency at rates head office enters each month: the average
rate for sales, margin and the month's result, the closing rate for cash,
debtors, stock and payables (IAS 21). A currency with no rate for the month is
shown unconverted, marked, and left out of the group total, which says so.
Isolation holds: `fn_group_report` runs as `fcms_group`, a role that can only
read the ledger and sales tables, and returns totals per company of the
caller's own group, never a row; the app cannot read the group tables at all
(`db/test/group_view.sql`). There is no Director user (690): directors read it
through head-office accounts.

**The business day is the site's clock, not the device's.** `businessToday()`
took the browser's clock and 06:00; a device on another timezone named the
wrong business day for hours a day, and with stations in Juba (UTC+2) and
Kinshasa (UTC+1) head office in Kampala would have, every day. `/api/auth/me`
now returns the working site's `siteTimezone` and `dayStartsAt`; lib/dates
keeps them per tab, like the currency, and every screen's business day and the
top bar's clock use them. CI's browser runs on UTC, so values.mjs holds the top
bar's business day to `fn_business_date` for the site.

**The testing audit of 15 Dec 2026** found a price change during an open
shift could never complete: the change was marked executed with only one of
its two shifts named, which the schema refuses, and the reopen read dips in
millimetres while the screen sends litres. 1060 fixes both; the API returns
`closedShiftId` and `nextShiftId`, which the screen reads
(`db/test/price_break_live.sql`, and the flow suite through the HTTP API).
1070 refuses an opening meter reading that is not where the nozzle last
closed, unless a reason is given (a meter replaced); with one, a CRITICAL flag
goes to the manager, and the shift-math audit's M4 accepts it only so
(`db/test/opening_continuity.sql`). 1080 names nozzles by code in meter
errors. Attendant shorts, Deliveries and Payments now say when their data
failed to load, instead of "none". A pump with other than 1, 2 or 4 nozzles is asked about,
not forbidden (a 4-nozzle pump has 3 while it is set up): the server refuses
with NOZZLE_COUNT_UNUSUAL until the request confirms, and Pump setup asks "Are
you sure?" in the nozzle form. Open from the audit: lint is not in CI (6,322
errors, nearly all formatting).

**Each tank has its own reorder level** (1050), set by head office on the
tank form (Pump setup, or Administration for a depot), 3,000 L until set. At or
below it the tank is critical: red on Tank inventory, counted in the
dashboard's Tanks to order, and listed live in its alerts until the tank is
filled. The tank screen, the dashboard and the alerts read one definition
(`fn_tank_status`); the old fixed 15% is gone. How long stock lasts now counts
truck loads and transfers out as well as nozzle sales (`fn_tank_draw_per_day`),
so a depot tank has a draw rate at last.

**The statements engine.** 22 statements — mobile money by till, shortages and
recoveries, dip register, daily loss and gain, stock adjustments, meter drift,
discounts, debtor ageing and the rest. Each is a registry entry of SQL; the
paging, dates, totals, CSV and printing are shared. **A 22nd statement is a
query, not a screen.**

**The margin arithmetic.** One place computes a bottom line. Discounts, own-use
fuel and stock loss are all subtracted, and `check_arithmetic.py` fails the
build if any screen's net figure stops agreeing with the others. Two real errors
lived here and both flattered the numbers — see `docs/MARGIN.md`.

---

## What is not there yet

**Real use.** Every figure so far is simulated. No real shift has been closed
on FCMS. `GO-LIVE.md` is the procedure for the first station: run it alongside
the old records and compare daily before trusting it.

**Tax.** VAT and excise are not split out; EFRIS and URA filing stay outside
FCMS (docs/BOOKS.md).

**Every endpoint has a screen calling it** (`check_contract.py` lists any
that does not). The last, `GET /api/v1/settings`, is now Rules in force on
Management reports: the trading policy, read-only, for anyone who reads
reports, and each alert a rule raised links to its rule. It lists only what
something enforces. Until December this said 65: the checker ignored any call
with a variable in its path.

**Two things the design assumes that a manual station cannot produce**, and
they return honest nulls rather than plausible numbers:

- **Pump status.** Active/idle/fault/offline needs a forecourt controller. Here
  a nozzle is *active* when rostered on an open shift, *idle* otherwise.
- **Average transaction.** Needs a till roll. A manual station has a shift
  total, so this is null and the card shows a dash.

---

## What to distrust

**The static checkers are not a compiler.** They are regexes with blind spots;
several produced false positives before they produced findings. The compilers
are in CI: `dotnet build` and `npx tsc --noEmit`, both gates.

**A green run proves what the tests look at.** Exports are built in the browser.
CI downloads all six (overview, site operations, reports, full reports, shift
reports, expenses) and checks each has rows, a steady column count and no
broken cells; the expenses file, for a period chosen on the screen, must
total the database. The other five are not compared figure by figure, and no
one has opened an export in the accounting package yet. (Until December this
paragraph claimed CI checked exports; no test did.)

**The opening-balance rules live where the screens call** (`fn_record_opening_*`,
1010): a cost above zero, a tank or item with no history, one opening per
account dated before its first entry. The seeds and tests insert opening
movements directly and are not held to them; nor is anyone writing SQL by hand.

**Switching a company off, and one company's records** (1040). The
administrator switches a company off from its card, with a reason: its
sessions end, nobody signs in, its records stay. `deploy/export-company.sh`
writes one company's records and no one else's. CI runs it through the real
container, and it was proved complete (every row of the company, no row of
another) against a second company here.

**Several companies on one server** (1020). Each company has a sign-in
code, and the sign-in screen asks for it only while the server holds more
than one active company. Before this, a second company's `HO01` made sign-in
return two people and throw, so neither company could sign in. The command
line's `--set-password` takes the company code, and its `ALL` stays inside
one company. All companies share one database, so a restore rolls back every
client; ONBOARDING.md says what that means.

**The calibration charts in the seed are straight lines.** Dips are entered in
**litres**, so nothing converts through a chart; real charts matter only for a
station that records stick readings.

---

## Things that were wrong and are worth not re-introducing

**A screen showed what the server did not scope.** The dashboard queried every
site for every role; the menu hid it from nobody. A role-scoped figure needs the
filter in the SQL (`ScopeSite`), not in the screen.

**Fixed text that looks like data.** A hard-coded supplier list and an
"Updated 16:57" stamp both read as live. If a screen states a fact, it comes
from the server.

Each of these shipped, reached a real screen, and was fixed. They are recorded
because the shape recurs.

**Discounts were never subtracted.** Revenue is litres times the shift price,
gross of any discount — and nothing took it off. Margin was overstated by every
shilling given away, while the statement said in words that it was already
accounted for.

**Own-use fuel was charged nowhere.** A generator burning diesel through a power
cut cost the station nothing on any screen.

**The idempotency record was written after the transaction committed**, so
`app.tenant_id` was already gone and row-level security refused it. The close
failed with a message about a policy violation on a table nobody had heard of.

**Eight writes used a fresh random uuid as their idempotency key**, which
changes on every retry. The header was present and prevented nothing.

**Every modal in the adopted frontend was permanently closed** — nine callers
pass `isOpen`, the component read `open`, and undefined is falsy. Nothing
errored; the buttons simply did nothing.

**A tank fill bar was called two different ways**, so one of them always drew at
NaN% — which renders as empty, making a full tank look like an empty one.

The pattern in most of these: **the failure was silent and the output looked
reasonable.** That is the class worth the most suspicion.

---

## Policy settings stored but not enforced (decisions needed)

Found by checking every setting against the code that should read it. These
exist in `tenant_policy` but nothing enforces them, so the Administration
screen no longer offers them as controls. Each needs a decision about what it
should DO before it is wired:

| Setting | Default | The decision |
|---|---|---|
| dip_agreement_mm | 5 mm | Require a second dip at close, and refuse if they differ by more? |
| require_second_approver_above | 500,000 | Which approvals - expenses, write-offs, recoveries? |
| evidence_grace_hours | 24 | Flag readings whose photo has not arrived by then? |
| allow_dip_above_chart | off | A dip above the chart is ALWAYS refused. Allowing it means extrapolating the chart - which v1 did badly. |
| break_shift_on_price_change | on | The price break always cuts the shift. Turning it off would value litres at the wrong price. |

`allow_credit_sales` was in this list and is now enforced (migration 370).

`monthly_variance_pct` now marks a grade's loss in red on Management Reports, and
`max_shortage_carry` now WARNS when an attendant owing more is put on a nozzle
(migration 460). Neither blocks anything. Making the shortage limit a hard stop
is a one-line change in 460 - the decision is yours.

## Decisions taken in the November audit — yours to change

| decision | where | to change it |
|---|---|---|
| Station staff may write and read only their own station's records; head office, directors, auditors and anyone based at head office see all | 530, `Common/StationScope.cs` | — |
| A station's managers and supervisors may also work a **depot** of the same company (the depot runs on shift permissions today) | 530 `fn_station_scope_ok` | drop the depot line once the depot has its own staff |
| A **relief supervisor** who covers several stations is refused at the second one | 530 | base them at head office, or add a list of extra stations |
| A stock variance over the litres cap is CRITICAL; inside the cap but over the percentage is a WARNING | 550 | both tolerances are in Administration → Trading policy |
| A price change already due when a shift opens takes effect at that opening | 560 | — |
| A transfer from a tank with no recorded cost is refused rather than priced at 0 | 540 | record opening balances with a cost |
| Shifts are named **DAY, MID or NIGHT** — Kiboga's three. Morning/Afternoon were mock names and are gone; an expense carries no shift (the table has none), so the expenses screen no longer shows one | 570 | widen the check in a new migration |
| **Cash drops** (Kenserve's Cash Drop Book): an attendant drops cash in the safe during the shift, witnessed by a supervisor or manager of that station; a drop is never edited, only voided with a reason; none after the shift starts counting. At close, "cash" means what the attendant **still holds** — every drop is already counted | 580, `CashDropService.cs`, `CashDropsPanel.tsx` | — |
| The **cap** (default UGX 500,000, Administration → policy) is on the most cash an attendant **carried**: their largest drop (what they walked to the safe with) or the cash at close (carried since the last drop). Over it raises a WARN, CASH_HELD_OVER_CAP. Read from the record, not estimated | 580, 590 | set the cap, or 0 to turn it off |
| A stock variance within **dipstick noise** (default 10 L) is not raised, whatever its percentage — 0.5% of a quiet 400 L night is 2 L, finer than a stick reads | 590 | Administration → policy |
| **Agreed customer prices**: a credit customer may be billed a fixed price or the pump price ± a margin, set by a manager or head office, never edited or backdated. The attendant still answers for the pump value; the close settles the difference as a PRICE_AGREEMENT line. Below the pump it counts with discounts on the profit statement; a premium above it reduces them | 600, `CustomerPriceService.cs`, `CustomerPricesModal.tsx` | — |
| `deploy/` runs either the **demo** (simulated data, one shared password, no forced change) or **production** (an empty company, real passwords, nightly backups): `deploy/README.md` | `deploy/` | never put real data in the demo |
| **The books**: a double-entry ledger posted by the operations themselves, in the same transaction; balanced, never edited (reversed instead), written only by its own functions. A shift posts when declared. Stock at moving average from the ledger, brought to the dip at every close. Every rule is in `docs/BOOKS.md` | 610, 620, `BooksService.cs`, `/books` | — |
| **Bank and mobile money against their statements**: CSV import (deduplicated), automatic matching (bank 1:1 within 5 days; MoMo by shift window, then by day), manual match only when both sides sum equal, charges posted from the statement line. Reconciled = nothing unmatched on the statement and no book item older than 5 days. MoMo withdrawals recorded as transfers, fee to 6100 | 630, `MoneyAccountService.cs`, Books → Bank & mobile money | — |
| **Year end**: refused until the year's months are closed; one 31 December journal empties income and expense into 3100 per site; closes once. The P&L reads trading entries only so a closed year still shows its profit | 640, `BooksService.cs` | — |
| **Security audit, Nov 2026** (docs/AUDIT-2026-11.md): the ledger's definer functions check company and role themselves; the actor is always the signed-in user; journals cannot name another company's records; the app cannot call the posting machinery; statements and transfers are append-only; company bank accounts belong to head office, station accounts to their station; wallets reconcile by shift window before amount | 650, 660, 670, `db/test/security.sql` | — |
| Type errors stop the production build of the web app, as `npx tsc --noEmit` does in CI | `web/next.config.mjs` | — |
