# FCMS -- are the numbers right?

128 of 128 checks pass.

| | Kind | Screen | Check | Detail |
|---|---|---|---|---|
| PASS | logic | Dashboard | total revenue = sum of the sites | 0 vs 0 |
| PASS | logic | Dashboard | total litres = sum of the sites | 0 vs 0 |
| PASS | logic | Dashboard | pumps active <= pumps | 0 of 3 |
| PASS | display | Dashboard | shows the total revenue | UGX 0 |
| PASS | logic | Tanks | tanks received | 4 |
| PASS | truth | Tanks | D1-PMS: litres are the database's (last dip, else book) | 59180.7 vs 59180.7 |
| PASS | logic | Tanks | D1-PMS: fill % = litres / capacity | 49.3% |
| PASS | display | Tanks | D1-PMS shows its litres | 59,181 L of 120,000 L |
| PASS | truth | Tanks | D1-PMS: status is the database's (normal) | normal vs normal |
| PASS | truth | Tanks | D1-PMS: reorder level is the database's | 3000 vs 3000.00 |
| PASS | logic | Tanks | D1-PMS: critical exactly when at or below its reorder level | 59180.7 L, level 3000, normal |
| PASS | display | Tanks | D1-PMS shows its reorder level |  |
| PASS | truth | Tanks | D2-AGO: litres are the database's (last dip, else book) | 4196.7 vs 4196.7 |
| PASS | logic | Tanks | D2-AGO: fill % = litres / capacity | 2.8% |
| PASS | display | Tanks | D2-AGO shows its litres | 4,197 L of 150,000 L |
| PASS | truth | Tanks | D2-AGO: status is the database's (low) | low vs low |
| PASS | truth | Tanks | D2-AGO: reorder level is the database's | 3000 vs 3000.00 |
| PASS | logic | Tanks | D2-AGO: critical exactly when at or below its reorder level | 4196.7 L, level 3000, low |
| PASS | display | Tanks | D2-AGO shows its reorder level |  |
| PASS | truth | Tanks | T1-PMS: litres are the database's (last dip, else book) | 2273.9 vs 2273.9 |
| PASS | logic | Tanks | T1-PMS: fill % = litres / capacity | 11.4% |
| PASS | display | Tanks | T1-PMS shows its litres | 2,274 L of 20,000 L |
| PASS | truth | Tanks | T1-PMS: status is the database's (critical) | critical vs critical |
| PASS | truth | Tanks | T1-PMS: reorder level is the database's | 3000 vs 3000.00 |
| PASS | logic | Tanks | T1-PMS: critical exactly when at or below its reorder level | 2273.9 L, level 3000, critical |
| PASS | display | Tanks | T1-PMS shows its reorder level |  |
| PASS | truth | Tanks | T2-AGO: litres are the database's (last dip, else book) | 15957.4 vs 15957.4 |
| PASS | logic | Tanks | T2-AGO: fill % = litres / capacity | 53.2% |
| PASS | display | Tanks | T2-AGO shows its litres | 15,957 L of 30,000 L |
| PASS | truth | Tanks | T2-AGO: status is the database's (normal) | normal vs normal |
| PASS | truth | Tanks | T2-AGO: reorder level is the database's | 3000 vs 3000.00 |
| PASS | logic | Tanks | T2-AGO: critical exactly when at or below its reorder level | 15957.4 L, level 3000, normal |
| PASS | display | Tanks | T2-AGO shows its reorder level |  |
| PASS | logic | Tanks | D1-PMS: head office sets its reorder level to 60181 L | 200 |
| PASS | truth | Dashboard | tanks to order is the database's count | 2 vs 2 |
| PASS | display | Dashboard | D1-PMS is in the alerts, as stock, linked to its tank | D1-PMS: 59,181 L, at or below its reorder level of 60,181 L |
| PASS | logic | Tanks | D1-PMS: its level put back |  |
| PASS | logic | Credit customers | customers received | 5 |
| PASS | truth | Credit customers | WHL-01: balance is the database's | 83287821 vs 83287821 |
| PASS | logic | Credit customers | WHL-01: headroom = limit - balance | 316712179 |
| PASS | display | Credit customers | WHL-01 shows its balance | UGX 83,287,821 |
| PASS | truth | Credit customers | KIB-01: balance is the database's | 496731.3 vs 496731.3 |
| PASS | logic | Credit customers | KIB-01: headroom = limit - balance | 1503268.7 |
| PASS | display | Credit customers | KIB-01 shows its balance | UGX 496,731.30 |
| PASS | truth | Credit customers | KIB-02: balance is the database's | 1264170.8 vs 1264170.8 |
| PASS | logic | Credit customers | KIB-02: headroom = limit - balance | 3735829.2 |
| PASS | display | Credit customers | KIB-02 shows its balance | UGX 1,264,170.80 |
| PASS | truth | Credit customers | WHL-02: balance is the database's | 80934734 vs 80934734 |
| PASS | logic | Credit customers | WHL-02: headroom = limit - balance | 319065266 |
| PASS | display | Credit customers | WHL-02 shows its balance | UGX 80,934,734 |
| PASS | truth | Credit customers | WHL-03: balance is the database's | 97739604 vs 97739604 |
| PASS | logic | Credit customers | WHL-03: headroom = limit - balance | 302260396 |
| PASS | display | Credit customers | WHL-03 shows its balance | UGX 97,739,604 |
| PASS | truth | Shift reports | head office sees every station's and depot's shifts | 40 on screen, 40 in the database |
| PASS | logic | Shift reports | rows to check | 40 |
| PASS | logic | Shift reports | every shift: fuel + shop = cash + electronic + credit + agreed + discounts + shortage - overage |  |
| PASS | truth | Shift reports | fuel sales = what the attendants were charged | 40 shifts |
| PASS | truth | Shift reports | shop sales = what the sellers were charged | 40 shifts |
| PASS | truth | Shift reports | cash = the cash and drops handed in | 40 shifts |
| PASS | truth | Shift reports | shortage = the shortages raised against attendants | 40 shifts |
| PASS | truth | Shift reports | litres = the litres sold through the meters | 40 shifts |
| PASS | display | Shift reports | every row names its site | 0 without |
| PASS | display | Shift reports | total sales card = fuel + shop of the listed shifts | UGX 155,729,719.70 |
| PASS | display | Shift reports | Sales & Payments: every row shows it balances | 40 of 40 rows balance on screen |
| PASS | display | Shift reports | no made-up fuel price on the gain/loss value |  |
| PASS | logic | Shift detail | cash-ups to check | 44 |
| PASS | logic | Shift detail | litres sold = metered - tests - own use - returned to tank |  |
| PASS | logic | Shift detail | cash expected = fuel + shop - mobile money - card - credit - agreed prices - discounts - drops |  |
| PASS | logic | Shift detail | cash expected - cash counted = shortage - overage |  |
| PASS | logic | Shift detail | an attendant short or over is never shown as balanced |  |
| PASS | truth | Shift detail | each shortage is the one raised against that attendant |  |
| PASS | truth | Site operations | each shift's fuel sales = what its attendants were charged | 2 shifts on 2026-12-07, 0 off |
| PASS | display | Overview | says how many sites there are | 2 |
| PASS | display | Overview | no made-up date or trend |  |
| PASS | logic | Management pack | revenue = every site's pump and depot sales + shop sales | 1225633508.2 vs 1225140008.2 + 493500 |
| PASS | display | Losses | says loss or gain the database's way round | 10.64 L: "More fuel than the books expect" |
| PASS | truth | Losses | the period's total is every site's | 10.640000000000004 vs 10.64 |
| PASS | truth | Products | pump price = the last price executed |  |
| PASS | logic | Products | every fuel in stock has a cost | AGO 5278.06, PMS 5167.89 |
| PASS | display | Pump setup | no nozzle says "No tank linked" |  |
| PASS | display | Tank inventory | counts the sites it shows | 2 |
| PASS | logic | Books | controls received | 20 |
| PASS | logic | Books | control Bank (1010) Stanbic Kiboga collections: 2 statement line(s) not in the books, 1 book item(s) not on the statement | planted in the demo: off by 230000 |
| PASS | display | Books | no Trial balance tab |  |
| PASS | display | Books | no Balance sheet tab |  |
| PASS | logic | Books | every journal: debits = credits (database) | 0 unbalanced |
| PASS | logic | Books | /api/books/trial-balance is gone | 404 |
| PASS | logic | Books | /api/books/balance-sheet is gone | 404 |
| PASS | logic | Books | /api/books/years/2025/close is gone | 404 |
| PASS | logic | Profit & loss | total income = sum of income lines |  |
| PASS | logic | Profit & loss | net profit = gross profit - expenses | 21799748.43 |
| PASS | logic | Profit & loss | gross profit = income - cost of sales | 24194748.43 |
| PASS | display | Books | fuel sales in the books = the forecourts' and the depot's sales, by business day | 1,225,140,008 |
| PASS | truth | Bank & mobile money | Stanbic Kiboga collections: balance is the database's | 2896571029 vs 2896571029 |
| PASS | truth | Bank & mobile money | Airtel merchant wallet: balance is the database's | 904100 vs 904100 |
| PASS | truth | Bank & mobile money | MTN merchant wallet: balance is the database's | 1213100 vs 1213100 |
| PASS | logic | Rules in force | rules received | 15 |
| PASS | truth | Rules in force | shift variance is the policy's | 0.5% vs 0.5 |
| PASS | truth | Rules in force | most litres a shift may lose is the policy's | 50 L vs 50 |
| PASS | truth | Rules in force | cash short alert is the policy's | 20000 vs 20000 |
| PASS | display | Rules in force | shift_variance_pct is drawn |  |
| PASS | display | Rules in force | shift_variance_litres is drawn |  |
| PASS | display | Rules in force | depot_variance_pct is drawn |  |
| PASS | display | Rules in force | depot_variance_litres is drawn |  |
| PASS | display | Rules in force | dip_noise_litres is drawn |  |
| PASS | display | Rules in force | monthly_variance_pct is drawn |  |
| PASS | display | Rules in force | water_alarm is drawn |  |
| PASS | display | Rules in force | meter_pair_tolerance_litres is drawn |  |
| PASS | display | Rules in force | pump_test_tolerance_pct is drawn |  |
| PASS | display | Rules in force | transit_loss_pct is drawn |  |
| PASS | display | Rules in force | post_decant_settle_min is drawn |  |
| PASS | display | Rules in force | cash_variance_alert is drawn |  |
| PASS | display | Rules in force | attendant_cash_cap is drawn |  |
| PASS | display | Rules in force | max_shortage_carry is drawn |  |
| PASS | display | Rules in force | allow_credit_sales is drawn |  |
| PASS | display | Rules in force | shows the shift variance | 0.5% |
| PASS | truth | Dashboard | the alert's rule is one the policy shows | shift_variance_pct |
| PASS | display | Rules in force | the alert opens its rule, marked | http://localhost:3000/management-reports?tab=rules&rule=shift_variance_pct |
| PASS | display | Payments | a long list shows at most 50 rows, with Show more | 50 rows, pager 1 |
| PASS | display | Books | a long list shows at most 50 rows, with Show more | 50 rows, pager 1 |
| PASS | display | Losses | a long list shows at most 50 rows, with Show more | 50 rows, pager 1 |
| PASS | display | Dashboard | alerts: at most eight shown, the rest behind Show more | 8 shown of 40 open, pager 1 |
| PASS | display | Suppliers | an auditor is offered no invoice or payment form |  |
| PASS | display | Users | an auditor is offered no Create User |  |
| PASS | display | Expenses | an auditor is offered no Add Expense |  |
| PASS | display | Books | an auditor is offered no Close month |  |
| PASS | display | Reports | a station accountant's daily statement has the month's days |  |
| PASS | display | Credit customers | a station accountant sees only the station's debtors | DEMU Traders Ltd |