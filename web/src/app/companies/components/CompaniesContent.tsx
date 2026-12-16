'use client';

import { FormProblem } from '@/components/ui/Issues';
import React, { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import type { CompanyRow, CompanySwitched, FirstPassword } from '@/types/api';
import { useToast } from '@/components/ui/Toast';
import Modal from '@/components/ui/Modal';
import StatusBadge from '@/components/ui/StatusBadge';
import { dateOnly } from '@/lib/format';

/**
 * Companies, for the system administrator.
 *
 * This is the only screen above a company rather than inside one, and it is
 * the first thing that happens when a dealer signs up: a company exists, a
 * head office exists, and only then can anybody be appointed to anything.
 *
 * THE HEAD OFFICE IS PART OF THE SAME FORM, not a second step. A company
 * without one has nobody who may appoint its managers, so it cannot be
 * staffed -- and a setup wizard that lets you create something unusable has
 * only moved the error somewhere less helpful.
 */

interface CompanyForm {
  name: string;
  legalName: string;
  registrationNo: string;
  taxId: string;
  countryCode: string;
  baseCurrency: string;
  timezone: string;
  headOfficeName: string;
  headOfficeAddress: string;
  /** The first person in the company. Required -- see CreateCompany. */
  headOfficeEmployeeNo: string;
  headOfficeManagerName: string;
  headOfficePhone: string;
}

const EMPTY: CompanyForm = {
  name: '',
  legalName: '',
  registrationNo: '',
  taxId: '',
  countryCode: 'UG',
  baseCurrency: 'UGX',
  timezone: 'Africa/Kampala',
  headOfficeName: '',
  headOfficeEmployeeNo: '',
  headOfficeManagerName: '',
  headOfficePhone: '',
  headOfficeAddress: '',
};

// The countries FCMS is set up for (the server and the database allow the
// same), each with the currency its companies keep books in by default.
const COUNTRIES = [
  { code: 'UG', name: 'Uganda', currency: 'UGX', tz: 'Africa/Kampala' },
  { code: 'KE', name: 'Kenya', currency: 'KES', tz: 'Africa/Nairobi' },
  { code: 'TZ', name: 'Tanzania', currency: 'TZS', tz: 'Africa/Dar_es_Salaam' },
  { code: 'RW', name: 'Rwanda', currency: 'RWF', tz: 'Africa/Kigali' },
  { code: 'BI', name: 'Burundi', currency: 'BIF', tz: 'Africa/Bujumbura' },
  { code: 'SS', name: 'South Sudan', currency: 'SSP', tz: 'Africa/Juba' },
  { code: 'CD', name: 'DR Congo', currency: 'CDF', tz: 'Africa/Lubumbashi' },
];

// What a company may keep its books in: the countries' own, and US dollars,
// in which fuel is often priced in South Sudan and the DRC.
const CURRENCIES = [
  { code: 'UGX', name: 'Uganda shilling' },
  { code: 'KES', name: 'Kenya shilling' },
  { code: 'TZS', name: 'Tanzania shilling' },
  { code: 'RWF', name: 'Rwanda franc' },
  { code: 'BIF', name: 'Burundi franc' },
  { code: 'SSP', name: 'South Sudanese pound' },
  { code: 'CDF', name: 'Congolese franc' },
  { code: 'USD', name: 'US dollar' },
];

function fmt(n: number): string {
  return n.toLocaleString();
}

export default function CompaniesContent() {
  // A form's problem stays beside its save button until fixed (FormProblem).
  const [problems, setProblems] = useState<Record<string, string>>({});
  const flagProblem = (k: string, m: string) => setProblems((p) => ({ ...p, [k]: m }));
  const clearProblem = (k: string) => setProblems((p) => { if (!(k in p)) return p; const n = { ...p }; delete n[k]; return n; });
  const { showToast } = useToast();

  const [companies, setCompanies] = useState<CompanyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<CompanyForm>(EMPTY);

  const load = useCallback(() => {
    setLoading(true);
    void api
      .get<CompanyRow[]>('/api/v1/organisation/companies')
      .then((rows) => {
        setCompanies(rows);
        setLoadError(null);
      })
      .catch((e) => setLoadError((e as ApiError).message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  // ── ADD A SITE ──
  //
  // A company is created with a head office, which trades nothing. Until it
  // has a STATION or a DEPOT it has no pumps, no shifts and no takings -- the
  // company exists and can do nothing. This was the missing step.
  const [siteFor, setSiteFor] = useState<CompanyRow | null>(null);
  // (1020) What the client's head office needs to get in, shown once.
  const [firstPw, setFirstPw] = useState<{ company: string; employeeNo: string; fullName: string; signInCode: string; password: string } | null>(null);
  // (1040) Switching a company off: its sessions end, nobody signs in, its
  // records stay. A reason is asked for and kept.
  // (1090) A company into a group read together, or out of one.
  const [groupFor, setGroupFor] = useState<CompanyRow | null>(null);
  const [groupForm, setGroupForm] = useState({ name: '', currency: 'USD' });
  const [groupProblem, setGroupProblem] = useState('');
  const [savingGroup, setSavingGroup] = useState(false);
  const groups = Array.from(new Map(companies.filter((c) => c.groupName).map((c) => [c.groupName as string, c.groupCurrency as string])));
  const saveGroup = async (c: CompanyRow, name: string | null) => {
    setSavingGroup(true); setGroupProblem('');
    try {
      await api.post(`/api/v1/organisation/companies/${c.id}/group`, { groupName: name, reportingCurrency: name ? groupForm.currency : null });
      showToast(name ? `${c.name} is read in ${name}` : `${c.name} is out of its group`, 'success');
      setGroupFor(null);
      load();
    } catch (e) {
      setGroupProblem((e as ApiError).message);
    } finally {
      setSavingGroup(false);
    }
  };
  const [switchOff, setSwitchOff] = useState<CompanyRow | null>(null);
  const [offReason, setOffReason] = useState('');
  const [switching, setSwitching] = useState(false);
  const setActive = async (c: CompanyRow, on: boolean) => {
    setSwitching(true);
    try {
      const r = on
        ? await api.post<CompanySwitched>(`/api/v1/organisation/companies/${c.id}/switch-on`, {})
        : await api.post<CompanySwitched>(`/api/v1/organisation/companies/${c.id}/switch-off`, { reason: offReason });
      showToast(on ? `${r.name} is on again` : `${r.name} switched off; ${r.sessionsEnded} session(s) ended`, 'success');
      setSwitchOff(null); setOffReason('');
      await load();
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    } finally {
      setSwitching(false);
    }
  };
  const giveFirstPassword = async (c: CompanyRow) => {
    try {
      const r = await api.post<FirstPassword>(
        `/api/v1/organisation/companies/${c.id}/first-password`, {});
      setFirstPw({ company: c.name, ...r });
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    }
  };
  const [siteForm, setSiteForm] = useState({
    code: '', name: '', kind: 'STATION', address: '', dayStartsAt: '06:00', revenueTarget: '',
  });
  const [savingSite, setSavingSite] = useState(false);

  const saveSite = async () => {
      clearProblem('p0');
    if (!siteFor) return;
    if (!siteForm.code.trim() || !siteForm.name.trim()) {
      flagProblem('p0', 'A site needs a code and a name'); return;
    }
    setSavingSite(true);
    try {
      await api.post<{ siteId: string }>('/api/v1/organisation/sites', {
        companyId: siteFor.id,
        code: siteForm.code.trim().toUpperCase(),
        name: siteForm.name.trim(),
        kind: siteForm.kind,
        address: siteForm.address.trim() || null,
        // The company's own zone, not the browser's: which day a shift belongs
        // to is decided where the fuel is sold. It was Kampala for every company.
        timezone: siteFor.timezone,
        // When the trading day starts. A station running a night shift needs
        // this, or the night's takings land on the wrong date.
        dayStartsAt: `${siteForm.dayStartsAt}:00`,
        revenueTarget: siteForm.revenueTarget ? Number(siteForm.revenueTarget) : null,
      }, { idempotencyKey: `site-${siteFor.id}-${siteForm.code.trim().toUpperCase()}` });
      setSiteFor(null);
      setSiteForm({ code: '', name: '', kind: 'STATION', address: '', dayStartsAt: '06:00', revenueTarget: '' });
      await load();
      showToast(`${siteForm.name.trim()} added — it needs two managers before it can approve its own shifts`, 'success');
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    } finally {
      setSavingSite(false);
    }
  };

  const save = useCallback(async () => {
      clearProblem('p1');
    if (!form.name.trim()) {
      flagProblem('p1', 'A company needs a name'); return;
    }
    if (!form.headOfficeEmployeeNo.trim() || !form.headOfficeManagerName.trim()) {
      flagProblem('p1', 'Name the person who will run this company — nobody can be added to it afterwards'); return;
    }
    if (!form.headOfficeName.trim()) {
      showToast(
        'A company is created with its head office — without one there is nobody who may appoint its managers',
        'error',
      );
      return;
    }

    setSaving(true);
    try {
      await api.post<CompanyRow>('/api/v1/organisation/companies', {
        name: form.name.trim(),
        legalName: form.legalName.trim() || null,
        registrationNo: form.registrationNo.trim() || null,
        taxId: form.taxId.trim() || null,
        countryCode: form.countryCode,
        baseCurrency: form.baseCurrency,
        timezone: form.timezone,
        headOfficeName: form.headOfficeName.trim(),
        headOfficeEmployeeNo: form.headOfficeEmployeeNo.trim().toUpperCase(),
        headOfficeManagerName: form.headOfficeManagerName.trim(),
        headOfficePhone: form.headOfficePhone.trim() || null,
        headOfficeAddress: form.headOfficeAddress.trim() || null,
      }, { idempotencyKey: `company-${form.name.trim().toLowerCase()}-${form.headOfficeEmployeeNo.trim().toUpperCase()}` });

      showToast(`${form.name.trim()} created. Next: give its head office a first password from its card`, 'success');
      setShowModal(false);
      setForm(EMPTY);
      load();
    } catch (e) {
      showToast((e as ApiError).message, 'error');
    } finally {
      setSaving(false);
    }
  }, [form, showToast, load, clearProblem, flagProblem]);

  /** Picking a country fills in what follows from it, still editable. */
  const pickCountry = (code: string) => {
    const c = COUNTRIES.find((x) => x.code === code);
    setForm((f) => ({
      ...f,
      countryCode: code,
      baseCurrency: c?.currency ?? f.baseCurrency,
      timezone: c?.tz ?? f.timezone,
    }));
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="max-w-md mx-auto mt-16 text-center">
        <p className="text-sm font-semibold" style={{ color: 'var(--destructive)' }}>
          Could not load companies
        </p>
        <p className="text-sm mt-2" style={{ color: 'var(--muted-foreground)' }}>
          {loadError}
        </p>
        <p className="text-xs mt-3" style={{ color: 'var(--muted-foreground)' }}>
          This screen is for system administrators. A 403 here means the account
          you are signed in as runs a company rather than the platform.
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Companies</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--muted-foreground)' }}>
            Every dealer on the platform. Each owns its sites and its books.
          </p>
        </div>
        <button className="btn-primary" onClick={() => setShowModal(true)}>
          + New company
        </button>
      </div>

      {companies.length === 0 ? (
        <div
          className="rounded-xl px-6 py-12 text-center"
          style={{ border: '1px dashed var(--border)' }}
        >
          <p className="text-sm font-semibold">No companies yet</p>
          <p className="text-sm mt-1" style={{ color: 'var(--muted-foreground)' }}>
            Create one, and it comes with the head office that will appoint its
            managers.
          </p>
        </div>
      ) : (
        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))' }}>
          {companies.map((c) => (
            <div
              key={c.id}
              className="rounded-xl p-5"
              style={{
                background: 'var(--card)',
                border: '1px solid var(--border)',
              }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-semibold truncate">{c.name}</p>
                  {c.legalName && (
                    <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--muted-foreground)' }}>
                      {c.legalName}
                    </p>
                  )}
                </div>
                <StatusBadge status={c.isActive ? 'active' : 'idle'} size="sm" />
              </div>

              <div className="grid grid-cols-2 gap-3 mt-4">
                <div>
                  <p className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                    Sites
                  </p>
                  <p className="text-lg font-bold mt-0.5">{fmt(c.siteCount)}</p>
                </div>
                <div>
                  <p className="text-[11px]" style={{ color: 'var(--muted-foreground)' }}>
                    People
                  </p>
                  <p className="text-lg font-bold mt-0.5">{fmt(c.staffCount)}</p>
                </div>
              </div>

              <div className="mt-4 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
                {/* (1020) Given to the client: on a server with several
                    companies, their people type it at sign-in. */}
                {!c.isActive && (
                  <p className="text-xs mb-1 font-semibold" style={{ color: 'var(--danger)' }} data-switched-off>
                    Switched off{c.deactivatedAt ? ` ${dateOnly(c.deactivatedAt)}` : ''}{c.deactivationReason ? `: ${c.deactivationReason}` : ''}. Nobody can sign in; its records are kept.
                  </p>
                )}
                <p className="text-xs mb-1" style={{ color: 'var(--muted-foreground)' }} data-sign-in-code={c.signInCode}>
                  Sign-in code: <span className="font-mono-nums font-semibold" style={{ color: 'var(--foreground)' }}>{c.signInCode}</span>
                </p>
                {c.headOfficeName ? (
                  <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                    Head office: <span style={{ color: 'var(--foreground)' }}>{c.headOfficeName}</span>
                  </p>
                ) : (
                  // Should be impossible -- a company is created with one. If
                  // it ever shows, something wrote to the database directly and
                  // that company cannot appoint anybody.
                  <p className="text-xs font-semibold" style={{ color: 'var(--destructive)' }}>
                    No head office. This company cannot appoint managers.
                  </p>
                )}
                <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
                  {c.countryCode} · {c.baseCurrency}
                  {c.registrationNo ? ` · ${c.registrationNo}` : ''}
                </p>
                <p className="text-xs mt-1" style={{ color: 'var(--muted-foreground)' }} data-company-group={c.groupName ?? ''}>
                  {c.groupName
                    ? <>Group: <span style={{ color: 'var(--foreground)' }}>{c.groupName}</span>, read in {c.groupCurrency}</>
                    : 'Not in a group'}
                </p>
                {c.siteCount === 0 && (
                  <p className="text-xs mt-2 font-semibold" style={{ color: 'var(--warning)' }}>
                    No trading site yet — this company cannot sell anything.
                  </p>
                )}
                <button
                  onClick={() => setSiteFor(c)}
                  className="mt-3 w-full py-2 rounded-lg text-xs font-semibold"
                  style={{ background: 'color-mix(in srgb, var(--primary) 12%, transparent)', color: 'var(--primary)' }}
                >
                  Add a station or depot
                </button>
                <button
                  onClick={() => { setGroupProblem(''); setGroupForm({ name: c.groupName ?? '', currency: c.groupCurrency ?? 'USD' }); setGroupFor(c); }}
                  data-company-group-open
                  className="mt-2 w-full py-2 rounded-lg text-xs font-semibold border"
                  style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
                >
                  {c.groupName ? 'Change its group' : 'Put in a group'}
                </button>
                <button
                  onClick={() => void giveFirstPassword(c)}
                  data-first-password
                  className="mt-2 w-full py-2 rounded-lg text-xs font-semibold border"
                  style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
                >
                  Give head office a first password
                </button>
                {!c.isYours && (c.isActive ? (
                  <button onClick={() => { setOffReason(''); setSwitchOff(c); }} data-switch-off
                          className="mt-2 w-full py-2 rounded-lg text-xs font-semibold"
                          style={{ background: 'color-mix(in srgb, var(--danger) 10%, transparent)', color: 'var(--danger)' }}>
                    Switch off
                  </button>
                ) : (
                  <button onClick={() => void setActive(c, true)} disabled={switching} data-switch-on
                          className="mt-2 w-full py-2 rounded-lg text-xs font-semibold border"
                          style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}>
                    Switch on again
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal isOpen={!!groupFor} onClose={() => setGroupFor(null)} title="Group" size="sm">
        {groupFor && (() => {
          const existing = groups.find(([n]) => n.toLowerCase() === groupForm.name.trim().toLowerCase());
          return (
            <div className="space-y-3" data-company-group-dialog>
              <p className="text-sm text-foreground">{groupFor.name}</p>
              <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
                Companies in one group are read together on its Group view by their head office and auditors: each in its
                own currency, converted at the rates head office enters each month. Each keeps its own books.
              </p>
              <label className="block text-xs" style={{ color: 'var(--muted-foreground)' }}>
                Group name
                <input className="input-field w-full text-sm mt-1" list="company-groups" value={groupForm.name}
                       placeholder="e.g. Astro Group" onChange={(e) => setGroupForm({ ...groupForm, name: e.target.value })} />
                <datalist id="company-groups">{groups.map(([n]) => <option key={n} value={n} />)}</datalist>
              </label>
              {existing ? (
                <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>{existing[0]} reports in {existing[1]}.</p>
              ) : (
                <label className="block text-xs" style={{ color: 'var(--muted-foreground)' }}>
                  A new group: it reports in
                  <select className="input-field w-full text-sm mt-1" value={groupForm.currency}
                          onChange={(e) => setGroupForm({ ...groupForm, currency: e.target.value })}>
                    {['USD', 'UGX', 'KES', 'TZS', 'RWF', 'BIF', 'SSP', 'CDF'].map((cc) => <option key={cc} value={cc}>{cc}</option>)}
                  </select>
                </label>
              )}
              <FormProblem msg={groupProblem} />
              <div className="flex justify-between gap-2">
                {groupFor.groupName ? (
                  <button type="button" className="px-3 py-2 rounded-lg text-sm border" disabled={savingGroup}
                          style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
                          onClick={() => void saveGroup(groupFor, null)}>Take out of {groupFor.groupName}</button>
                ) : <span />}
                <button type="button" className="btn-primary px-3 py-2 rounded-lg text-sm font-semibold disabled:opacity-40"
                        disabled={savingGroup || groupForm.name.trim().length < 2}
                        onClick={() => void saveGroup(groupFor, groupForm.name.trim())}>
                  {savingGroup ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          );
        })()}
      </Modal>

      <Modal isOpen={!!switchOff} onClose={() => setSwitchOff(null)} title="Switch off a company" size="sm">
        {switchOff && (
          <div className="space-y-3" data-switch-off-dialog>
            <p className="text-sm text-foreground">{switchOff.name}</p>
            <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
              Everyone signed in is signed out now, and nobody can sign in until it is switched on again.
              Every record is kept. To give the client their records, run deploy/export-company.sh first.
            </p>
            <textarea aria-label="Why it is being switched off" className="input-field w-full text-sm" rows={2}
                      placeholder="Why, e.g. the agreement ended" value={offReason} onChange={(e) => setOffReason(e.target.value)} />
            <div className="flex justify-end gap-2">
              <button type="button" className="px-3 py-2 rounded-lg text-sm border" style={{ borderColor: 'var(--border)', color: 'var(--foreground)' }}
                      onClick={() => setSwitchOff(null)}>Keep it on</button>
              <button type="button" disabled={switching || offReason.trim().length < 3}
                      className="px-3 py-2 rounded-lg text-sm font-semibold disabled:opacity-40"
                      style={{ background: 'color-mix(in srgb, var(--danger) 12%, transparent)', color: 'var(--danger)' }}
                      onClick={() => void setActive(switchOff, false)}>Switch off</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal isOpen={!!firstPw} onClose={() => setFirstPw(null)} title="Head office sign-in" size="sm">
        {firstPw && (
          <div className="space-y-3" data-first-password-shown>
            <p className="text-sm text-foreground">{firstPw.company}: {firstPw.fullName}</p>
            <dl className="text-sm grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt style={{ color: 'var(--muted-foreground)' }}>Company code</dt><dd className="font-mono-nums font-semibold text-foreground">{firstPw.signInCode}</dd>
              <dt style={{ color: 'var(--muted-foreground)' }}>Employee number</dt><dd className="font-mono-nums font-semibold text-foreground">{firstPw.employeeNo}</dd>
              <dt style={{ color: 'var(--muted-foreground)' }}>Password</dt><dd className="font-mono-nums font-semibold text-foreground select-all">{firstPw.password}</dd>
            </dl>
            <p className="text-xs" style={{ color: 'var(--muted-foreground)' }}>
              Shown once: FCMS keeps only a scrambled copy. Hand these over in person or read them out.
              They choose their own password at first sign-in, then add their own people on the Users screen.
              The company code is asked for only while this server holds more than one company.
            </p>
            <div className="flex justify-end">
              <button type="button" className="btn-primary px-3 py-2 rounded-lg text-sm font-semibold" onClick={() => setFirstPw(null)}>Done</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        isOpen={siteFor !== null}
        onClose={() => setSiteFor(null)}
        title="Add a site"
        subtitle={siteFor ? `A station or depot for ${siteFor.name}. The head office trades nothing itself.` : ''}
        size="lg"
        footer={
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setSiteFor(null)}>
              Cancel
            </button>
            <FormProblem msg={problems.p0} />
            <button className="btn-primary" onClick={saveSite} disabled={savingSite}>
              {savingSite ? 'Adding…' : 'Add site'}
            </button>
          </div>
        }
      >
        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))' }}>
          <label className="block">
            <span className="block text-sm font-medium mb-1.5">Code</span>
            <input className="input-field w-full" placeholder="KIB02" value={siteForm.code}
                   onChange={(e) => setSiteForm((f) => ({ ...f, code: e.target.value }))} />
          </label>
          <label className="block">
            <span className="block text-sm font-medium mb-1.5">Kind</span>
            <select className="input-field w-full" value={siteForm.kind}
                    onChange={(e) => setSiteForm((f) => ({ ...f, kind: e.target.value }))}>
              <option value="STATION">Station — pumps and nozzles</option>
              <option value="DEPOT">Depot — bulk loads out</option>
            </select>
          </label>
          <label className="block">
            <span className="block text-sm font-medium mb-1.5">Name</span>
            <input className="input-field w-full" placeholder="Kiboga Road Service Station" value={siteForm.name}
                   onChange={(e) => setSiteForm((f) => ({ ...f, name: e.target.value }))} />
          </label>
          <label className="block">
            <span className="block text-sm font-medium mb-1.5">Address</span>
            <input className="input-field w-full" value={siteForm.address}
                   onChange={(e) => setSiteForm((f) => ({ ...f, address: e.target.value }))} />
          </label>
          <label className="block">
            <span className="block text-sm font-medium mb-1.5">Trading day starts</span>
            <input type="time" className="input-field w-full" value={siteForm.dayStartsAt}
                   onChange={(e) => setSiteForm((f) => ({ ...f, dayStartsAt: e.target.value }))} />
          </label>
          <label className="block">
            <span className="block text-sm font-medium mb-1.5">Monthly revenue target</span>
            <input type="number" min={0} className="input-field w-full" value={siteForm.revenueTarget}
                   onChange={(e) => setSiteForm((f) => ({ ...f, revenueTarget: e.target.value }))} />
          </label>
        </div>
      </Modal>

      <Modal
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        title="New company"
        subtitle="Created together with its head office — a company without one has nobody who may appoint its managers."
        size="lg"
        footer={
          <div className="flex justify-end gap-2">
            <button className="btn-secondary" onClick={() => setShowModal(false)}>
              Cancel
            </button>
            <FormProblem msg={problems.p1} />
            <button className="btn-primary" onClick={save} disabled={saving}>
              {saving ? 'Creating…' : 'Create company'}
            </button>
          </div>
        }
      >
        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))' }}>
          <label className="block">
            <span className="block text-sm font-medium mb-1.5">Trading name</span>
            <input
              className="input-field"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Astro Investments"
            />
          </label>

          <label className="block">
            <span className="block text-sm font-medium mb-1.5">Registered name</span>
            <input
              className="input-field"
              value={form.legalName}
              onChange={(e) => setForm({ ...form, legalName: e.target.value })}
              placeholder="Astro Investments Limited"
            />
            <span className="block text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
              What appears on a statement an auditor reads.
            </span>
          </label>

          <label className="block">
            <span className="block text-sm font-medium mb-1.5">Registration number</span>
            <input
              className="input-field"
              value={form.registrationNo}
              onChange={(e) => setForm({ ...form, registrationNo: e.target.value })}
            />
          </label>

          <label className="block">
            <span className="block text-sm font-medium mb-1.5">Tax identification</span>
            <input
              className="input-field"
              value={form.taxId}
              onChange={(e) => setForm({ ...form, taxId: e.target.value })}
            />
          </label>

          <label className="block">
            <span className="block text-sm font-medium mb-1.5">Country</span>
            <select
              className="input-field"
              value={form.countryCode}
              onChange={(e) => pickCountry(e.target.value)}
            >
              {COUNTRIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
            <span className="block text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
              Sets the currency and the clock its sites keep.
            </span>
          </label>

          <label className="block">
            <span className="block text-sm font-medium mb-1.5">Currency</span>
            <select
              className="input-field"
              value={form.baseCurrency}
              onChange={(e) => setForm({ ...form, baseCurrency: e.target.value })}
            >
              {CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name} ({c.code})
                </option>
              ))}
            </select>
            <span className="block text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
              Every figure in this company is kept and shown in it.
            </span>
          </label>
        </div>

        <div
          className="mt-5 pt-5"
          style={{ borderTop: '1px solid var(--border)' }}
        >
          <p className="text-sm font-semibold">Head office</p>
          <p className="text-xs mt-1 mb-3" style={{ color: 'var(--muted-foreground)' }}>
            Not a trading site: no tanks, no pumps, no shifts. It exists so that
            &ldquo;who runs this company&rdquo; is a row rather than a convention.
          </p>

          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))' }}>
            <label className="block">
              <span className="block text-sm font-medium mb-1.5">Name</span>
              <input
                className="input-field"
                value={form.headOfficeName}
                onChange={(e) => setForm({ ...form, headOfficeName: e.target.value })}
                placeholder="Astro Head Office"
              />
            </label>

            <label className="block">
              <span className="block text-sm font-medium mb-1.5">Who runs it</span>
              <input
                className="input-field"
                value={form.headOfficeManagerName}
                onChange={(e) => setForm({ ...form, headOfficeManagerName: e.target.value })}
                placeholder="Full name"
              />
            </label>

            <label className="block">
              <span className="block text-sm font-medium mb-1.5">Their sign-in</span>
              <input
                className="input-field"
                value={form.headOfficeEmployeeNo}
                onChange={(e) => setForm({ ...form, headOfficeEmployeeNo: e.target.value })}
                placeholder="HO01"
              />
              <span className="block text-xs mt-1" style={{ color: 'var(--muted-foreground)' }}>
                An employee number, not an email. Their password is set separately.
              </span>
            </label>

            <label className="block">
              <span className="block text-sm font-medium mb-1.5">Their phone</span>
              <input
                className="input-field"
                value={form.headOfficePhone}
                onChange={(e) => setForm({ ...form, headOfficePhone: e.target.value })}
                placeholder="+256700000000"
              />
            </label>

            <label className="block">
              <span className="block text-sm font-medium mb-1.5">Address</span>
              <input
                className="input-field"
                value={form.headOfficeAddress}
                onChange={(e) => setForm({ ...form, headOfficeAddress: e.target.value })}
                placeholder="Plot 12, Kampala Road"
              />
            </label>
          </div>
        </div>
      </Modal>
    </div>
  );
}
