import { db } from './firebase-config.js';
import { isAdmin } from './auth.js?v=2';
import {
  collection, getDocs, addDoc, updateDoc, doc, getDoc, setDoc,
  query, orderBy, serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

let _entries  = [];
let _profile  = null;
let _loaded   = false;
let _programs = ['CHCI', 'HEMAP', 'HUD', 'JTBC'];
let _streams  = ['F2F', 'D&D'];

const PROGRAM_COLORS = {
  CHCI:  'background:#dbeafe;color:#1e40af',
  HEMAP: 'background:#ffedd5;color:#c2410c',
  HUD:   'background:#ede9fe;color:#6d28d9',
  JTBC:  'background:#ccfbf1;color:#0f766e',
  TMCRF: 'background:#ffe4e6;color:#be123c',
};

const PROGRAM_HEX = {
  CHCI: '#1e40af', HEMAP: '#c2410c', HUD: '#6d28d9', JTBC: '#0f766e', TMCRF: '#be123c',
};

function fmtMoney(n) {
  return '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function toMonthValue(s) {
  if (!s) return '';
  if (/^\d{4}-\d{2}$/.test(s)) return s;
  const d = new Date(s + ' 1');
  if (!isNaN(d.getTime())) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }
  return '';
}

function fmtBillingMonth(s) {
  if (!s) return '—';
  const v = toMonthValue(s);
  if (v) {
    const [y, m] = v.split('-');
    return new Date(+y, +m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }
  return s;
}

function fmtAdj(n) {
  if (n == null || n === 0) return '';
  const abs  = Math.abs(n);
  const sign = n < 0 ? '−' : '+';
  return sign + '$' + abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function statusPill(s) {
  const styles = {
    billed: 'background:#dbeafe;color:#1e40af',
    paid:   'background:#dcfce7;color:#15803d',
    void:   'background:#f1f5f9;color:#64748b',
  };
  const label = s === 'billed' ? 'Billed' : s === 'paid' ? 'Paid' : 'Void';
  return `<span style="display:inline-block;padding:0.15em 0.6em;border-radius:999px;font-size:0.72rem;font-weight:700;${styles[s] || ''}">${label}</span>`;
}

function programBadge(p) {
  const style = PROGRAM_COLORS[p] || 'background:#f1f5f9;color:#374151';
  return `<span style="display:inline-block;padding:0.15em 0.6em;border-radius:4px;font-size:0.72rem;font-weight:700;${style}">${p}</span>`;
}

function streamBadge(s) {
  if (!s) return '<span style="color:var(--text-muted);">—</span>';
  return `<span style="display:inline-block;padding:0.15em 0.55em;border-radius:4px;font-size:0.72rem;font-weight:700;background:#f1f5f9;color:#374151;">${s}</span>`;
}

// ── Init ──────────────────────────────────────────────────────────────────────

export async function initBillingRegister(user, profile) {
  _profile = profile;

  try {
    const cfgSnap = await getDoc(doc(db, 'billingConfig', 'default'));
    if (cfgSnap.exists()) {
      const cfg = cfgSnap.data();
      if (Array.isArray(cfg.programs) && cfg.programs.length) _programs = cfg.programs;
      if (Array.isArray(cfg.streams)  && cfg.streams.length)  _streams  = cfg.streams;
    }
  } catch (_) {}

  populateProgramDropdowns();

  document.getElementById('brAddBtn').addEventListener('click', () => {
    document.getElementById('brManualForm').style.display = 'block';
    document.getElementById('brAddBtn').style.display = 'none';
  });
  document.getElementById('brManualCancelBtn').addEventListener('click', () => {
    document.getElementById('brManualForm').style.display = 'none';
    document.getElementById('brAddBtn').style.display = '';
    document.getElementById('brManualMsg').textContent = '';
  });
  document.getElementById('brManualSaveBtn').addEventListener('click', saveManualEntry);
  document.getElementById('brRefreshBtn').addEventListener('click', () => load(true));
  document.getElementById('brProgramFilter').addEventListener('change', render);

  document.getElementById('brManageBtn').addEventListener('click', () => {
    document.getElementById('brManageSection').style.display = 'block';
    renderManageLists();
  });
  document.getElementById('brManageCloseBtn').addEventListener('click', () => {
    document.getElementById('brManageSection').style.display = 'none';
  });
  document.getElementById('brAddProgramBtn').addEventListener('click', () => addConfigItem('program'));
  document.getElementById('brAddStreamBtn').addEventListener('click',  () => addConfigItem('stream'));

  await load(false);
}

// ── Config ────────────────────────────────────────────────────────────────────

function populateProgramDropdowns() {
  const filter   = document.getElementById('brProgramFilter');
  const manual   = document.getElementById('brManualProgram');
  const streamEl = document.getElementById('brManualStream');

  filter.innerHTML = '<option value="">All Programs</option>'
    + _programs.map(p => `<option value="${p}">${p}</option>`).join('');

  manual.innerHTML = '<option value="">— Select —</option>'
    + _programs.map(p => `<option value="${p}">${p}</option>`).join('');

  streamEl.innerHTML = '<option value="">— None —</option>'
    + _streams.map(s => `<option value="${s}">${s}</option>`).join('');
}

function renderManageLists() {
  const progEl   = document.getElementById('brProgramList');
  const streamEl = document.getElementById('brStreamList');

  progEl.innerHTML = _programs.length
    ? _programs.map(p => `<div style="display:flex;justify-content:space-between;align-items:center;padding:0.2rem 0.1rem;">
        <span>${p}</span>
        <button class="btn btn-sm" data-remove-program="${p}" style="font-size:0.72rem;padding:0.1rem 0.4rem;background:none;border:1px solid var(--border);color:var(--text-muted);">✕</button>
      </div>`).join('')
    : '<span style="color:var(--text-muted);font-size:0.8125rem;">None</span>';

  streamEl.innerHTML = _streams.length
    ? _streams.map(s => `<div style="display:flex;justify-content:space-between;align-items:center;padding:0.2rem 0.1rem;">
        <span>${s}</span>
        <button class="btn btn-sm" data-remove-stream="${s}" style="font-size:0.72rem;padding:0.1rem 0.4rem;background:none;border:1px solid var(--border);color:var(--text-muted);">✕</button>
      </div>`).join('')
    : '<span style="color:var(--text-muted);font-size:0.8125rem;">None</span>';

  progEl.querySelectorAll('[data-remove-program]').forEach(btn => {
    btn.addEventListener('click', () => removeConfigItem('program', btn.dataset.removeProgram));
  });
  streamEl.querySelectorAll('[data-remove-stream]').forEach(btn => {
    btn.addEventListener('click', () => removeConfigItem('stream', btn.dataset.removeStream));
  });
}

async function addConfigItem(type) {
  const inputId = type === 'program' ? 'brNewProgram' : 'brNewStream';
  const val = document.getElementById(inputId).value.trim();
  if (!val) return;
  if (type === 'program' && !_programs.includes(val)) _programs.push(val);
  if (type === 'stream'  && !_streams.includes(val))  _streams.push(val);
  document.getElementById(inputId).value = '';
  await saveConfig();
  populateProgramDropdowns();
  renderManageLists();
}

async function removeConfigItem(type, val) {
  if (!confirm(`Remove "${val}" from ${type}s?`)) return;
  if (type === 'program') _programs = _programs.filter(p => p !== val);
  if (type === 'stream')  _streams  = _streams.filter(s => s !== val);
  await saveConfig();
  populateProgramDropdowns();
  renderManageLists();
}

async function saveConfig() {
  try {
    await setDoc(doc(db, 'billingConfig', 'default'), { programs: _programs, streams: _streams }, { merge: true });
  } catch (err) {
    alert('Failed to save config: ' + err.message);
  }
}

// ── Load ──────────────────────────────────────────────────────────────────────

async function load(force = false) {
  if (_loaded && !force) return;
  try {
    const snap = await getDocs(query(collection(db, 'billingRegister'), orderBy('createdAt', 'desc')));
    _entries = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    _loaded = true;
  } catch (_) {
    _entries = [];
  }
  render();
}

// ── Aggregates ────────────────────────────────────────────────────────────────

function renderAggregates() {
  const el = document.getElementById('brAggregates');
  if (!el) return;

  const active = _entries.filter(e => e.status !== 'void');
  const paid   = active.filter(e => e.status === 'paid');
  const billed = active.filter(e => e.status === 'billed');

  const totalPaid   = paid.reduce((s, e) => s + (Number(e.paidAmount ?? e.amount) || 0), 0);
  const totalBilled = billed.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const totalAdj    = paid.reduce((s, e) => s + (Number(e.adjustmentAmount) || 0), 0);

  // Per-program rows
  const allPrograms = [...new Set([..._programs, ...active.map(e => e.program).filter(Boolean)])];
  const progRows = allPrograms.map(prog => {
    const pe      = active.filter(e => e.program === prog);
    const paidAmt = pe.filter(e => e.status === 'paid').reduce((s, e) => s + (Number(e.paidAmount ?? e.amount) || 0), 0);
    const billAmt = pe.filter(e => e.status === 'billed').reduce((s, e) => s + (Number(e.amount) || 0), 0);
    const adjAmt  = pe.filter(e => e.status === 'paid').reduce((s, e) => s + (Number(e.adjustmentAmount) || 0), 0);
    if (!paidAmt && !billAmt) return '';
    const color = PROGRAM_HEX[prog] || '#374151';
    const adjPart = adjAmt !== 0
      ? `<span style="font-size:0.8125rem;color:${adjAmt < 0 ? '#dc2626' : '#15803d'};"><span style="color:var(--text-muted);">Adj</span> <strong>${fmtAdj(adjAmt)}</strong></span>`
      : '';
    return `<div style="display:flex;align-items:center;gap:1.25rem;padding:0.4rem 0;border-bottom:1px solid #f0f1f3;flex-wrap:wrap;">
      <span style="font-size:0.72rem;font-weight:700;padding:0.1em 0.55em;border-radius:4px;background:${color}1a;color:${color};min-width:48px;text-align:center;">${prog}</span>
      <span style="font-size:0.8125rem;min-width:120px;"><span style="color:var(--text-muted);">Paid</span> <strong>${fmtMoney(paidAmt)}</strong></span>
      ${billAmt ? `<span style="font-size:0.8125rem;"><span style="color:var(--text-muted);">Billed</span> <strong style="color:#d97706;">${fmtMoney(billAmt)}</strong></span>` : ''}
      ${adjPart}
    </div>`;
  }).join('');

  // Per-stream rows (only streams with data)
  const allStreams = [...new Set([..._streams, ...paid.map(e => e.stream).filter(Boolean)])];
  const streamAdjRows = allStreams.map(s => {
    const se     = paid.filter(e => e.stream === s);
    const adjAmt = se.reduce((sum, e) => sum + (Number(e.adjustmentAmount) || 0), 0);
    const paidAmt = se.reduce((sum, e) => sum + (Number(e.paidAmount ?? e.amount) || 0), 0);
    if (!paidAmt && !adjAmt) return '';
    return `<div style="display:flex;align-items:center;gap:1.25rem;padding:0.3rem 0;flex-wrap:wrap;">
      <span style="font-size:0.72rem;font-weight:700;padding:0.1em 0.55em;border-radius:4px;background:#f1f5f9;color:#374151;min-width:40px;text-align:center;">${s}</span>
      <span style="font-size:0.8125rem;"><span style="color:var(--text-muted);">Paid</span> <strong>${fmtMoney(paidAmt)}</strong></span>
      ${adjAmt !== 0 ? `<span style="font-size:0.8125rem;color:${adjAmt < 0 ? '#dc2626' : '#15803d'};"><span style="color:var(--text-muted);">Adj</span> <strong>${fmtAdj(adjAmt)}</strong></span>` : ''}
    </div>`;
  }).filter(Boolean).join('');

  const adjTile = totalAdj !== 0 ? `
    <div style="padding:0.65rem 1.1rem;background:${totalAdj < 0 ? '#fee2e2' : '#dcfce7'};border-radius:var(--radius);min-width:170px;">
      <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:${totalAdj < 0 ? '#dc2626' : '#15803d'};margin-bottom:0.2rem;">Billing Adjustments</div>
      <div style="font-size:1.25rem;font-weight:700;color:${totalAdj < 0 ? '#dc2626' : '#15803d'};">${fmtAdj(totalAdj)}</div>
    </div>` : '';

  el.innerHTML = `
    <div style="display:flex;gap:1.5rem;margin-bottom:0.75rem;flex-wrap:wrap;">
      <div style="padding:0.65rem 1.1rem;background:#dcfce7;border-radius:var(--radius);min-width:170px;">
        <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#15803d;margin-bottom:0.2rem;">Paid to Date</div>
        <div style="font-size:1.25rem;font-weight:700;color:#15803d;">${fmtMoney(totalPaid)}</div>
      </div>
      <div style="padding:0.65rem 1.1rem;background:#fef9c3;border-radius:var(--radius);min-width:170px;">
        <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#854d0e;margin-bottom:0.2rem;">Billed — Awaiting Payment</div>
        <div style="font-size:1.25rem;font-weight:700;color:#854d0e;">${fmtMoney(totalBilled)}</div>
      </div>
      ${adjTile}
    </div>
    <div style="background:#f8f9fb;border:1px solid var(--border);border-radius:var(--radius);padding:0.6rem 1rem;">
      ${progRows || '<span style="font-size:0.8125rem;color:var(--text-muted);">No entries.</span>'}
      ${streamAdjRows ? `<div style="margin-top:0.5rem;padding-top:0.5rem;border-top:1px solid #e5e7eb;">
        <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:var(--text-muted);margin-bottom:0.3rem;">By Stream</div>
        ${streamAdjRows}
      </div>` : ''}
    </div>`;
}

// ── Render ────────────────────────────────────────────────────────────────────

function programOptions(selected = '') {
  return '<option value="">— Select —</option>'
    + _programs.map(p => `<option value="${p}"${p === selected ? ' selected' : ''}>${p}</option>`).join('');
}

function streamOptions(selected = '') {
  return '<option value="">— None —</option>'
    + _streams.map(s => `<option value="${s}"${s === selected ? ' selected' : ''}>${s}</option>`).join('');
}

function render() {
  renderAggregates();

  const filter = document.getElementById('brProgramFilter')?.value || '';
  const rows   = (filter ? _entries.filter(e => e.program === filter) : _entries)
    .slice()
    .sort((a, b) => (toMonthValue(b.billingMonth) || '').localeCompare(toMonthValue(a.billingMonth) || ''));
  const tbody  = document.getElementById('brRegisterBody');
  if (!tbody) return;

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:2rem;color:var(--text-muted);">No entries${filter ? ' for ' + filter : ''}.</td></tr>`;
    return;
  }

  const iA = isAdmin(_profile);

  tbody.innerHTML = rows.map(e => {
    const canPay  = e.status === 'billed';
    const canEdit = e.status !== 'void';
    const canVoid = e.status !== 'void' && iA;

    const adjStr = e.adjustmentAmount
      ? `<div style="font-size:0.72rem;margin-top:0.1rem;color:${Number(e.adjustmentAmount) < 0 ? '#dc2626' : '#15803d'};">adj ${fmtAdj(Number(e.adjustmentAmount))}${e.adjustmentNotes ? ` — ${e.adjustmentNotes}` : ''}</div>`
      : '';

    return `<tr data-id="${e.id}">
      <td style="padding:0.5rem 0.75rem;white-space:nowrap;">${programBadge(e.program)}</td>
      <td style="padding:0.5rem 0.75rem;white-space:nowrap;">${streamBadge(e.stream)}</td>
      <td style="padding:0.5rem 0.75rem;white-space:nowrap;">${fmtBillingMonth(e.billingMonth)}</td>
      <td style="padding:0.5rem 0.75rem;text-align:right;white-space:nowrap;">${fmtMoney(e.amount)}</td>
      <td style="padding:0.5rem 0.75rem;">${statusPill(e.status)}</td>
      <td style="padding:0.5rem 0.75rem;text-align:right;">${e.paidAmount != null ? fmtMoney(e.paidAmount) : '—'}${adjStr}</td>
      <td style="padding:0.5rem 0.75rem;">${e.paidDate || '—'}</td>
      <td style="padding:0.5rem 0.75rem;max-width:180px;font-size:0.8125rem;color:var(--text-muted);">${e.notes || ''}</td>
      <td style="padding:0.5rem 0.75rem;white-space:nowrap;text-align:right;">
        ${canPay  ? `<button class="btn btn-secondary btn-sm br-pay-btn" data-id="${e.id}" style="margin-right:0.25rem;">Mark Paid</button>` : ''}
        ${canEdit ? `<button class="btn btn-sm br-edit-btn" data-id="${e.id}" style="margin-right:0.25rem;background:none;border:1px solid var(--border);font-size:0.78rem;color:var(--text);">Edit</button>` : ''}
        ${canVoid ? `<button class="btn btn-sm br-void-btn" data-id="${e.id}" style="background:none;border:1px solid var(--border);font-size:0.78rem;color:var(--text-muted);">Void</button>` : ''}
      </td>
    </tr>

    <!-- Mark Paid inline row -->
    <tr class="br-pay-row hidden" id="br-pay-row-${e.id}">
      <td colspan="9" style="padding:0.6rem 1rem;background:#f0fdf4;border-top:1px solid #bbf7d0;">
        <div style="display:flex;gap:0.6rem;align-items:flex-end;flex-wrap:wrap;">
          <div>
            <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.2rem;">Amount Paid</div>
            <input type="number" class="br-pay-amt" placeholder="${e.amount}" step="0.01" min="0"
              style="width:110px;padding:0.3rem 0.5rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.875rem;">
          </div>
          <div>
            <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.2rem;">Date *</div>
            <input type="date" class="br-pay-date"
              style="padding:0.3rem 0.5rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.875rem;">
          </div>
          <div style="display:flex;align-items:center;gap:0.4rem;padding-bottom:0.3rem;">
            <input type="checkbox" class="br-adj-check" id="br-adj-check-${e.id}" style="cursor:pointer;">
            <label for="br-adj-check-${e.id}" style="font-size:0.8125rem;font-weight:600;cursor:pointer;white-space:nowrap;">Billing Adjustment</label>
          </div>
          <div class="br-adj-fields" id="br-adj-fields-${e.id}" style="display:none;display:flex;gap:0.6rem;align-items:flex-end;flex-wrap:wrap;">
            <div>
              <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.2rem;">Adj Amount</div>
              <input type="number" class="br-adj-amt" placeholder="e.g. -50.00" step="0.01"
                style="width:110px;padding:0.3rem 0.5rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.875rem;">
            </div>
            <div>
              <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.2rem;">Reason</div>
              <input type="text" class="br-adj-notes" placeholder="Brief reason…"
                style="width:180px;padding:0.3rem 0.5rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.875rem;">
            </div>
          </div>
          <button class="btn btn-primary btn-sm br-pay-confirm" data-id="${e.id}" style="align-self:flex-end;">Save Payment</button>
          <button class="btn btn-secondary btn-sm br-pay-cancel" data-id="${e.id}" style="align-self:flex-end;">Cancel</button>
        </div>
      </td>
    </tr>

    <!-- Edit inline row -->
    <tr class="br-edit-row hidden" id="br-edit-row-${e.id}">
      <td colspan="9" style="padding:0.6rem 1rem;background:#f8f9fb;border-top:1px solid var(--border);">
        <div style="display:flex;gap:0.6rem;align-items:flex-end;flex-wrap:wrap;">
          <div>
            <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.2rem;">Program</div>
            <select class="br-edit-program" style="padding:0.3rem 0.5rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.875rem;">${programOptions(e.program)}</select>
          </div>
          <div>
            <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.2rem;">Stream</div>
            <select class="br-edit-stream" style="padding:0.3rem 0.5rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.875rem;">${streamOptions(e.stream)}</select>
          </div>
          <div>
            <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.2rem;">Billing Month</div>
            <input type="month" class="br-edit-month" value="${toMonthValue(e.billingMonth)}"
              style="width:140px;padding:0.3rem 0.5rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.875rem;">
          </div>
          <div>
            <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.2rem;">Amount ($)</div>
            <input type="number" class="br-edit-amount" value="${e.amount || ''}" min="0" step="0.01"
              style="width:100px;padding:0.3rem 0.5rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.875rem;">
          </div>
          <div>
            <div style="font-size:0.7rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.2rem;">Notes</div>
            <input type="text" class="br-edit-notes" value="${e.notes || ''}" placeholder="Optional notes…"
              style="width:180px;padding:0.3rem 0.5rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.875rem;">
          </div>
          <button class="btn btn-primary btn-sm br-edit-confirm" data-id="${e.id}" style="align-self:flex-end;">Save</button>
          <button class="btn btn-secondary btn-sm br-edit-cancel" data-id="${e.id}" style="align-self:flex-end;">Cancel</button>
          <span class="br-edit-msg" style="font-size:0.8125rem;align-self:flex-end;"></span>
        </div>
      </td>
    </tr>`;
  }).join('');

  // Wire: Mark Paid
  tbody.querySelectorAll('.br-pay-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      closeAllInlineRows(btn.dataset.id);
      document.getElementById(`br-pay-row-${btn.dataset.id}`)?.classList.remove('hidden');
      btn.style.display = 'none';
    });
  });
  tbody.querySelectorAll('.br-adj-check').forEach(chk => {
    chk.addEventListener('change', () => {
      const id      = chk.id.replace('br-adj-check-', '');
      const fields  = document.getElementById(`br-adj-fields-${id}`);
      if (fields) fields.style.display = chk.checked ? 'flex' : 'none';
    });
  });
  tbody.querySelectorAll('.br-pay-cancel').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById(`br-pay-row-${btn.dataset.id}`)?.classList.add('hidden');
      tbody.querySelector(`.br-pay-btn[data-id="${btn.dataset.id}"]`).style.display = '';
    });
  });
  tbody.querySelectorAll('.br-pay-confirm').forEach(btn => {
    btn.addEventListener('click', () => markPaid(btn.dataset.id));
  });

  // Wire: Edit
  tbody.querySelectorAll('.br-edit-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      closeAllInlineRows(btn.dataset.id);
      document.getElementById(`br-edit-row-${btn.dataset.id}`)?.classList.remove('hidden');
    });
  });
  tbody.querySelectorAll('.br-edit-cancel').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById(`br-edit-row-${btn.dataset.id}`)?.classList.add('hidden');
    });
  });
  tbody.querySelectorAll('.br-edit-confirm').forEach(btn => {
    btn.addEventListener('click', () => saveEdit(btn.dataset.id));
  });

  // Wire: Void
  tbody.querySelectorAll('.br-void-btn').forEach(btn => {
    btn.addEventListener('click', () => voidEntry(btn.dataset.id));
  });
}

