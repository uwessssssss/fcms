'use client';
import { useSort } from '@/lib/useSort';
import { rowOpen } from '@/lib/rowOpen';
import DetailDrawer from '@/components/ui/DetailDrawer';
import { useQueryParam } from '@/lib/useQueryParam';
import { cur } from '@/lib/currency';
import { useCan } from '@/lib/useCan';
import { useStatement, field, num } from '@/lib/useStatement';
import { api, ApiError } from '@/lib/api';
import { downloadCsv } from '@/lib/csv';
import { useSites } from '@/lib/useSites';
import { businessToday, localDate } from '@/lib/dates';
import { FormProblem } from '@/components/ui/Issues';
import React, { useState, useCallback, useEffect } from 'react';
import Icon from '@/components/ui/AppIcon';
import Modal from '@/components/ui/Modal';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/context/AuthContext';

interface Expense {
  /** Carried from the statement so it can be approved from here. */
  expenseId?: string;
  id: string;
  date: string;
  category: string;
  description: string;
  amount: number;
  paymentMethod: 'cash' | 'mobile_money' | 'bank';
  approvedBy: string;
  receipt: string;
  site: string;
}

const CATEGORIES = ['Fuel Purchase', 'Maintenance', 'Cleaning', 'Utilities', 'Staff Welfare', 'Stationery', 'Security', 'Transport', 'Other'];

// Served by the statements registry: GET /api/statements/expenses
//
// This screen's content is a statement the server already produces --
// same query, same columns, same totals, already validated against the
// schema. Wiring it here rather than adding a fifth endpoint that would
// drift from the statement showing the same figures.
/**
 * Expenses come from the statements registry: GET /api/statements/expenses
 *
 * Same query, columns and totals as the Expenses statement, so this screen and
 * that statement cannot show different numbers for the same month -- which is
 * what a second endpoint would eventually have produced.
 */
function toExpense(r: Record<string, unknown>): Expense {
  const paid = field(r, 'paid_from').toUpperCase();
  return {
    id: field(r, 'date') + '-' + field(r, 'description').slice(0, 24),
    // The real id, carried by the statement so this row can be approved.
    expenseId: field(r, 'expense_id') || undefined,
    date: field(r, 'date'),
    category: field(r, 'category'),
    description: field(r, 'description'),
    amount: num(r, 'amount'),
    paymentMethod:
      paid.includes('TILL') || paid.includes('CASH')
        ? 'cash'
        : paid.includes('MOMO') || paid.includes('MOBILE')
          ? 'mobile_money'
          : 'bank',
    // The server records approval as a status, not a name. An unapproved
    // expense has nobody to name, and inventing one would be a lie on an
    // audit trail.
    approvedBy: field(r, 'status'),
    receipt: field(r, 'reference'),
    site: field(r, 'site'),
  };
}

const emptyForm: Omit<Expense, 'id'> = {
  date: businessToday(),
  category: 'Maintenance',
  description: '',
  amount: 0,
  paymentMethod: 'cash',
  approvedBy: '',
  receipt: '',
  site: '',
};

function fmt(n: number) {
  return n.toLocaleString('en-UG');
}

const pmLabel: Record<string, string> = { cash: 'Cash', mobile_money: 'Mobile Money', bank: 'Bank Transfer' };
const pmColor: Record<string, string> = { cash: 'var(--success)', mobile_money: 'var(--warning)', bank: 'var(--info)' };

