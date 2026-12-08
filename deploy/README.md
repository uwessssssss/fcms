# FCMS on a server

The whole system on one machine: database, API, web app, an HTTPS proxy, and
nightly backups. `FCMS_MODE` in `.env` decides what the database starts as:

| mode | what you get | for |
|---|---|---|
| `production` | an empty company, its head office, and two sign-ins: `SYSADMIN` and `HO01` | real use. Then follow `GO-LIVE.md` |
| `demo` | 90 simulated days, everyone on one password | showing it. **Never real data** |
| `restore` | a new machine rebuilt from a backup | a server that died |

It is read once, when the database is first made. Changing it later changes
nothing; `docker compose down -v` deletes the database and starts again.

**If the first start fails** (a missing setting, a typo), PostgreSQL does not
try again: it restarts with a half-made database, and the `db` container stays
unhealthy. Read `docker compose logs db`, fix `.env`, then
`docker compose down -v && docker compose up -d`. Only ever on a database
with nothing real in it yet.

## A real company

```bash
sudo apt install docker.io docker-compose-v2          # once
cd fcms/deploy
cp .env.example .env
nano .env       # FCMS_MODE=production, the addresses, the secrets, the company
sudo docker compose up -d --build                     # first build: about 5 minutes
sudo docker compose logs db | grep "production ready" # the company is made
```

Open `PUBLIC_URL`. Sign in as `SYSADMIN` or `HO01` with `FIRST_PASSWORD`; each
is asked to choose their own at once. Then set the company up in the order in
`GO-LIVE.md`: stations, tanks, pumps, products and prices, people, opening
balances.

## Backups

Every night at `BACKUP_AT` (and once when it starts), the `backup` container
writes the whole database to `deploy/backups/fcms-<date>-<time>.dump`, checks
it reads back, and deletes those older than `BACKUP_KEEP_DAYS`:

```bash
sudo docker compose logs backup | tail -3              # "backup: ok: fcms-..."
ls -lh backups/
```

**A backup on the same disk as the database is lost with it.** Copy
`deploy/backups` off this machine every day: another server, cloud storage, or
a USB disk kept somewhere else. `GO-LIVE.md` has a one-line way.

**Put it back on this machine** (everything after that backup is lost; it asks
first, and keeps the current database under another name until you drop it):

```bash
sudo bash restore.sh fcms-2026-12-08-0230.dump
```

**On a new machine** (the old one is gone): copy the backup into
`deploy/backups`, set `FCMS_MODE=restore` and `FCMS_RESTORE_FROM=<the file>`
in `.env`, and start it as above. Keep `FCMS_APP_PASSWORD` the same or set a
new one; staff passwords come back with the data.

CI runs all three -- production setup, a backup, a restore onto a new volume --
on every push (the `deploy` job).

## The demo

`FCMS_MODE=demo` and `DEMO_PASSWORD` in `.env`, then the same commands; wait
for `demo ready: ... shifts` in `docker compose logs db`. Sign in as `SUP01`,
`MGR01`, `ACC01`, `HO01` or `SYSADMIN` with `DEMO_PASSWORD`. Nobody is asked
to change it: on a shared demo, the first visitor would otherwise lock out
everyone else.

To open it from anywhere, run it on a server with a public address and point a
domain at it. Caddy fetches the HTTPS certificate itself. Ports 80 and 443 must
be open: `sudo ufw allow 80,443/tcp`.

## Fresh demo dates

The demo's days end on the day the dump was made. To bring them up to
yesterday, make a new dump and start the database again from empty:

```bash
tools/sim/run.sh 90                                   # from fcms-v2/, about 3 minutes
cd deploy && sudo docker compose down -v && sudo docker compose up -d
```

`down -v` deletes the demo database volume, and with it anything visitors
entered. That is the point of a demo; it is never where real work goes.

## What is and is not exposed

* Only Caddy listens outside (80/443). The database and API are reachable only
  inside the compose network.
* Database errors show as a reference, not the detail
  (`Errors__ShowDatabaseDetail=false`).
* Swagger is not served through the proxy.
* The sign-in limit is per visitor: the API trusts Caddy's `X-Forwarded-For`,
  and only here, where nothing else can reach the API.