function closeAllInlineRows(exceptId) {
  document.querySelectorAll('.br-pay-row, .br-edit-row').forEach(r => {
    if (!r.id.endsWith(exceptId)) r.classList.add('hidden');
  });
  document.querySelectorAll('.br-pay-btn').forEach(b => {
    if (b.dataset.id !== exceptId) b.style.display = '';
  });
}

// ── Actions ───────────────────────────────────────────────────────────────────

async function markPaid(id) {
  const row      = document.getElementById(`br-pay-row-${id}`);
  const amtEl    = row?.querySelector('.br-pay-amt');
  const dateEl   = row?.querySelector('.br-pay-date');
  const adjCheck = row?.querySelector('.br-adj-check');
  const adjAmtEl = row?.querySelector('.br-adj-amt');
  const adjNotes = row?.querySelector('.br-adj-notes');

  const paidAmt  = parseFloat(amtEl?.value);
  const paidDate = dateEl?.value;
  if (!paidDate) { alert('Please enter a payment date.'); return; }

  const hasAdj      = adjCheck?.checked;
  const adjAmt      = hasAdj ? parseFloat(adjAmtEl?.value) : null;
  const adjNotesVal = hasAdj ? (adjNotes?.value.trim() || '') : '';

  const updates = {
    status:     'paid',
    paidAmount: isNaN(paidAmt) ? null : paidAmt,
    paidDate,
    adjustmentAmount: (hasAdj && !isNaN(adjAmt)) ? adjAmt : null,
    adjustmentNotes:  adjNotesVal || null,
  };

  try {
    await updateDoc(doc(db, 'billingRegister', id), updates);
    const idx = _entries.findIndex(e => e.id === id);
    if (idx >= 0) Object.assign(_entries[idx], updates);
    render();
  } catch (err) {
    alert('Save failed: ' + err.message);
  }
}