export default function ExpensesContent() {
  const can = useCan();
  // A form's problem stays beside its save button until fixed (FormProblem).
  const [problems, setProblems] = useState<Record<string, string>>({});
  const flagProblem = (k: string, m: string) => setProblems((p) => ({ ...p, [k]: m }));
  const clearProblem = (k: string) => setProblems((p) => { if (!(k in p)) return p; const n = { ...p }; delete n[k]; return n; });
  const SITES = useSites();
  const { isSiteManager, assignedSite } = useAuth();
  // The period, read by the loader below: declared before it.
  const [filterDate, setFilterDate] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const {
    rows: liveExpenses,
    loading: loadingExpenses,
    error: expensesError,
    reload: reloadExpenses,
  } = useStatement<Expense>('expenses', toExpense, { from: filterDate || undefined, to: filterTo || undefined });

  // Local state so a newly recorded expense appears at once, seeded from the
  // server whenever the fetch returns.
  const [expenses, setExpenses] = useState<Expense[]>([]);
  useEffect(() => setExpenses(liveExpenses), [liveExpenses]);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [form, setForm] = useState<Omit<Expense, 'id'>>({
    ...emptyForm,
    site: (isSiteManager && assignedSite) ? assignedSite : emptyForm.site,
  });
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [filterSite, setFilterSite] = useState('all');
  const [filterCategory, setFilterCategory] = useState('all');
  // The period: this month unless chosen. One day used to be the only choice,
  // and only within this month, so last month could not be seen here at all.
  const { showToast } = useToast();

  // Site managers only see their own site's expenses
  const scopedExpenses = isSiteManager && assignedSite
    ? expenses.filter((e) => !e.site || e.site === assignedSite)   // the API scopes a station's rows; some carry no site (W1)
    : expenses;

  const filtered = scopedExpenses.filter((e) => {
    if (!isSiteManager && filterSite !== 'all' && e.site !== filterSite) return false;
    if (filterCategory !== 'all' && e.category !== filterCategory) return false;
    if (filterDate && e.date < filterDate) return false;
    if (filterTo && e.date > filterTo) return false;
    return true;
  });
  // Sorts by any column with a reader; a row opens its record.
  const sort = useSort(filtered, {
    Date: (e) => e.date, Site: (e) => e.site, Category: (e) => e.category, Description: (e) => e.description,
    Amount: (e) => e.amount, Payment: (e) => pmLabel[e.paymentMethod], 'Approved by': (e) => e.approvedBy,
  });
  const [openRow, setOpenRow] = useState<Expense | null>(null);
  // An expense a link asks for (?expense=, e.g. from a ledger line in the books).
  const askedExpense = useQueryParam('expense');
  // A link to an older record carries its date: start the period there.
  const askedFrom = useQueryParam('from');
  useEffect(() => { if (askedFrom) setFilterDate(askedFrom); }, [askedFrom]);
  useEffect(() => {
    if (!askedExpense) return;
    const hit = expenses.find((e) => e.id === askedExpense);
    if (hit) setOpenRow(hit);
  }, [askedExpense, expenses]);

  const totalAmount = filtered.reduce((s, e) => s + e.amount, 0);

  const openAdd = () => {
    setEditing(null);
    setForm({
      ...emptyForm,
      site: (isSiteManager && assignedSite) ? assignedSite : emptyForm.site,
    });
    setShowModal(true);
  };

  const openEdit = (exp: Expense) => {
    setEditing(exp);
    const { id, ...rest } = exp;
    setForm(rest);
    setShowModal(true);
  };

  /**
   * Record an expense. New entries only: a recorded expense is corrected by a
   * correcting entry, so the original stays on the trail an auditor reads.
   */
  /**
   * Approve an expense.
   *
   * A recorded expense is a claim; an approved one is a cost. Until somebody
   * with the authority signs it, it should not be reducing anybody's profit --
   * which is why recording and approving are two acts, by two people.
   */
  const approve = async (id?: string) => {
      clearProblem('p0');
    if (!id) {
      flagProblem('p0', 'This expense predates approval tracking'); return;
    }
    try {
      await api.post<unknown>(`/api/accounts/expenses/${id}/approve`, {});
      reloadExpenses();
      showToast('Expense approved', 'success');
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    }
  };

  const handleSave = useCallback(async () => {
      clearProblem('p1');
    if (!form.description.trim() || form.amount <= 0) {
      flagProblem('p1', 'Please fill in description and a valid amount'); return;
    }
    if (editing) {
      flagProblem('p1', 'A recorded expense is not edited — record a correcting entry instead'); return;
    }
    // The server's categories are a fixed list; the screen's are free text.
    // Nearest match, else OTHER -- never an invented category the enum refuses.
    const CATS = ['WAGES', 'POWER', 'WATER', 'SECURITY', 'REPAIRS', 'MAINTENANCE',
      'TRANSPORT', 'LICENCES', 'RENT', 'CONSUMABLES', 'BANK_CHARGES', 'OTHER'];
    const want = form.category.toUpperCase().replace(/[^A-Z]+/g, '_');
    const category = CATS.find((c) => want.includes(c) || (want.length > 3 && c.startsWith(want))) ?? 'OTHER';
    try {
      await api.post<{ id: string }>('/api/accounts/expenses', {
        businessDate: form.date,
        category,
        description: form.description.trim(),
        amount: form.amount,
        // Till cash spent is cash that will never reach the bank, which is why
        // the server keeps the pocket it came out of.
        paidFrom: form.paymentMethod === 'cash' ? 'TILL_CASH'
          : form.paymentMethod === 'mobile_money' ? 'MOBILE_MONEY' : 'BANK',
        reference: form.receipt || null,
        supplierId: null,
        receiptUrl: null,
      }, {
        // Derived from the expense itself, so a retried submission is the SAME
        // submission and is recorded once. A fresh uuid per attempt would make
        // the header present and the protection absent.
        submission: 'expense',
      });
      reloadExpenses();
      setShowModal(false);
      showToast(`Expense recorded under ${category.toLowerCase().replace('_', ' ')}`, 'success');
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    }
  }, [form, editing, showToast, reloadExpenses, clearProblem, flagProblem]);
  // Refused, with the reason. This used to change the screen and announce
  // success without reaching the server, so the change vanished on reload.
  const handleDelete = () => {
    showToast('An expense is part of the ledger - recorded once, never edited or deleted. A correction is a new entry, so the original stays on the trail.', 'error');
  };

  const handleExport = () => {
    const headers = ['Date', 'Site', 'Category', 'Description', `Amount (${cur()})`, 'Payment method', 'Approved by', 'Receipt'];
    const rows = filtered.map((e) => [e.date, e.site, e.category, e.description, e.amount, pmLabel[e.paymentMethod], e.approvedBy, e.receipt]);
    // Quoted cells: a location like "Kiboga town, Hoima Rd" shifted every
    // column after it when cells were joined with bare commas. (W7)
    downloadCsv(`expenses-${localDate()}.csv`, headers.map(String), rows);
    showToast('Expenses exported', 'success');
  };

  return (
    <div className="space-y-6 fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Expenses</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--muted-foreground)' }}>
            Track and manage all forecourt operational expenses
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={handleExport} className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border transition-colors hover:bg-muted" style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}>
            <Icon name="ArrowDownTrayIcon" size={15} />Export
          </button>
          {can('banking.record') && (
            <button onClick={openAdd} className="btn-primary flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors">
              <Icon name="PlusIcon" size={15} />Add expense
            </button>
          )}
        </div>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Total expenses', value: `${cur()} ${fmt(totalAmount)}`, icon: 'BanknotesIcon', color: 'var(--danger)' },
          { label: 'Today', value: `${cur()} ${fmt(filtered.filter(e => e.date === businessToday()).reduce((s,e)=>s+e.amount,0))}`, icon: 'CalendarDaysIcon', color: 'var(--primary)' },
          { label: 'Cash paid', value: `${cur()} ${fmt(filtered.filter(e=>e.paymentMethod==='cash').reduce((s,e)=>s+e.amount,0))}`, icon: 'BanknotesIcon', color: 'var(--success)' },
          { label: 'Mobile money', value: `${cur()} ${fmt(filtered.filter(e=>e.paymentMethod==='mobile_money').reduce((s,e)=>s+e.amount,0))}`, icon: 'DevicePhoneMobileIcon', color: 'var(--warning)' },
        ].map((c) => (
          <div key={c.label} className="rounded-xl p-4 border" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2 mb-2">
              <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ backgroundColor: `color-mix(in srgb, ${c.color} 13%, transparent)` }}>
                <Icon name={c.icon as Parameters<typeof Icon>[0]['name']} size={16} style={{ color: c.color } as React.CSSProperties} />
              </div>
              <span className="text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>{c.label}</span>
            </div>
            <p className="text-base font-bold font-mono-nums text-foreground">{c.value}</p>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 items-center">
        {/* Site filter — head office only */}
        {!isSiteManager ? (
          <select value={filterSite} onChange={e => setFilterSite(e.target.value)} className="input-field py-1.5 px-3 text-xs">
            <option value="all">All sites</option>
            {SITES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        ) : (
          <span className="px-3 py-1.5 rounded-lg text-xs font-semibold" style={{ background: 'color-mix(in srgb, var(--info-light) 10%, transparent)', color: 'var(--info-light)', border: '1px solid color-mix(in srgb, var(--info-light) 20%, transparent)' }}>
            📍 {assignedSite}
          </span>
        )}
        <select value={filterCategory} onChange={e => setFilterCategory(e.target.value)} className="input-field py-1.5 px-3 text-xs">
          <option value="all">All categories</option>
          {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>From</span>
        <input type="date" aria-label="From" value={filterDate} onChange={e => setFilterDate(e.target.value)} className="input-field py-1.5 px-3 text-xs" />
        <span className="text-xs" style={{ color: 'var(--muted-foreground)' }}>To</span>
        <input type="date" aria-label="To" value={filterTo} onChange={e => setFilterTo(e.target.value)} className="input-field py-1.5 px-3 text-xs" />
        {(filterSite !== 'all' || filterCategory !== 'all' || filterDate || filterTo) && (
          <button onClick={() => { setFilterSite('all'); setFilterCategory('all'); setFilterDate(''); setFilterTo(''); }} className="text-xs px-3 py-1.5 rounded-lg border" style={{ borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}>
            Clear filters
          </button>
        )}
        <span className="ml-auto text-xs font-medium" style={{ color: 'var(--muted-foreground)' }}>{filtered.length} records</span>
      </div>

      {/* Table */}
      <div className="rounded-xl border overflow-hidden" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
        <div className="overflow-x-auto">
          <FormProblem msg={problems.p0} />
          <table className="w-full text-sm">
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)', backgroundColor: 'var(--muted)' }}>
                {['Date', 'Site', 'Category', 'Description', 'Amount', 'Payment', 'Approved by', 'Receipt', 'Actions'].map(h => sort.th(h, "px-4 py-3 text-left text-xs font-semibold", { color: 'var(--muted-foreground)' }))}
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr><td colSpan={10} className="px-4 py-8 text-center text-sm" style={{ color: 'var(--muted-foreground)' }}>No expenses found</td></tr>
              ) : sort.sorted.map((exp, i) => (
                <tr key={exp.id} {...rowOpen(() => setOpenRow(exp), `Open ${exp.description || exp.category}`)} style={{ borderBottom: i < filtered.length - 1 ? '1px solid var(--border)' : 'none' }} className="hover:bg-muted/30 transition-colors">
                  <td className="px-4 py-3 text-xs text-foreground whitespace-nowrap">{exp.date}</td>
                  <td className="px-4 py-3 text-xs text-foreground">{exp.site}</td>
                  <td className="px-4 py-3">
                    <span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: 'var(--muted)', color: 'var(--foreground)' }}>{exp.category}</span>
                  </td>
                  <td className="px-4 py-3 text-xs text-foreground max-w-[280px] whitespace-normal break-words" title={exp.description}>{exp.description}</td>
                  <td className="px-4 py-3 font-mono-nums text-xs font-semibold text-foreground">{cur()} {fmt(exp.amount)}</td>
                  <td className="px-4 py-3">
                    <span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: `color-mix(in srgb, ${pmColor[exp.paymentMethod]} 13%, transparent)`, color: pmColor[exp.paymentMethod] }}>{pmLabel[exp.paymentMethod]}</span>
                  </td>
                  <td className="px-4 py-3 text-xs text-foreground">{exp.approvedBy}</td>
                  <td className="px-4 py-3 text-xs font-mono-nums" style={{ color: 'var(--muted-foreground)' }}>{exp.receipt}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      {!exp.approvedBy && (
                        <button
                          onClick={() => approve(exp.expenseId)}
                          title="Approve this expense"
                          className="px-2 py-1 mr-1 rounded-lg text-xs font-semibold"
                          style={{ background: 'color-mix(in srgb, var(--success) 12%, transparent)', color: 'var(--success)' }}
                        >
                          Approve
                        </button>
                      )}
                      {can('banking.record') && (<button onClick={() => openEdit(exp)} className="p-1.5 rounded-lg hover:bg-muted transition-colors" title="Edit">
                        <Icon name="PencilSquareIcon" size={14} style={{ color: 'var(--primary)' } as React.CSSProperties} />
                      </button>)}
                      {can('banking.record') && (<button onClick={() => setDeleteTarget(exp.id)} className="p-1.5 rounded-lg hover:bg-muted transition-colors" title="Delete">
                        <Icon name="TrashIcon" size={14} style={{ color: 'var(--danger)' } as React.CSSProperties} />
                      </button>)}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
            {filtered.length > 0 && (
              <tfoot>
                <tr style={{ borderTop: '2px solid var(--border)', backgroundColor: 'var(--muted)' }}>
                  <td colSpan={5} className="px-4 py-3 text-xs font-bold text-foreground">TOTAL ({filtered.length} expenses)</td>
                  <td className="px-4 py-3 font-mono-nums text-sm font-bold" style={{ color: 'var(--danger)' }}>{cur()} {fmt(totalAmount)}</td>
                  <td colSpan={4} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Add/Edit Modal */}
      <Modal isOpen={showModal} onClose={() => setShowModal(false)} title={editing ? 'Edit expense' : 'Record expense'} size="md">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted-foreground)' }}>Date</label>
              <input aria-label="Date" type="date" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} className="input-field w-full text-sm" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted-foreground)' }}>Site</label>
              {isSiteManager && assignedSite ? (
                <div className="input-field w-full text-sm font-semibold py-2 px-3 rounded-lg" style={{ color: 'var(--info-light)', background: 'color-mix(in srgb, var(--info-light) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--info-light) 20%, transparent)' }}>
                  {assignedSite}
                </div>
              ) : (
                <select value={form.site} onChange={e => setForm(f => ({ ...f, site: e.target.value }))} className="input-field w-full text-sm">
                  {SITES.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted-foreground)' }}>Category</label>
              <select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))} className="input-field w-full text-sm">
                {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted-foreground)' }}>Description</label>
            <input type="text" value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} className="input-field w-full text-sm" placeholder="Describe the expense..." />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted-foreground)' }}>Amount ({cur()})</label>
              <input type="number" value={form.amount || ''} onChange={e => setForm(f => ({ ...f, amount: Number(e.target.value) }))} className="input-field w-full text-sm" placeholder="0" min="0" />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted-foreground)' }}>Payment method</label>
              <select value={form.paymentMethod} onChange={e => setForm(f => ({ ...f, paymentMethod: e.target.value as Expense['paymentMethod'] }))} className="input-field w-full text-sm">
                <option value="cash">Cash</option>
                <option value="mobile_money">Mobile money</option>
                <option value="bank">Bank transfer</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted-foreground)' }}>Approved by</label>
              <input type="text" value={form.approvedBy} onChange={e => setForm(f => ({ ...f, approvedBy: e.target.value }))} className="input-field w-full text-sm" placeholder="Manager name" />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--muted-foreground)' }}>Receipt No.</label>
              <input type="text" value={form.receipt} onChange={e => setForm(f => ({ ...f, receipt: e.target.value }))} className="input-field w-full text-sm" placeholder="RCP-XXX" />
            </div>
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <button onClick={() => setShowModal(false)} className="px-4 py-2 rounded-lg text-sm border" style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}>Cancel</button>
            <FormProblem msg={problems.p1} />
            <button onClick={handleSave} className="btn-primary px-4 py-2 rounded-lg text-sm font-medium">
              {editing ? 'Update expense' : 'Save expense'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Delete confirm */}
      <Modal isOpen={!!deleteTarget} onClose={() => setDeleteTarget(null)} title="Delete expense" size="sm">
        <p className="text-sm mb-4" style={{ color: 'var(--muted-foreground)' }}>Are you sure you want to delete this expense? This action cannot be undone.</p>
        <div className="flex justify-end gap-3">
          <button onClick={() => setDeleteTarget(null)} className="px-4 py-2 rounded-lg text-sm border" style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}>Cancel</button>
          <button onClick={handleDelete} className="btn-danger px-4 py-2 rounded-lg text-sm font-medium">Delete</button>
        </div>
      </Modal>
      {openRow && (
        <DetailDrawer title={String(openRow.description || openRow.category)} onClose={() => setOpenRow(null)}
          fields={[
            ['Date', openRow.date], ['Site', openRow.site], ['Category', openRow.category],
            ['What for', openRow.description], ['Amount', `${cur()} ${Number(openRow.amount).toLocaleString()}`],
            ['Paid by', pmLabel[openRow.paymentMethod]], ['Approved by', openRow.approvedBy], ['Receipt', openRow.receipt],
          ]} />
      )}
    </div>
  );
}
