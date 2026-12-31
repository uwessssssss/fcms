using Dapper;
using Fcms.Api.Common;
using Fcms.Api.Infrastructure;
using Npgsql;

namespace Fcms.Api.Features.Shifts;

/// <summary>Dapper target: one card terminal, mobile-money till or voucher
/// channel of the station, with this shift's last transaction and the one the
/// shift before recorded. See docs/DAPPER.md.</summary>
public sealed class ChannelCutoffRow
{
    public Guid ChannelId { get; set; }
    public string Code { get; set; } = "";
    public string Name { get; set; } = "";
    public string Kind { get; set; } = "";
    public string? TillNumber { get; set; }
    /// <summary>The ID of the shift's last transaction on this channel, or null if not recorded.</summary>
    public string? LastTxnRef { get; set; }
    public decimal? LastTxnAmount { get; set; }
    public string? RecordedBy { get; set; }
    public DateTime? RecordedAt { get; set; }
    /// <summary>The last transaction the shift before recorded: this shift's takings start after it.</summary>
    public string? PreviousRef { get; set; }
    public decimal? PreviousAmount { get; set; }
    public Guid? PreviousShiftId { get; set; }
}

/// <summary>The shift's last transaction on a channel. An empty ID clears it.</summary>
/// <param name="LastTxnRef">The ID on the receipt, till statement or voucher book; empty to clear.</param>
/// <param name="LastTxnAmount">That transaction's own amount; required with an ID.</param>
public record SetChannelCutoff(string? LastTxnRef, decimal? LastTxnAmount);

/// <summary>
/// The last transaction on each terminal and till, per shift (migration 1320).
///
/// Where a shift's card, mobile-money and voucher takings END on the
/// statement: the lines after the previous shift's last transaction, up to
/// this one, are this shift's. Optional -- the close does not wait for it --
/// and fixed once the shift is closed. Every rule is in the database.
/// </summary>
public sealed class ChannelCutoffService
{
    private readonly IUnitOfWork _uow;
    private readonly ICurrentUser _user;

    public ChannelCutoffService(IUnitOfWork uow, ICurrentUser user) => (_uow, _user) = (uow, user);

    public async Task<List<ChannelCutoffRow>> ListAsync(Guid shiftId, CancellationToken ct)
    {
        Require("cashup.declare", alsoReport: true);
        var conn = await _uow.ConnectionAsync(ct);
        await StationScope.RequireShiftAsync(conn, _uow, shiftId, ct);
        return (await conn.QueryAsync<ChannelCutoffRow>(new CommandDefinition(
            """
            SELECT channel_id AS ChannelId, code AS Code, name AS Name, kind AS Kind, till_number AS TillNumber,
                   last_txn_ref AS LastTxnRef, last_txn_amount AS LastTxnAmount,
                   recorded_by AS RecordedBy, recorded_at AS RecordedAt,
                   previous_ref AS PreviousRef, previous_amount AS PreviousAmount,
                   previous_shift_id AS PreviousShiftId
              FROM fn_shift_channel_cutoffs(@shift)
            """,
            new { shift = shiftId }, transaction: _uow.Transaction, cancellationToken: ct))).ToList();
    }

    public async Task SetAsync(Guid shiftId, Guid channelId, SetChannelCutoff req, CancellationToken ct)
    {
        Require("cashup.declare");
        var conn = await _uow.ConnectionAsync(ct);
        await StationScope.RequireShiftAsync(conn, _uow, shiftId, ct);
        try
        {
            await conn.ExecuteAsync(new CommandDefinition(
                "SELECT fn_set_channel_cutoff(@shift, @channel, @txn, @amount, @actor)",
                new { shift = shiftId, channel = channelId, txn = req.LastTxnRef, amount = req.LastTxnAmount, actor = _user.StaffId },
                transaction: _uow.Transaction, cancellationToken: ct));
        }
        catch (PostgresException ex) { throw PostgresErrors.Translate(ex); }
    }

    private void Require(string permission, bool alsoReport = false)
    {
        if (!_user.IsAuthenticated)
            throw new DomainException("UNAUTHENTICATED", "Sign in to continue.", 401);
        if (_user.Can(permission) || (alsoReport && _user.Can("report.view")))
            return;
        throw new DomainException("FORBIDDEN",
            "The last transaction on a terminal or till is recorded by a supervisor or manager.", 403);
    }
}

public static class ChannelCutoffEndpoints
{
    public static void MapChannelCutoffs(this IEndpointRouteBuilder app)
    {
        var g = app.MapGroup("/api").RequireAuthorization();

        g.MapGet("/shifts/{shiftId:guid}/channel-cutoffs",
            async (Guid shiftId, ChannelCutoffService s, CancellationToken ct) =>
                Results.Ok(await s.ListAsync(shiftId, ct)));

        g.MapPut("/shifts/{shiftId:guid}/channel-cutoffs/{channelId:guid}",
            async (Guid shiftId, Guid channelId, SetChannelCutoff req, ChannelCutoffService s, CancellationToken ct) =>
            {
                await s.SetAsync(shiftId, channelId, req, ct);
                return Results.NoContent();
            });
    }
}