async function saveEdit(id) {
  const row     = document.getElementById(`br-edit-row-${id}`);
  const prog    = row?.querySelector('.br-edit-program')?.value;
  const stream  = row?.querySelector('.br-edit-stream')?.value  || '';
  const month   = row?.querySelector('.br-edit-month')?.value.trim()  || '';
  const amount  = parseFloat(row?.querySelector('.br-edit-amount')?.value);
  const notes   = row?.querySelector('.br-edit-notes')?.value.trim()  || '';
  const msgEl   = row?.querySelector('.br-edit-msg');

  if (!prog)                         { if (msgEl) msgEl.textContent = 'Select a program.'; return; }
  if (!month)                        { if (msgEl) msgEl.textContent = 'Enter a billing month.'; return; }
  if (isNaN(amount) || amount <= 0)  { if (msgEl) msgEl.textContent = 'Enter a valid amount.'; return; }

  if (msgEl) { msgEl.textContent = 'Saving…'; msgEl.style.color = 'var(--text-muted)'; }

  const updates = { program: prog, stream, billingMonth: month, amount, notes };
  try {
    await updateDoc(doc(db, 'billingRegister', id), updates);
    const idx = _entries.findIndex(e => e.id === id);
    if (idx >= 0) Object.assign(_entries[idx], updates);
    render();
  } catch (err) {
    if (msgEl) { msgEl.textContent = 'Failed: ' + err.message; msgEl.style.color = 'var(--danger,red)'; }
  }
}

