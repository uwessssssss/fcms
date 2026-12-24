# FCMS -- are the numbers right?

135 of 135 checks pass.

| | Kind | Screen | Check | Detail |
|---|---|---|---|---|
| PASS | logic | Dashboard | total revenue = sum of the sites | 0 vs 0 |
| PASS | logic | Dashboard | total litres = sum of the sites | 0 vs 0 |
| PASS | logic | Dashboard | pumps active <= pumps | 0 of 3 |
| PASS | display | Dashboard | shows the total revenue | UGX 0 |
| PASS | truth | Dashboard | the last trading day (2026-12-22) sold something | 13773523.5 / 2579.41 L |
| PASS | truth | Dashboard | revenue on 2026-12-22 is the database's, and the sum of the sites | 13773523.5 vs 13773523.5 |
| PASS | truth | Dashboard | litres on 2026-12-22 are the database's, and the sum of the sites | 2579.41 vs 2579.41 |
| PASS | logic | Tanks | tanks received | 4 |
| PASS | truth | Tanks | D1-PMS: litres are the database's (last dip, else book) | 50116.6 vs 50116.6 |
| PASS | logic | Tanks | D1-PMS: fill % = litres / capacity | 41.8% |
| PASS | display | Tanks | D1-PMS shows its litres | 50,117 L of 120,000 L |
| PASS | truth | Tanks | D1-PMS: status is the database's (normal) | normal vs normal |
| PASS | truth | Tanks | D1-PMS: reorder level is the database's | 3000 vs 3000.00 |
| PASS | logic | Tanks | D1-PMS: critical exactly when at or below its reorder level | 50116.6 L, level 3000, normal |
| PASS | display | Tanks | D1-PMS shows its reorder level |  |
| PASS | truth | Tanks | D2-AGO: litres are the database's (last dip, else book) | 60957.6 vs 60957.6 |
| PASS | logic | Tanks | D2-AGO: fill % = litres / capacity | 40.6% |
| PASS | display | Tanks | D2-AGO shows its litres | 60,958 L of 150,000 L |
| PASS | truth | Tanks | D2-AGO: status is the database's (normal) | normal vs normal |
| PASS | truth | Tanks | D2-AGO: reorder level is the database's | 3000 vs 3000.00 |
| PASS | logic | Tanks | D2-AGO: critical exactly when at or below its reorder level | 60957.6 L, level 3000, normal |
| PASS | display | Tanks | D2-AGO shows its reorder level |  |
| PASS | truth | Tanks | T1-PMS: litres are the database's (last dip, else book) | 3407.3 vs 3407.3 |
| PASS | logic | Tanks | T1-PMS: fill % = litres / capacity | 17% |
| PASS | display | Tanks | T1-PMS shows its litres | 3,407 L of 20,000 L |
| PASS | truth | Tanks | T1-PMS: status is the database's (low) | low vs low |
| PASS | truth | Tanks | T1-PMS: reorder level is the database's | 3000 vs 3000.00 |
| PASS | logic | Tanks | T1-PMS: critical exactly when at or below its reorder level | 3407.3 L, level 3000, low |
| PASS | display | Tanks | T1-PMS shows its reorder level |  |
| PASS | truth | Tanks | T2-AGO: litres are the database's (last dip, else book) | 12195.9 vs 12195.9 |
| PASS | logic | Tanks | T2-AGO: fill % = litres / capacity | 40.7% |
| PASS | display | Tanks | T2-AGO shows its litres | 12,196 L of 30,000 L |
| PASS | truth | Tanks | T2-AGO: status is the database's (normal) | normal vs normal |
| PASS | truth | Tanks | T2-AGO: reorder level is the database's | 3000 vs 3000.00 |
| PASS | logic | Tanks | T2-AGO: critical exactly when at or below its reorder level | 12195.9 L, level 3000, normal |
| PASS | display | Tanks | T2-AGO shows its reorder level |  |
| PASS | logic | Tanks | D1-PMS: head office sets its reorder level to 51117 L | 200 |
| PASS | truth | Dashboard | tanks to order is the database's count | 1 vs 1 |
| PASS | display | Dashboard | D1-PMS is in the alerts, as stock, linked to its tank | D1-PMS: 50,117 L, at or below its reorder level of 51,117 L |
| PASS | logic | Tanks | D1-PMS: its level put back |  |
| PASS | logic | Credit customers | customers received | 5 |
| PASS | truth | Credit customers | WHL-01: balance is the database's | 145983577 vs 145983577 |
| PASS | logic | Credit customers | WHL-01: headroom = limit - balance | 254016423 |
| PASS | display | Credit customers | WHL-01 shows its balance | UGX 145,983,577 |
| PASS | truth | Credit customers | KIB-01: balance is the database's | 1040041.8 vs 1040041.8 |
| PASS | logic | Credit customers | KIB-01: headroom = limit - balance | 959958.2 |
| PASS | display | Credit customers | KIB-01 shows its balance | UGX 1,040,041.80 |
| PASS | truth | Credit customers | KIB-02: balance is the database's | 1847000.5 vs 1847000.5 |
| PASS | logic | Credit customers | KIB-02: headroom = limit - balance | 3152999.5 |
| PASS | display | Credit customers | KIB-02 shows its balance | UGX 1,847,000.50 |
| PASS | truth | Credit customers | WHL-02: balance is the database's | 333603560 vs 333603560 |
| PASS | logic | Credit customers | WHL-02: headroom = limit - balance | 66396440 |
| PASS | display | Credit customers | WHL-02 shows its balance | UGX 333,603,560 |
| PASS | truth | Credit customers | WHL-03: balance is the database's | 97739650 vs 97739650 |
| PASS | logic | Credit customers | WHL-03: headroom = limit - balance | 302260350 |
| PASS | display | Credit customers | WHL-03 shows its balance | UGX 97,739,650 |
| PASS | truth | Shift reports | head office sees every station's and depot's shifts | 40 on screen, 40 in the database |
| PASS | logic | Shift reports | rows to check | 40 |
| PASS | logic | Shift reports | every shift: fuel + shop = cash + electronic + credit + agreed + discounts + shortage - overage |  |
| PASS | truth | Shift reports | fuel sales = what the attendants were charged | 40 shifts |
| PASS | truth | Shift reports | shop sales = what the sellers were charged | 40 shifts |
| PASS | truth | Shift reports | cash = the cash and drops handed in | 40 shifts |
| PASS | truth | Shift reports | shortage = the shortages raised against attendants | 40 shifts |
| PASS | truth | Shift reports | litres = the litres sold through the meters | 40 shifts |
| PASS | display | Shift reports | every row names its site | 0 without |
| PASS | display | Shift reports | total sales card = fuel + shop of the listed shifts | UGX 155,619,259.50 |
| PASS | display | Shift reports | Sales & Payments: every row shows it balances | 40 of 40 rows balance on screen |
| PASS | display | Shift reports | no made-up fuel price on the gain/loss value |  |
| PASS | logic | Shift detail | cash-ups to check | 40 |
| PASS | logic | Shift detail | litres sold = metered - tests - own use - returned to tank |  |
| PASS | logic | Shift detail | cash expected = fuel + shop - mobile money - card - credit - agreed prices - discounts - drops |  |
| PASS | logic | Shift detail | cash expected - cash counted = shortage - overage |  |
| PASS | logic | Shift detail | an attendant short or over is never shown as balanced |  |
| PASS | truth | Shift detail | each shortage is the one raised against that attendant |  |
| PASS | truth | Site operations | each shift's fuel sales = what its attendants were charged | 2 shifts on 2026-12-22, 0 off |
| PASS | display | Overview | says how many sites there are | 2 |
| PASS | display | Overview | no made-up date or trend |  |
| PASS | logic | Management pack | revenue = every site's pump and depot sales + shop sales | 3781991199.9 vs 3780570699.9 + 1420500 |
| PASS | display | Losses | says loss or gain the database's way round | -145.74 L: "Fuel the books expect that the dips did not find" |
| PASS | truth | Losses | the period's total is every site's | -145.74000000000007 vs -145.74 |
| PASS | truth | Products | pump price = the last price executed |  |
| PASS | logic | Products | every fuel in stock has a cost | AGO 5068.52, PMS 5295.97 |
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
| PASS | logic | Profit & loss | net profit = gross profit - expenses | 76202130.13 |
| PASS | logic | Profit & loss | gross profit = income - cost of sales | 79562130.13 |
| PASS | display | Books | fuel sales in the books = the forecourts' and the depot's sales, by business day | 3,780,570,700 |
| PASS | truth | Bank & mobile money | Stanbic Kiboga collections: balance is the database's | 2700389641.8 vs 2700389641.8 |
| PASS | truth | Bank & mobile money | Airtel merchant wallet: balance is the database's | 1048900 vs 1048900 |
| PASS | truth | Bank & mobile money | MTN merchant wallet: balance is the database's | 2890700 vs 2890700 |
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
| PASS | truth | Top bar | the business day is the site's (2026-12-24), whatever the device's clock | 2026-12-24 vs 2026-12-24; test runner on UTC |
| PASS | display | Attendant shorts | a failed load shows an error, not an empty list | error shown 1, "No shorts recorded" shown 0 |
| PASS | display | Deliveries | a failed load shows an error, not an empty list | error shown 1, "No deliveries found" shown 0 |
| PASS | display | Payments | a failed load shows an error, not an empty list | error shown 1, "No mobile money or card takings" shown 0 |
| PASS | display | Payments | a long list shows at most 50 rows, with Show more | 50 rows, pager 1 |
| PASS | display | Books | a long list shows at most 50 rows, with Show more | 50 rows, pager 1 |
| PASS | display | Losses | a long list shows at most 50 rows, with Show more | 50 rows, pager 1 |
| PASS | display | Dashboard | alerts: at most eight shown, the rest behind Show more | 8 shown of 43 open, pager 1 |
| PASS | display | Suppliers | an auditor is offered no invoice or payment form |  |
| PASS | display | Users | an auditor is offered no Create User |  |
| PASS | display | Expenses | an auditor is offered no Add Expense |  |
| PASS | display | Books | an auditor is offered no Close month |  |
| PASS | display | Reports | a station accountant's daily statement has the month's days |  |
| PASS | display | Credit customers | a station accountant sees only the station's debtors | DEMU Traders Ltd |