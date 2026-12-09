# Replaying a real month

```bash
tools/replay/run.sh ~/Downloads/KIBOGA_STATION__OCTOBER__2026.xlsx 2026-10
```

Reads the station workbook, replays every block of its SALES sheet as an FCMS
shift through the real functions on a moved clock, then writes
`tools/replay/out/station-<month>.md`. That file puts FCMS's litres, stock
variance and cash beside the workbook's, day by day, and lists every
assumption the replay had to make and every place the workbook says something
FCMS would have stopped or flagged.

The workbook's figures stay on your machine. The report names real credit
customers, so share it only with people who may see the books.

| file | does |
|---|---|
| `extract_station.py` | reads SALES, PMS, AGO, BANKING, INVOICES and RECIEVED into daily records |
| `kiboga_station_seed.sql` | the station as the workbook shows it: 3 tanks, 2 pumps, 10 nozzles |
| `replay_station.py` | one FCMS shift per SALES block (BOTH, or DAY + NIGHT on a price-change day) |
| `reconcile.py` | FCMS against the workbook, from what FCMS stored |

## The depot workbook

    tools/replay/run_depot.sh KIBOGA_NOVEMBER_DEPOT_REPORT.xlsx 2026-11

reads Daily Stock Movement, Meter Reading, Deliveries and INVOICES, opens and
closes one FCMS depot day per date on its dips, receives each delivery at what
the dips say went in (loaded at the note), records each register line as a
metered load, and writes `out/depot-<month>.md`.

| file | does |
|---|---|
| `kiboga_depot_seed.sql` | the depot as the workbook shows it, and a station to receive transfers |
| `replay_depot.py` | reads the workbook, replays each day, reconciles |
| `run_depot.sh` | the throwaway server, then the replay |

Metered litres with no line in the register are recorded as transfers to the
station, the only record FCMS has for metered fuel that is not a sale, and the
report says so. A day FCMS refuses for an unexplained variance is listed, then
closed with "the workbook gives no reason".
