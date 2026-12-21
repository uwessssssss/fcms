using Dapper;
using Fcms.Api.Infrastructure;
using Npgsql;

namespace Fcms.Api.Common;

/// <summary>
/// Takes the per-tank lock (990's trg_fuel_running) at the START of a
/// transaction that moves fuel, in one fixed order.
///
/// The trigger takes it when the movement is inserted, which is after the work
/// has already locked other rows (the sale, the customer, the day). Two loads
/// on one depot tank at once then waited on each other: in the stress test of
/// 21 Dec 2026, 324 of 366 simultaneous loads ended in DEADLOCK, the slowest
/// after 24 s. Taken first, the second load simply waits for the first and is
/// then served, or refused for want of fuel. The trigger's own call is then a
/// re-entry of a lock this transaction already holds.
/// </summary>
public static class TankLock
{
    public static Task TakeAsync(NpgsqlConnection conn, IUnitOfWork uow, CancellationToken ct,
                                 params Guid[] tanks) =>
        conn.ExecuteAsync(new CommandDefinition(
            """
            SELECT pg_advisory_xact_lock(990, k)
              FROM (SELECT DISTINCT hashtext(t::text) AS k FROM unnest(@tanks::uuid[]) t) x
             ORDER BY k
            """,
            new { tanks = tanks.Where(t => t != Guid.Empty).Distinct().ToArray() },
            transaction: uow.Transaction, cancellationToken: ct));
}
