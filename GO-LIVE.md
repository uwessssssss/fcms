# Going live: the first station

FCMS has run 90 simulated days and every test in CI. It has not yet closed a
real shift. This is the procedure for the first station: set it up, run it
**beside** the old records for at least two weeks, compare every day, and
switch only when the sign-off below holds. Do one station first, then the
rest.

A second or later client on the same server starts with ONBOARDING.md.

Who does what:

- **The administrator** (`SYSADMIN`) installs and adds stations.
- **Head office** (`HO01`) sets up everything else and enters the opening balances.
- **The station manager** runs the shifts.
- **The accountant** compares.

---

## 1. The machine

**Where it runs.** There are two sensible choices:

| | A small cloud server | A computer at head office |
|---|---|---|
| Reached from stations | anywhere with mobile data | only if head office has a fixed public address, or through a VPN |
| Power cuts | not your problem | needs a UPS, and the internet line too |
| Cost | about USD 10–25 a month for 2 CPUs, 4 GB | the computer, a UPS, a static IP |
| Backups off the machine | copy to a second provider or to head office | copy to cloud storage or a USB disk taken home |

For several stations, a cloud server is simpler: each station only needs a
phone or tablet with data. Use 2 CPUs, 4 GB RAM and 40 GB disk, with Ubuntu
24.04, at a provider with a data centre in Africa (South Africa) or Europe.
Ask your provider for the region with the shortest delay from your stations.

**Internet at the station.** FCMS is a web page, so a station without data
cannot record a shift. Give each station a router with a SIM from two networks,
or two phones on different networks. FCMS has no offline mode: if the line
is down, keep the paper sheet and enter it when the line is back. Try that
once during the parallel run (section 5), so you know how it looks before
it happens for real.

**Install** as `deploy/README.md` says, with `FCMS_MODE=production`. Check:

```bash
sudo docker compose logs db | grep "production ready"
sudo docker compose logs backup | tail -1          # "backup: ok: ..."
```

**Backups off the machine: do this before any real figure is entered.** A
backup on the same disk is lost with the disk. The simplest copy, every night
after the 02:30 backup, from another computer (head office, or a second
server):

```bash
# on the other computer: crontab -e
15 3 * * *  rsync -a --delete you@fcms-server:/path/to/fcms/deploy/backups/ ~/fcms-backups/
```

Then, once, restore last night's file onto that other computer (`FCMS_MODE=restore`,
`deploy/README.md`) and sign in. A backup that has never been restored is
a hope, not a backup.

## 2. Set up, in this order

Each step needs the one before. The screens refuse what does not fit, and
say why.

| # | What | Where | Who |
|---|---|---|---|
| 1 | The station (and depot), its address, **when its business day starts** | Companies | administrator |
| 2 | Tanks: product, capacity, safe fill | Pump setup | head office |
| 3 | Pumps and nozzles, each nozzle on its tank | Pump setup | head office |
| 4 | Products and **today's pump prices** | Products | head office |
| 5 | Payment channels: each mobile money till, card machine, voucher | Administration | head office |
| 6 | The trading policy: how far a tank may vary, meter divergence, cash rounding | Administration | head office |
| 7 | People: manager, supervisors, accountant (with sign-ins); attendants (no sign-in) | User management, Pump attendants | head office |
| 8 | Credit customers with their limits and terms; suppliers | Credit customers, Suppliers | head office |
| 9 | Shop and lubricant items with selling prices | Other stocks | head office |
| 10 | **Opening balances**, below | Opening balances | head office or accountant |

**The business day** in step 1 decides which date every shift, sale and
payment is filed under. If the night shift runs from 18:00 to 06:00, the day
starts at 06:00. Change it later and every later date moves; get it right
first.

## 3. Opening balances

These are the figures as at the **end of the day before the first shift**,
taken from the old system's closing report. Enter them on **Opening balances**
with that date, before the first shift is opened.

| Tab | Enter | From |
|---|---|---|
| Fuel in tanks | litres by the closing dip, and the cost per litre | the closing dip sheet; the last delivery's cost (or the old system's average) |
| Shop stock | quantity on the shelf and the cost of one | a stock count that evening |
| Customers | what each owes (below zero if they paid ahead) | the debtors list |
| Suppliers | what is owed to each, by station | each supplier's statement, agreed |

The opening goes into the books against owner's equity (3000). A tank or item
that already has movements can't take an opening: correct it with a stock
count. A customer's opening must be dated before their first sale in FCMS.
A wrong customer or supplier figure is voided with a reason and entered
again. It is never edited.

**Not here:** cash in the safe and bank balances. FCMS counts the money taken
from the first shift on; the bank and cash opening stay in your accounting
package.

Check, before the first shift:

- **Books & reconciliations**, as at the opening date: the controls at the top
  say "Every control agrees" (trial balance, receivables, payables).
- Tank inventory shows each tank's opening litres.
- Each customer's statement starts with "brought forward" at the debtors-list
  figure.

## 4. The first shift

Open it with the dips and the meter readings of every nozzle. **The opening
meter readings are the old system's closing readings**: if they differ, find
out why before going on. Run the shift as usual, then close it on the
screens. Shift closure walks through meters, dips, cash from each attendant
and the check, and refuses to close while anything is missing or a shortage is
unexplained.

## 5. Run beside the old records

For **at least 14 days** (and across one month end), keep the old way going
in full and record the same shifts in FCMS. Every morning the accountant
compares yesterday:

| Compare | FCMS | Old records | Must agree |
|---|---|---|---|
| Litres sold per nozzle | Shift reports → meters | meter sheet | to the litre |
| Cash expected and counted per attendant | Shift reports → cash | cash-up sheet | to the shilling |
| Shortages per attendant | Attendant shorts | shortage book | same people, same amounts |
| Dips and tank variance | Shift reports → tanks | dip sheet | to the litre |
| Mobile money and card per channel | Mobile money & visa | provider statements | to the shilling |
| Credit sales per customer | Credit customers → statement | vouchers | every voucher |
| Customer balances | Credit customers | debtors list | to the shilling |
| Supplier balances | Suppliers | supplier statements | to the shilling |

Keep a list of each disagreement: the date, the figure, which side was right,
and why. Most will be typing or old-system errors. **Any disagreement where
FCMS was wrong stops the switch until it is fixed and that day agrees again.**

## 6. Sign-off: switch when all of these hold

- 14 consecutive days, including a month end, with every comparison above
  agreeing, or each difference explained and the old record shown wrong.
- Every shift in those days closed in FCMS by the station's own supervisors,
  without help.
- The month end closed in **Books & reconciliations** with the controls at zero.
- A backup restored onto another machine within the last 7 days.
- The station manager, the accountant and head office each sign the list.

After the switch, keep the old records for the month in case of a question,
then stop.

## What FCMS does not do

Know this before going live:

- **Tax filing.** VAT and excise are not split out. EFRIS invoices and URA returns stay
  in the system you use for them now.
- **Cash and bank openings** stay in the accounting package (section 3).
- **Pump status** needs a forecourt controller. A manual station sees which
  nozzles are rostered, not which are pumping.
- **Offline entry.** A station with no data connection records on paper and
  enters later.
