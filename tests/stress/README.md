# Stress tests

Run against a live API on a throwaway copy of the demo database: several of
these write rubbish on purpose. Each prints a one-line verdict and writes its
detail to `$OUT` (default `./out`).

    mkdir -p out
    export API=http://localhost:5001 PGHOST=localhost PGUSER=postgres PGDATABASE=fcms_fuzz OUT=out
    node open_shift.mjs; node open_depot.mjs        # an open shift and depot day to write to
    node idor.mjs                 # every operation, each site's people with the other site's ids, and a second company
    WHO=MGR01 node fuzz.mjs       # hostile values in every field of every write (0 server errors expected)
    python3 perms.py              # which permission each write checks, read from the code
    ROLEP="$(psql -Atc "select json_object_agg(role, p) from (select role, json_agg(permission) p from role_permission group by role) x")" WHO=SUP01 node matrix.mjs
    WORKERS=24 SECONDS=45 node storm.mjs   # many people writing to one shift at once; every answer checked against the database
    N=4 node race_bulk.mjs        # loads at once from one depot tank

`idor.mjs` expects a second company (`second-fuels`, its HO01 on the demo
password): `fn_platform_create_company` as the administrator, as in
db/test/two_companies.sql. First run: 21 Dec 2026 (the PR that added this folder).
