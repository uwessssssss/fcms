# FCMS -- are the numbers right?

86 of 86 checks pass.

| | Kind | Screen | Check | Detail |
|---|---|---|---|---|
| PASS | logic | Dashboard | total revenue = sum of the sites | 0 vs 0 |
| PASS | logic | Dashboard | total litres = sum of the sites | 0 vs 0 |
| PASS | logic | Dashboard | pumps active <= pumps | 0 of 3 |
| PASS | display | Dashboard | shows the total revenue | UGX 0 |
| PASS | logic | Tanks | tanks received | 4 |
| PASS | truth | Tanks | D1-PMS: litres are the database's (last dip, else book) | 42378 vs 42378 |
| PASS | logic | Tanks | D1-PMS: fill % = litres / capacity | 35.3% |
| PASS | display | Tanks | D1-PMS shows its litres | 42.4k / 120k L |
| PASS | truth | Tanks | D2-AGO: litres are the database's (last dip, else book) | 34542 vs 34542 |
| PASS | logic | Tanks | D2-AGO: fill % = litres / capacity | 23% |
| PASS | display | Tanks | D2-AGO shows its litres | 34.5k / 150k L |
| PASS | truth | Tanks | T1-PMS: litres are the database's (last dip, else book) | 3909.5 vs 3909.5 |
| PASS | logic | Tanks | T1-PMS: fill % = litres / capacity | 19.5% |
| PASS | display | Tanks | T1-PMS shows its litres | 3.9k / 20k L |
| PASS | truth | Tanks | T2-AGO: litres are the database's (last dip, else book) | 16192.7 vs 16192.7 |
| PASS | logic | Tanks | T2-AGO: fill % = litres / capacity | 54% |
| PASS | display | Tanks | T2-AGO shows its litres | 16.2k / 30k L |
| PASS | logic | Credit customers | customers received | 5 |
| PASS | truth | Credit customers | WHL-01: balance is the database's | 96840247 vs 96840247 |
| PASS | logic | Credit customers | WHL-01: headroom = limit - balance | 303159753 |
| PASS | display | Credit customers | WHL-01 shows its balance | UGX 96,840,247 |
| PASS | truth | Credit customers | KIB-01: balance is the database's | 194720.8 vs 194720.8 |
| PASS | logic | Credit customers | KIB-01: headroom = limit - balance | 1805279.2 |
| PASS | display | Credit customers | KIB-01 shows its balance | UGX 194,720.80 |
| PASS | truth | Credit customers | KIB-02: balance is the database's | 2658801.8 vs 2658801.8 |
| PASS | logic | Credit customers | KIB-02: headroom = limit - balance | 2341198.2 |
| PASS | display | Credit customers | KIB-02 shows its balance | UGX 2,658,801.80 |
| PASS | truth | Credit customers | WHL-02: balance is the database's | 351989871 vs 351989871 |
| PASS | logic | Credit customers | WHL-02: headroom = limit - balance | 48010129 |
| PASS | display | Credit customers | WHL-02 shows its balance | UGX 351,989,871 |
| PASS | truth | Credit customers | WHL-03: balance is the database's | 98639546 vs 98639546 |
| PASS | logic | Credit customers | WHL-03: headroom = limit - balance | 301360454 |
| PASS | display | Credit customers | WHL-03 shows its balance | UGX 98,639,546 |
| PASS | truth | Shift reports | head office sees every station's and depot's shifts | 40 on screen, 40 in the database |
| PASS | logic | Shift reports | rows to check | 40 |
| PASS | logic | Shift reports | every shift: fuel + shop = cash + electronic + credit + agreed + discounts + shortage - overage |  |
| PASS | truth | Shift reports | fuel sales = what the attendants were charged | 40 shifts |
| PASS | truth | Shift reports | shop sales = what the sellers were charged | 40 shifts |
| PASS | truth | Shift reports | cash = the cash and drops handed in | 40 shifts |
| PASS | truth | Shift reports | shortage = the shortages raised against attendants | 40 shifts |
| PASS | truth | Shift reports | litres = the litres sold through the meters | 40 shifts |
| PASS | display | Shift reports | every row names its site | 0 without |
| PASS | display | Shift reports | total sales card = fuel + shop of the listed shifts | UGX 148,790,489.30 |
| PASS | display | Shift reports | Sales & Payments: every row shows it balances | 40 of 40 rows balance on screen |
| PASS | display | Shift reports | no made-up fuel price on the gain/loss value |  |
| PASS | logic | Shift detail | cash-ups to check | 44 |
| PASS | logic | Shift detail | litres sold = metered - tests - own use - returned to tank |  |
| PASS | logic | Shift detail | cash expected = fuel + shop - mobile money - card - credit - agreed prices - discounts - drops |  |
| PASS | logic | Shift detail | cash expected - cash counted = shortage - overage |  |
| PASS | logic | Shift detail | an attendant short or over is never shown as balanced |  |
| PASS | truth | Shift detail | each shortage is the one raised against that attendant |  |
| PASS | truth | Site operations | each shift's fuel sales = what its attendants were charged | 2 shifts on 2026-12-02, 0 off |
| PASS | display | Overview | says how many sites there are | 2 |
| PASS | display | Overview | no made-up date or trend |  |
| PASS | logic | Management pack | revenue = every site's pump and depot sales + shop sales | 542184189 vs 542084189 + 100000 |
| PASS | display | Losses | says loss or gain the database's way round | -30.33 L: "Fuel the books expect that the dips did not find" |
| PASS | truth | Losses | the period's total is every site's | -30.33 vs -30.33 |
| PASS | truth | Products | pump price = the last price executed |  |
| PASS | logic | Products | every fuel in stock has a cost | AGO 5212.64, PMS 5307.06 |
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
| PASS | logic | Profit & loss | net profit = gross profit - expenses | 11576239.15 |
| PASS | logic | Profit & loss | gross profit = income - cost of sales | 13856239.15 |
| PASS | display | Books | fuel sales in the books = the forecourts' and the depot's sales, by business day | 542,084,189 |
| PASS | truth | Bank & mobile money | Stanbic Kiboga collections: balance is the database's | 2591361595.5 vs 2591361595.5 |
| PASS | truth | Bank & mobile money | Airtel merchant wallet: balance is the database's | 1735600 vs 1735600 |
| PASS | truth | Bank & mobile money | MTN merchant wallet: balance is the database's | 3269200 vs 3269200 |
| PASS | display | Payments | a long list shows at most 50 rows, with Show more | 50 rows, pager 1 |
| PASS | display | Books | a long list shows at most 50 rows, with Show more | 42 rows, pager 0 |
| PASS | display | Losses | a long list shows at most 50 rows, with Show more | 36 rows, pager 0 |
| PASS | display | Dashboard | alerts: at most eight shown, the rest behind Show more | 8 shown of 45 open, pager 1 |
| PASS | display | Suppliers | an auditor is offered no invoice or payment form |  |
| PASS | display | Users | an auditor is offered no Create User |  |
| PASS | display | Expenses | an auditor is offered no Add Expense |  |
| PASS | display | Books | an auditor is offered no Close month |  |
| PASS | display | Reports | a station accountant's daily statement has the month's days |  |
| PASS | display | Credit customers | a station accountant sees only the station's debtors | DEMU Traders Ltd |