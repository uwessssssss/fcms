# Onboarding a client company

One FCMS server can hold several companies. Each company sees only its own
stations, people and figures: the database enforces this, and CI attacks it
on every push. This is the procedure for adding one, from the administrator
(`SYSADMIN`) to the client's own staff signing in.

Do the first client as a **pilot** (GO-LIVE.md): one station, 14 days beside
its old records. Take paying clients one at a time after that.

## Before the first client

- **The server**, its backups and a restore tried on another machine: GO-LIVE.md, section 1.
- **Data protection.** You will hold other companies' staff and customer records.
  - Uganda's Data Protection and Privacy Act 2019 expects registration with the Personal Data Protection Office.
  - Kenya's Data Protection Act 2019 expects registration with the Office of the Data Protection Commissioner.
  - Confirm what applies to you with a lawyer.
- **A written agreement** with each client: `docs/PILOT-AGREEMENT.md` is a draft to start from, for a lawyer to finish.

## Adding a company

| # | What | Where | Who |
|---|---|---|---|
| 1 | Create the company: its name, country, currency, clock, head office and the person who runs it (usually `HO01`) | Companies → New company | administrator |
| 2 | Add its stations and depots, each with **the hour its business day starts** | Companies → the company's card → Add a station or depot | administrator |
| 3 | Give its head office person a first password | Companies → the company's card → Give head office a first password | administrator |
| 4 | Hand over three things, **in person or read out**: the company's sign-in code, the employee number and the password. They are shown once. | | administrator |
| 5 | Sign in, choose their own password | the sign-in screen | client's head office |
| 6 | Set up the company, in the order in GO-LIVE.md section 2 | | client's head office |
| 7 | Add their people; give each who signs in a temporary password from their card (**Password**) and hand it over | Users | client's head office |
| 8 | Opening balances, then the run beside the old records | GO-LIVE.md sections 3–6 | client |

**The company's sign-in code** is made from its name when it is created
("Astro Investments Ltd" becomes `astro-investments`), and it's shown on its
card. The sign-in screen asks for it only while the server holds more than one
active company. Each phone or computer remembers it after the first sign-in.

**Employee numbers** only need to be unique within a company: every company
can have its own `HO01` and `SUP01`.

**Attendants** have no sign-in. Their supervisor records what they do.

## Every day after that

| Someone… | Who fixes it | Where |
|---|---|---|
| forgot their password | anyone in the company who could appoint them (head office, or a manager for their supervisors) | Users → their card → Password |
| is locked out after wrong passwords | the same | Users → their card → Unlock |
| has left | the same | Users → Suspend; Revoke ends their sign-in at once |
| is the company's head office and forgot | the administrator | Companies → the card → Give head office a first password |

Every temporary password must be changed at the next sign-in, and any earlier
password stops working at once. FCMS sends no email or text message:
passwords are handed over by a person.

From the server's command line, for when nobody can sign in at all:

```bash
cd deploy
sudo docker compose run --rm api --set-password <company code> <employee number> '<password>'
sudo docker compose run --rm api --set-password <company code> ALL '<password>'   # every operator of that one company
```

The short form without a company code works only while the server holds a
single company.

## What every client shares, and what they don't

- **Kept apart:** every record, screen, report and export. One company's
  head office can't see, sign in as, or give a password to another
  company's people.
- **Shared:** the server, its software version, its nightly backup and its
  uptime. An update or an outage reaches every client at once.
- **A restore rolls back every client.** All companies are in one database.
  Restoring last night's backup to undo one client's mistake undoes
  everyone's day. Fix a client's mistake inside FCMS (void, correct, a stock
  count, undo a bank match); restore only after a real disaster. A client who
  needs their own restore point should have their own server: the same
  install, with one company.
- **One client's records, on their own:**
  `cd deploy && sudo bash export-company.sh <company code>` writes
  `exports/<code>-<date>.tar.gz`. It holds one CSV per table, with only that
  company's rows, as one consistent moment, and a MANIFEST.txt of row counts.
  Password hashes and sign-in sessions are left out. Use it when a client leaves
  (the draft agreement promises this) or asks for their data. The `exports`
  folder is never committed.
- **Switching a company off** (it stops paying, or leaves): Companies → its
  card → **Switch off**, with a reason. Everyone signed in is signed out at
  once, nobody can sign in, and every record is kept. **Switch on again**
  restores sign-in. You can't switch off the company you administer from.
  Export their records first if the agreement says so.

## What FCMS doesn't do

Say this to every client before they sign. It is also in the draft
agreement:

- **No tax filing.** EFRIS invoices and URA returns stay in their current system.
- **No cash and bank openings.** These stay in their accounting package.
- **No offline mode.** A station with no data connection records on paper.
- **No pump control.** Pump status needs a forecourt controller.