async function voidEntry(id) {
  if (!confirm('Mark this entry as void?')) return;
  try {
    await updateDoc(doc(db, 'billingRegister', id), { status: 'void' });
    const idx = _entries.findIndex(e => e.id === id);
    if (idx >= 0) _entries[idx].status = 'void';
    render();
  } catch (err) {
    alert('Void failed: ' + err.message);
  }
}

async function saveManualEntry() {
  const btn    = document.getElementById('brManualSaveBtn');
  const msgEl  = document.getElementById('brManualMsg');
  const prog   = document.getElementById('brManualProgram').value;
  const stream = document.getElementById('brManualStream').value;
  const month  = document.getElementById('brManualMonth').value.trim();
  const amount = parseFloat(document.getElementById('brManualAmount').value);
  const notes  = document.getElementById('brManualNotes').value.trim();

  if (!prog)        { msgEl.textContent = 'Select a program.'; return; }
  if (!month)       { msgEl.textContent = 'Enter a billing month.'; return; }
  if (isNaN(amount) || amount <= 0) { msgEl.textContent = 'Enter a valid amount.'; return; }

  btn.disabled = true;
  btn.textContent = 'Saving…';
  msgEl.textContent = '';
  try {
    const entry = {
      program: prog, stream: stream || '', billingMonth: month, amount,
      status: 'billed', sourceType: 'manual', sourceId: null,
      paidDate: null, paidAmount: null,
      adjustmentAmount: null, adjustmentNotes: null,
      notes,
      createdAt: serverTimestamp(),
      createdBy: _profile?.name || '',
    };
    const ref = await addDoc(collection(db, 'billingRegister'), entry);
    _entries.unshift({ id: ref.id, ...entry });
    msgEl.style.color = 'var(--success,green)';
    msgEl.textContent = 'Saved.';
    document.getElementById('brManualProgram').value = '';
    document.getElementById('brManualStream').value  = '';
    document.getElementById('brManualMonth').value   = '';
    document.getElementById('brManualAmount').value  = '';
    document.getElementById('brManualNotes').value   = '';
    render();
    setTimeout(() => { msgEl.textContent = ''; }, 2500);
  } catch (err) {
    msgEl.style.color = 'var(--danger,red)';
    msgEl.textContent = 'Failed: ' + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Entry';
  }
}
