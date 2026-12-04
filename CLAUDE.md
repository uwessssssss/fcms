# Working on FCMS

FCMS keeps the records of fuel stations and depots in East Africa: shifts,
meters, tanks, cash, credit and the books that follow from them. Read
HANDOVER.md for the system and docs/SHIFT-MATH.md for the arithmetic before
changing either.

## How to work

These follow four widely used skill sets, adapted to this project:
[Karpathy guidelines](https://github.com/forrestchang/andrej-karpathy-skills),
[Superpowers](https://github.com/obra/superpowers),
[Impeccable](https://github.com/pbakaus/impeccable) and Anthropic's
frontend-design. Install the originals in your own Claude Code with:

    /plugin install superpowers@claude-plugins-official
    /plugin marketplace add forrestchang/andrej-karpathy-skills
    /plugin install andrej-karpathy-skills@karpathy-skills
    /plugin marketplace add pbakaus/impeccable

then install Impeccable from that marketplace with `/plugin`.

**Think before changing.** Say what you assume, and ask when two readings
are possible. A wrong guess in a ledger is expensive to undo.

**Change only what the task needs.** Every changed line should trace to the
request. Match the code around it. Mention unrelated problems; don't fix
them silently.

**Prove it, then say it.** No "done", "fixed" or "passing" without the
command that shows it, run fresh. Reproduce a bug with a test first, then make
it pass.

**Money and litres are facts.** A figure on a screen must be the figure in
the database. Never round away a difference, never default a missing value to
zero. When two screens disagree, find out which one is right before changing
either.

## What proves a change

    bash verify.sh                       # 18 static checks: schema, API, client, seams
    python3 tools/dbrun/prepare_all.py <db>   # every SQL statement prepares
    bash tools/runtime/run.sh            # client logic run against fixtures
    bash check-all.sh                    # the database tests (db/test/*.sql)
    psql -d <db> -f tools/audit/shift_math.sql   # every closed shift recomputed

CI runs all of these, then the browser tests in tests/e2e (every screen, every
role, at desktop and phone width; values against the database; a whole shift
closed through the screens and the API; every money screen in another
currency). A change is finished when CI is green.

New migrations go in db/migrations with the next number and a line in
db/migrate.sh. The demo database (db/sim/fcms_sim.dump) is rebuilt with
`bash tools/sim/run.sh 90` after any migration: CI restores it as it is.

## Rules the system keeps

- A shift does not close until everything is posted, both meters are read on
  every nozzle (within the tolerance, or explained), and every shortage is
  explained.
- The books count a day as the station does: by business date.
- A company keeps one currency, chosen when it is created. Screens write money
  with `cur()` and `moneyPlaces()` from lib/currency, never a currency code.
- Each site has its own clock; its business day starts at its own hour.
- Less than the currency's smallest unit is rounding, not a shortage: no
  one can hand in 40 cents of a shilling.
- A user sees their own site. Head office, auditors and administrators see the
  company. The server enforces this; the screens only reflect it.
- A control is drawn only for someone the server will let use it (useCan).

## Designing screens

FCMS is a working tool, used on a forecourt and in an office, often on a
phone. Clarity and consistency beat expression.

- One visual vocabulary across screens: the same buttons, inputs, badges and
  tables everywhere.
- Sentence case for labels. No all-caps labels above figures, no decorative
  glow or gradient, no coloured bar down the side of a card.
- Say what something is in the user's words: "Litres sold today", not a
  system name. Errors say what happened and how to fix it.
- Long lists page (usePaged). Tables scroll inside their own box on a phone.
- Every figure answers "why?" in one tap. Tables sort (lib/useSort); a row
  opens its record (lib/rowOpen with components/ui/DetailDrawer, Esc closes);
  a link to a record uses its query parameter (?shift=, ?customer=,
  ?delivery=, ?tank=, ?date=). A term a manager may not know is wrapped in
  components/ui/Term, worded once in lib/glossary.ts.
- Empty states say why it is empty and what to do next.
- Check the result at 390 px wide as well as on a desktop; CI publishes both
  sets of screenshots to the audit-shots branch.
- Light is the default theme (a forecourt screen is read in daylight); dark is
  the switch in the top bar, kept per device in the fcms_theme cookie and set
  on <html> by the server. Colours come only from the tokens in
  styles/tailwind.css, defined for both themes; a hover tint or hairline is
  the overlay colour (bg-overlay/[0.04], rgb(var(--overlay-rgb) / 0.06)), never
  white. tools/check_contrast.py holds every text colour at 4.5:1 in both.
