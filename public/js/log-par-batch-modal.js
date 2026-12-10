import { db } from './firebase-config.js';
import { GOOGLE_CHAT_PAR_WEBHOOK } from './app-config.js';
import {
  collection, addDoc, getDocs, query, where, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

const PAR_ROWS = {
  'PAR-S1': ['Processing-Intake', 'Processing-Billing', 'Supervision', 'Management', 'Counseling', 'Group Education'],
  'PAR-S2': ['Training'],
  'PAR-S3': ['Marketing'],
  'CML':    ['Case Management'],
};

const SECTION_LABELS = {
  'PAR-S1': 'Section 1 – Direct Service',
  'PAR-S2': 'Section 2 – Training',
  'PAR-S3': 'Section 3 – Marketing',
  'CML':    'CML – Case Management',
};

let _profile     = null;
let _counselorId = null;
let _rowCount    = 0;

function esc(s) {
  return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function today() {
  return new Date().toISOString().split('T')[0];
}

function rowOptions(section) {
  return (PAR_ROWS[section] || []).map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join('');
}

function sectionOptions(selected = 'PAR-S1') {
  return Object.entries(SECTION_LABELS).map(([v, l]) =>
    `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(l)}</option>`
  ).join('');
}

function buildRow(id, prevDate, prevSection, prevRow) {
  const section = prevSection || 'PAR-S1';
  const date    = prevDate    || today();
  return `
    <tr id="bpar-row-${id}" data-rid="${id}">
      <td style="padding:0.35rem 0.4rem;vertical-align:top;">
        <input type="date" class="bpar-date" value="${esc(date)}"
          style="width:130px;padding:0.3rem 0.4rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.8rem;">
      </td>
      <td style="padding:0.35rem 0.4rem;vertical-align:top;">
        <select class="bpar-section"
          style="width:200px;padding:0.3rem 0.4rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.8rem;">
          ${sectionOptions(section)}
        </select>
      </td>
      <td style="padding:0.35rem 0.4rem;vertical-align:top;">
        <select class="bpar-row"
          style="width:160px;padding:0.3rem 0.4rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.8rem;">
          ${rowOptions(section)}
        </select>
      </td>
      <td style="padding:0.35rem 0.4rem;vertical-align:top;">
        <input type="number" class="bpar-hours" min="0.25" max="24" step="0.25"
          placeholder="hrs"
          style="width:70px;padding:0.3rem 0.4rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.8rem;">
      </td>
      <td style="padding:0.35rem 0.4rem;vertical-align:top;">
        <input type="text" class="bpar-desc" placeholder="Optional description"
          style="width:100%;padding:0.3rem 0.4rem;border:1px solid var(--border);border-radius:var(--radius);font-size:0.8rem;">
      </td>
      <td style="padding:0.35rem 0.4rem;vertical-align:middle;text-align:center;">
        <button class="bpar-remove" data-rid="${id}"
          style="background:none;border:none;cursor:pointer;color:var(--text-muted);font-size:1.1rem;line-height:1;padding:0 0.25rem;"
          title="Remove row">&times;</button>
      </td>
    </tr>`;
}

function injectHtml() {
  const modal = document.createElement('div');
  modal.id        = 'globalParBatchModal';
  modal.className = 'modal-overlay hidden';
  modal.innerHTML = `
    <div class="modal-box" style="max-width:860px;width:95vw;">
      <h3>Batch Log PAR / CML Entries</h3>
      <div style="overflow-x:auto;margin-top:1rem;">
        <table style="width:100%;border-collapse:collapse;min-width:680px;">
          <thead>
            <tr style="border-bottom:2px solid var(--border);">
              <th style="text-align:left;padding:0.3rem 0.4rem;font-size:0.7rem;text-transform:uppercase;color:var(--text-muted);font-weight:700;">Date</th>
              <th style="text-align:left;padding:0.3rem 0.4rem;font-size:0.7rem;text-transform:uppercase;color:var(--text-muted);font-weight:700;">Section</th>
              <th style="text-align:left;padding:0.3rem 0.4rem;font-size:0.7rem;text-transform:uppercase;color:var(--text-muted);font-weight:700;">PAR Row</th>
              <th style="text-align:left;padding:0.3rem 0.4rem;font-size:0.7rem;text-transform:uppercase;color:var(--text-muted);font-weight:700;">Hours</th>
              <th style="text-align:left;padding:0.3rem 0.4rem;font-size:0.7rem;text-transform:uppercase;color:var(--text-muted);font-weight:700;">Description</th>
              <th style="width:32px;"></th>
            </tr>
          </thead>
          <tbody id="bparTableBody"></tbody>
        </table>
      </div>
      <div style="margin-top:0.75rem;">
        <button id="bparAddRowBtn"
          style="background:none;border:1px dashed var(--border);color:var(--primary);padding:0.3rem 0.9rem;border-radius:var(--radius);font-size:0.8rem;font-weight:600;cursor:pointer;">
          + Add Row
        </button>
      </div>
      <p id="bparError" class="error-msg hidden" style="margin-top:0.75rem;"></p>
      <div class="form-actions" style="margin-top:1rem;">
        <button id="bparSave" class="btn btn-primary">Save All</button>
        <button id="bparCancel" class="btn btn-secondary">Cancel</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
}

function getLastRowValues() {
  const tbody = document.getElementById('bparTableBody');
  const rows  = tbody.querySelectorAll('tr');
  if (!rows.length) return {};
  const last = rows[rows.length - 1];
  return {
    date:    last.querySelector('.bpar-date')?.value    || today(),
    section: last.querySelector('.bpar-section')?.value || 'PAR-S1',
    row:     last.querySelector('.bpar-row')?.value     || '',
  };
}

function addRow(prevDate, prevSection, prevRow) {
  const id   = ++_rowCount;
  const tbody = document.getElementById('bparTableBody');
  tbody.insertAdjacentHTML('beforeend', buildRow(id, prevDate, prevSection, prevRow));

  const tr = document.getElementById(`bpar-row-${id}`);

  // Section change → update row dropdown
  tr.querySelector('.bpar-section').addEventListener('change', e => {
    const rowSel = tr.querySelector('.bpar-row');
    rowSel.innerHTML = rowOptions(e.target.value);
  });

  // Remove button
  tr.querySelector('.bpar-remove').addEventListener('click', () => {
    tr.remove();
    if (!document.getElementById('bparTableBody').querySelectorAll('tr').length) {
      addRow();
    }
  });
}

async function lookupCounselorId() {
  if (_counselorId || !_profile?.email) return;
  try {
    const snap = await getDocs(query(collection(db, 'counselors'), where('email', '==', _profile.email)));
    if (!snap.empty) _counselorId = snap.docs[0].id;
  } catch (_) {}
}

function openModal() {
  lookupCounselorId();
  _rowCount = 0;
  document.getElementById('bparTableBody').innerHTML = '';
  document.getElementById('bparError').classList.add('hidden');
  addRow(today(), 'PAR-S1', 'Processing-Intake');
  document.getElementById('globalParBatchModal').classList.remove('hidden');
}

function closeModal() {
  document.getElementById('globalParBatchModal').classList.add('hidden');
}

async function saveAll() {
  const errorEl = document.getElementById('bparError');
  const saveBtn = document.getElementById('bparSave');
  errorEl.classList.add('hidden');

  const tbody = document.getElementById('bparTableBody');
  const rows  = Array.from(tbody.querySelectorAll('tr'));

  if (!rows.length) {
    errorEl.textContent = 'No rows to save.';
    errorEl.classList.remove('hidden');
    return;
  }

  // Collect + validate
  const entries = [];
  const problems = [];
  rows.forEach((tr, i) => {
    const dateVal = tr.querySelector('.bpar-date').value;
    const section = tr.querySelector('.bpar-section').value;
    const row     = tr.querySelector('.bpar-row').value;
    const hours   = parseFloat(tr.querySelector('.bpar-hours').value);
    const desc    = tr.querySelector('.bpar-desc').value.trim();

    tr.style.background = '';
    const rowProblems = [];
    if (!dateVal)              rowProblems.push('date');
    if (!row)                  rowProblems.push('row');
    if (!hours || hours <= 0)  rowProblems.push('hours');
    if (rowProblems.length) {
      tr.style.background = '#fef2f2';
      problems.push(`Row ${i + 1}: missing ${rowProblems.join(', ')}`);
      return;
    }

    const parSection = section === 'CML' ? 'S4' : section.replace('PAR-', '');
    const type       = section === 'CML'    ? 'admin_cml'
                     : section === 'PAR-S2' ? 'training_marketing'
                     : section === 'PAR-S3' ? 'training_marketing'
                     : 'admin_direct';
    const costType   = section === 'PAR-S2' ? 'T'
                     : section === 'PAR-S3' ? 'M'
                     : undefined;

    const payload = {
      counselorId:     _counselorId || '',
      counselorName:   _profile?.name || '',
      month:           dateVal.slice(0, 7),
      date:            dateVal,
      type,
      durationMinutes: Math.round(hours * 60),
      parSection,
      parRow:          row,
      description:     desc || null,
      enteredBy:       _profile?.email || '',
      createdAt:       serverTimestamp(),
    };
    if (costType) payload.costType = costType;
    entries.push({ payload, hours, section, row, dateVal });
  });

  if (problems.length) {
    errorEl.textContent = problems.join(' · ');
    errorEl.classList.remove('hidden');
    return;
  }

  saveBtn.disabled    = true;
  saveBtn.textContent = `Saving ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}…`;

  try {
    await Promise.all(entries.map(e => addDoc(collection(db, 'hudEvents'), e.payload)));

    // Single summary notification
    if (GOOGLE_CHAT_PAR_WEBHOOK && entries.length) {
      const totalHours = entries.reduce((s, e) => s + e.hours, 0);
      const dates      = [...new Set(entries.map(e => e.dateVal))].sort();
      const dateRange  = dates.length === 1 ? dates[0] : `${dates[0]} – ${dates[dates.length - 1]}`;
      const breakdown  = entries.map(e => `  • ${e.dateVal}  ${SECTION_LABELS[e.section] || e.section}  /  ${e.row}  (${e.hours}h)`).join('\n');
      const lines = [
        `📋 Batch PAR logged — *${_profile?.name || '(unknown)'}*`,
        `${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}  ·  ${totalHours}h total  ·  ${dateRange}`,
        breakdown,
      ].join('\n');
      fetch(GOOGLE_CHAT_PAR_WEBHOOK, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: lines }),
      }).catch(() => {});
    }

    closeModal();
  } catch (err) {
    errorEl.textContent = 'Error saving entries. Please try again.';
    errorEl.classList.remove('hidden');
  } finally {
    saveBtn.disabled    = false;
    saveBtn.textContent = 'Save All';
  }
}

export function initLogParBatchModal(profile) {
  _profile = profile;
  injectHtml();

  document.getElementById('navLogParBatchBtn').addEventListener('click', openModal);
  document.getElementById('bparAddRowBtn').addEventListener('click', () => {
    const { date, section, row } = getLastRowValues();
    addRow(date, section, row);
  });
  document.getElementById('bparCancel').addEventListener('click', closeModal);
  document.getElementById('globalParBatchModal').addEventListener('click', e => {
    if (e.target.id === 'globalParBatchModal') closeModal();
  });
  document.getElementById('bparSave').addEventListener('click', saveAll);
}
