/**
 * hig-waitlist.js — "Repair Ready" page
 *
 * Manages the higWaitlist Firestore collection: POST clients on the home
 * repair grant waitlist, ranked by a weighted priority score.
 *
 * Priority score formula (calcScore):
 *   score = (amiScore * amiWeight + budgetScore * budgetWeight +
 *            timeScore * timeWeight + waitScore * waitTimeWeight) / totalWeight
 *
 *   - Lower AMI  → higher amiScore   (Extremely Low scores highest)
 *   - Smaller budget / fewer days → higher budgetScore / timeScore
 *   - Longer time on waitlist → higher waitScore
 *
 *   Weights are stored in config/higWeights and editable in ED Settings.
 *   AMI tier also determines assistance type: ≤50% = forgivable grant,
 *   50–80% = forgivable loan, 80–120% = cost-sharing.
 *
 * Row click behavior:
 *   - Has clientId → navigate to client.html?id={clientId} (full profile)
 *   - "Edit Entry" button → open modal for waitlist-specific fields
 *     (scope of work, budget, days, status, Drive documents)
 *
 * "+ Add Client" filters to active POST clients not already on the list.
 */

import { db }           from './firebase-config.js';
import { QREW_API_KEY } from './app-config.js';
import { triggerSurveyClosure } from './survey-utils.js';
import { requireAuth, setupNav } from './auth.js?v=2';
import { amiDisplayLabel, amiCategory, toTitleCase, AWARD_TYPES } from './data.js';
import { openDrivePicker, openDriveFolderPicker } from './picker.js';
import {
  collection, getDocs, doc, getDoc, addDoc, updateDoc, deleteDoc, orderBy, query, serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

// ── Qrew sync ─────────────────────────────────────────────────────────────────

const QREW_SYNC_URL   = 'https://workforce.housingopps.org/api/housing-status-update';
const QREW_CREATE_URL = 'https://workforce.housingopps.org/api/create-repair-job';
const QREW_JOB_BASE   = 'https://workforce.housingopps.org/jobs/';

const HOUSING_TO_QREW = {
  'er_review':    'draft',
  'repair_ready': 'soliciting',
  'complete':     'complete',
};

async function pushStatusToQrew(qrewJobId, housingStatus) {
  const qrewStatus = HOUSING_TO_QREW[housingStatus];
  if (!qrewStatus) return null; // not a syncable status — no push needed
  try {
    const res = await fetch(QREW_SYNC_URL, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': QREW_API_KEY },
      body:    JSON.stringify({ jobFileId: qrewJobId, status: qrewStatus, housingRecordId: editingId, _syncSource: 'housing' }),
    });
    return res.ok ? 'synced' : 'failed';
  } catch {
    return 'failed';
  }
}

async function createQrewJob() {
  const r      = _editingRecord;
  const msgEl  = document.getElementById('qrewSyncMsg');
  const btn    = document.getElementById('createQrewJobBtn');
  if (!r) return;

  const jobType = document.querySelector('input[name="qrewJobType"]:checked')?.value || 'hip';

  // Validate type-specific required fields before hitting the API
  if (jobType === 'external') {
    const extName = document.getElementById('qrewExtName')?.value.trim();
    if (!extName) {
      msgEl.textContent = 'Paying party name is required for External jobs.';
      msgEl.style.color = 'var(--danger,#dc2626)';
      return;
    }
  }
  if (jobType === 'internal') {
    const projName = document.getElementById('qrewInternalName')?.value.trim();
    if (!projName) {
      msgEl.textContent = 'Project name is required for Internal jobs.';
      msgEl.style.color = 'var(--danger,#dc2626)';
      return;
    }
  }

  btn.disabled      = true;
  btn.textContent   = 'Creating…';
  msgEl.textContent = '';
  msgEl.style.color = '';

  // Internal jobs only need a name and the housing record id
  if (jobType === 'internal') {
    const projName = document.getElementById('qrewInternalName').value.trim();
    const payload  = { jobType: 'internal', clientName: projName, housingRecordId: editingId, _syncSource: 'housing' };
    return _submitQrewPayload(payload, btn, msgEl);
  }

  // Capture scope from the form (not yet saved) so the user can type it first
  const scopeOfWork = document.getElementById('editHigScope')?.value.trim() || r.scopeOfWork || '';

  // Pull richer client data from the profile doc if a clientId is linked
  let clientProfile = {};
  if (r.clientId) {
    try {
      const snap = await getDoc(doc(db, 'clients', r.clientId));
      if (snap.exists()) clientProfile = snap.data();
    } catch { /* non-fatal — proceed with what we have */ }
  }

  // Household size from intake fields
  const adults   = Number(clientProfile.adultsInHousehold   || 0);
  const children = Number(clientProfile.childrenInHousehold || 0);
  const householdSize = adults + children || null;

  // Annual household income = sum of all monthly income sources × 12
  const empIncome   = (clientProfile.employmentHistory || []).reduce((s, e) => s + (Number(e.monthlyIncome) || 0), 0);
  const otherInc    = (clientProfile.otherIncome       || []).reduce((s, i) => s + (Number(i.monthlyIncome) || 0), 0);
  const hhMemberInc = (clientProfile.householdMembers  || []).reduce((s, m) => s + (Number(m.monthlyIncome) || 0), 0);
  const annualHouseholdIncome = (empIncome + otherInc + hhMemberInc) * 12 || null;

  // Best phone: prefer cell, fall back to home
  const phone = clientProfile.cellPhone || clientProfile.homePhone || '';

  // Strip nulls/empty strings — Qrew treats omitted fields as unset
  const raw = {
    jobType,
    clientName:             r.clientName        || '',
    streetAddress:          r.streetAddress     || '',
    city:                   r.city              || '',
    zipCode:                r.zipCode           || '',
    phone,
    email:                  clientProfile.email || '',
    householdSize,
    annualHouseholdIncome,
    amiPercent:             r.amiPercent        || '',
    counselingSessionCount: clientProfile.sessionCount || 0,
    hasHomeownersInsurance: !!clientProfile.hasHomeownersInsurance,
    counselor:              r.counselor         || '',
    scopeOfWork,
    driveFolderUrl:         r.driveFolderUrl    || '',
    housingRecordId:        editingId,
    _syncSource:            'housing',
  };
  // Drop null/empty optional fields; always keep required ones
  const payload = Object.fromEntries(
    Object.entries(raw).filter(([k, v]) => v !== null && v !== '' && v !== 0 || ['clientName','housingRecordId','jobType'].includes(k))
  );
  payload.clientName      = raw.clientName;
  payload.housingRecordId = raw.housingRecordId;
  payload.jobType         = raw.jobType;

  // External jobs: attach paying party block
  if (jobType === 'external') {
    const extName    = document.getElementById('qrewExtName')?.value.trim()    || '';
    const extContact = document.getElementById('qrewExtContact')?.value.trim() || '';
    const extEmail   = document.getElementById('qrewExtEmail')?.value.trim()   || '';
    const extPhone   = document.getElementById('qrewExtPhone')?.value.trim()   || '';
    const extAddress = document.getElementById('qrewExtAddress')?.value.trim() || '';
    payload.externalClient = Object.fromEntries(
      Object.entries({ name: extName, contact: extContact, email: extEmail, phone: extPhone, address: extAddress })
        .filter(([, v]) => v)
    );
  }

  return _submitQrewPayload(payload, btn, msgEl);
}

async function _submitQrewPayload(payload, btn, msgEl) {
  try {
    const res = await fetch(QREW_CREATE_URL, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': QREW_API_KEY },
      body:    JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => String(res.status));
      throw new Error(`Qrew returned ${res.status}: ${text}`);
    }
    const { jobFileId, jobCode, duplicate } = await res.json();

    if (!jobFileId) throw new Error('Qrew response missing jobFileId.');

    // Persist the link on the housing record
    await updateDoc(doc(db, 'higWaitlist', editingId), {
      qrewJobId:   jobFileId,
      qrewJobCode: jobCode || '',
      updatedAt:   serverTimestamp(),
    });
    _editingRecord = { ..._editingRecord, qrewJobId: jobFileId, qrewJobCode: jobCode || '' };
    const idx = allRows.findIndex(x => x.id === editingId);
    if (idx !== -1) allRows[idx] = { ...allRows[idx], qrewJobId: jobFileId, qrewJobCode: jobCode || '' };

    renderQrewUI();
    msgEl.textContent = duplicate
      ? `Linked to existing job${jobCode ? ' — ' + jobCode : ''}.`
      : `Job created${jobCode ? ' — ' + jobCode : ''}.`;
    msgEl.style.color = 'var(--accent)';
    setTimeout(() => { msgEl.textContent = ''; }, 3000);
  } catch (err) {
    msgEl.textContent = 'Create failed: ' + (err.message || String(err));
    msgEl.style.color = 'var(--danger,#dc2626)';
  } finally {
    btn.disabled    = false;
    btn.textContent = 'Create Job in Qrew';
  }
}

function renderQrewUI() {
  const r         = _editingRecord;
  const linkedBar = document.getElementById('qrewLinkedBar');
  const linkInputs = document.getElementById('qrewLinkInputs');
  if (r?.qrewJobId) {
    linkedBar.style.display  = 'flex';
    linkInputs.style.display = 'none';
    document.getElementById('qrewJobCodeDisplay').textContent = r.qrewJobCode || r.qrewJobId;
    document.getElementById('qrewJobOpenLink').href = `${QREW_JOB_BASE}?job=${r.qrewJobId}`;
  } else {
    linkedBar.style.display  = 'none';
    linkInputs.style.display = 'flex';
    document.getElementById('editQrewJobId').value   = '';
    document.getElementById('editQrewJobCode').value = '';
  }
  document.getElementById('qrewSyncMsg').textContent = '';
}

// ── AMI helpers ───────────────────────────────────────────────────────────────

// amiCategory() (from data.js) normalises every historical string variant —
// short forms ('Low', 'Moderate'), canonical labels ('Low Income'), range
// strings ('51-80%'), etc. — before this lookup runs, so only 4 entries needed.
const CANONICAL_AMI_NUMERIC = {
  'Extremely Low Income': 30,
  'Very Low Income':      50,
  'Low Income':           80,
  'Non Low-Moderate':     120,
};

function amiNumeric(val) {
  if (val == null || val === '') return 120;
  const n = Number(val);
  if (!isNaN(n) && n > 0) return n;
  return CANONICAL_AMI_NUMERIC[amiCategory(String(val))] ?? 120;
}

function amiTier(label) {
  const n = amiNumeric(label);
  if (n <= 50)  return 'tier1';
  if (n <= 80)  return 'tier2';
  return 'tier3';
}

function assistanceLabel(label) {
  const tier = amiTier(label);
  if (tier === 'tier1') return 'Tier 1 — 100% Forgivable';
  if (tier === 'tier2') return 'Tier 2 — Cost-Sharing (25%)';
  return 'Tier 3 — Cost-Sharing (50%)';
}

// ── Score calculation ─────────────────────────────────────────────────────────

const WAIT_MAX_MS  = 730 * 24 * 60 * 60 * 1000; // 2 years

function calcScore(r, weights) {
  const amiVal   = amiNumeric(r.amiPercent);
  const amiScore  = Math.max(0, Math.min(100, (120 - amiVal) / 120 * 100));
  const enrolledMs = r.enrolledAt?.toDate ? r.enrolledAt.toDate().getTime() : (r.enrolledAt || 0);
  const waitScore  = Math.min(100, (Date.now() - enrolledMs) / WAIT_MAX_MS * 100);

  const total = weights.amiWeight + weights.waitTimeWeight;
  if (total === 0) return 0;
  return (amiScore * weights.amiWeight + waitScore * weights.waitTimeWeight) / total;
}

// ── Page ──────────────────────────────────────────────────────────────────────

const STATUS_LABELS = {
  needs_scope:  'Needs Scope',
  waitlisted:   'Waitlisted',
  er_review:    'ER Review',
  repair_ready: 'Repair Ready',
  complete:     'Complete',
  closed:       'Closed',
};

const STATUS_COLORS = {
  needs_scope:  'badge-yellow',
  waitlisted:   'badge-purple',
  er_review:    'badge-blue',
  repair_ready: 'badge-green',
  complete:     'badge-gray',
  closed:       'badge-gray',
};

let allRows        = [];
let _allClients    = [];   // cached for client selector + link search
let weights        = { amiWeight: 50, waitTimeWeight: 50 };
let editingId      = null;
let _editingRecord = null; // full higWaitlist record currently open in the edit modal
let _editFile      = null;
let _editFolder    = null;

requireAuth(async (user, profile) => {
  setupNav(profile, 'repair-ready');

  // Load weights from Firestore config
  const wSnap = await getDoc(doc(db, 'config', 'higWeights'));
  if (wSnap.exists()) weights = { ...weights, ...wSnap.data() };

  const snap = await getDocs(query(collection(db, 'higWaitlist'), orderBy('enrolledAt', 'asc')));
  allRows = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(r => {
    const tier = r.confidentialityTier || 'standard';
    if (tier === 'standard') return true;
    if (profile.role === 'executive_director') return true;
    return (r.careTeam || []).includes(user.uid);
  });

  // Back-fill address for existing records that predate address storage
  const needsAddr = allRows.filter(r => r.clientId && !r.streetAddress);
  if (needsAddr.length) {
    const clientSnaps = await getDocs(collection(db, 'clients'));
    const clientMap = {};
    clientSnaps.docs.forEach(d => { clientMap[d.id] = d.data(); });
    allRows = allRows.map(r => {
      if (!r.clientId || r.streetAddress) return r;
      const c = clientMap[r.clientId];
      return c ? { ...r, streetAddress: c.streetAddress || '', city: c.city || '', zipCode: c.zipCode || '' } : r;
    });
  }

  render();

  // Populate award type options, pre-select Direct Assistance
  const awardSel = document.getElementById('editClosureAwardType');
  AWARD_TYPES.forEach(t => {
    const opt = document.createElement('option');
    opt.value = opt.textContent = t;
    if (t === 'Direct Assistance') opt.selected = true;
    awardSel.appendChild(opt);
  });

  // Show/hide closure section when status changes
  document.getElementById('editHigStatus').addEventListener('change', toggleClosureSection);

  document.getElementById('filterStatus').addEventListener('change', render);
  document.getElementById('filterTier').addEventListener('input', render);
  document.getElementById('filterSearch').addEventListener('input', render);
  document.getElementById('showClosed').addEventListener('change', render);

  document.getElementById('higEditCancel').addEventListener('click', closeModal);
  document.getElementById('higEditSave').addEventListener('click', saveEdit);
  document.getElementById('higRemoveBtn').addEventListener('click', removeFromList);

  // Link search inside edit modal
  document.getElementById('higLinkSearch').addEventListener('input', renderHigLinkResults);
  document.getElementById('higResyncBtn').addEventListener('click', resyncHigFromClient);

  // Client selector
  document.getElementById('addClientBtn').addEventListener('click', openClientSelector);
  document.getElementById('clientSelectorClose').addEventListener('click', closeClientSelector);
  document.getElementById('clientSelectorSearch').addEventListener('input', renderClientSelector);

  // Drive link buttons
  document.getElementById('linkSowBtn').addEventListener('click', async () => {
    try {
      const file = await openDrivePicker();
      if (file) { _editFile = file; renderSowUI(); }
    } catch (err) { alert('Could not open Drive picker: ' + err.message); }
  });
  document.getElementById('unlinkSowBtn').addEventListener('click', () => {
    _editFile = null;
    renderSowUI();
  });
  document.getElementById('linkHigFolderBtn').addEventListener('click', async () => {
    try {
      const folder = await openDriveFolderPicker();
      if (folder) { _editFolder = folder; renderFolderUI(); }
    } catch (err) { alert('Could not open Drive picker: ' + err.message); }
  });
  document.getElementById('unlinkHigFolderBtn').addEventListener('click', () => {
    _editFolder = null;
    renderFolderUI();
  });

  // Qrew job type picker — show/hide conditional sections
  document.querySelectorAll('input[name="qrewJobType"]').forEach(radio => {
    radio.addEventListener('change', () => {
      const val = radio.value;
      const extSec  = document.getElementById('qrewExternalSection');
      const intSec  = document.getElementById('qrewInternalSection');
      if (extSec) extSec.style.display = val === 'external' ? 'flex' : 'none';
      if (intSec) intSec.style.display = val === 'internal' ? 'flex' : 'none';
    });
  });

  // Qrew job link / unlink
  document.getElementById('createQrewJobBtn').addEventListener('click', createQrewJob);

  document.getElementById('linkQrewBtn').addEventListener('click', async () => {
    const jobId   = document.getElementById('editQrewJobId').value.trim();
    const jobCode = document.getElementById('editQrewJobCode').value.trim().toUpperCase();
    const msgEl   = document.getElementById('qrewSyncMsg');
    if (!jobId) {
      msgEl.textContent = 'Paste the Qrew Job ID (doc ID) first.';
      msgEl.style.color = 'var(--danger)';
      return;
    }
    try {
      await updateDoc(doc(db, 'higWaitlist', editingId), { qrewJobId: jobId, qrewJobCode: jobCode, updatedAt: serverTimestamp() });
      _editingRecord = { ..._editingRecord, qrewJobId: jobId, qrewJobCode: jobCode };
      const idx = allRows.findIndex(x => x.id === editingId);
      if (idx !== -1) allRows[idx] = { ...allRows[idx], qrewJobId: jobId, qrewJobCode: jobCode };
      renderQrewUI();
      msgEl.textContent = 'Linked.';
      msgEl.style.color = 'var(--accent)';
      setTimeout(() => { msgEl.textContent = ''; }, 2000);
    } catch (err) {
      msgEl.textContent = 'Link failed: ' + err.message;
      msgEl.style.color = 'var(--danger)';
    }
  });

  document.getElementById('unlinkQrewBtn').addEventListener('click', async () => {
    if (!confirm('Unlink this Qrew job? Status sync will stop.')) return;
    const msgEl = document.getElementById('qrewSyncMsg');
    try {
      await updateDoc(doc(db, 'higWaitlist', editingId), { qrewJobId: '', qrewJobCode: '', updatedAt: serverTimestamp() });
      _editingRecord = { ..._editingRecord, qrewJobId: '', qrewJobCode: '' };
      const idx = allRows.findIndex(x => x.id === editingId);
      if (idx !== -1) allRows[idx] = { ...allRows[idx], qrewJobId: '', qrewJobCode: '' };
      renderQrewUI();
    } catch (err) {
      msgEl.textContent = 'Unlink failed: ' + err.message;
      msgEl.style.color = 'var(--danger)';
    }
  });
});

function addrCell(r) {
  const s = toTitleCase(r.streetAddress || '');
  const c = [toTitleCase(r.city || ''), r.zipCode].filter(Boolean).join(' ');
  return s ? (c ? `${esc(s)}, ${esc(c)}` : esc(s)) : (c ? esc(c) : '<span class="text-muted">—</span>');
}

function docsCell(r) {
  const docLink    = r.driveFileUrl   ? `<a href="${r.driveFileUrl}"   target="_blank" style="font-size:0.8rem;display:block;">📄 Doc</a>`    : '';
  const folderLink = r.driveFolderUrl ? `<a href="${r.driveFolderUrl}" target="_blank" style="font-size:0.8rem;display:block;">📁 Folder</a>` : '';
  return (docLink || folderLink) ? (docLink + folderLink) : '<span class="text-muted">—</span>';
}

function wireClickableRows(tbody) {
  tbody.querySelectorAll('.clickable-row').forEach(row => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      if (e.target.closest('.edit-entry-btn')) {
        openEditModal(e.target.closest('.edit-entry-btn').dataset.id);
        return;
      }
      const clientId = row.dataset.clientId;
      if (clientId) {
        window.location.href = `client.html?id=${clientId}`;
      } else {
        openEditModal(row.dataset.id);
      }
    });
  });
}

function render() {
  const statusFilter = document.getElementById('filterStatus').value;
  const tierFilter   = document.getElementById('filterTier').value;
  const search       = document.getElementById('filterSearch').value.toLowerCase();
  const showClosed   = document.getElementById('showClosed').checked;

  let filtered = allRows.filter(r => {
    const isClosed = r.status === 'closed';
    if (statusFilter) {
      if (r.status !== statusFilter) return false;
    } else {
      if (isClosed && !showClosed) return false;
    }
    if (tierFilter && amiTier(r.amiPercent) !== tierFilter) return false;
    if (search     && !String(r.clientName || '').toLowerCase().includes(search)) return false;
    return true;
  });

  // Split waitlisted out — they get their own date-sorted section
  const waitlisted = filtered.filter(r => r.status === 'waitlisted')
    .sort((a, b) => {
      const aMs = a.enrolledAt?.toDate ? a.enrolledAt.toDate().getTime() : (a.enrolledAt || 0);
      const bMs = b.enrolledAt?.toDate ? b.enrolledAt.toDate().getTime() : (b.enrolledAt || 0);
      return aMs - bMs; // oldest first
    });
  const scored = filtered
    .filter(r => r.status !== 'waitlisted')
    .map(r => ({ ...r, _score: calcScore(r, weights) }))
    .sort((a, b) => b._score - a._score);

  // ── Main scored table ───────────────────────────────────────────────────────
  const tbody = document.getElementById('higBody');
  if (!scored.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="text-muted" style="padding:2rem;text-align:center;">No entries found.</td></tr>';
  } else {
    tbody.innerHTML = scored.map((r, i) => {
      const enrolledMs  = r.enrolledAt?.toDate ? r.enrolledAt.toDate().getTime() : 0;
      const daysWaiting = enrolledMs ? Math.floor((Date.now() - enrolledMs) / 86400000) : '—';
      return `<tr class="clickable-row" data-id="${r.id}" data-client-id="${r.clientId || ''}" style="${r.status === 'closed' ? 'opacity:0.55;' : ''}">
        <td style="text-align:center;font-weight:600;color:var(--text-muted);">${i + 1}</td>
        <td style="font-weight:600;">${esc(toTitleCase(r.clientName))}</td>
        <td>${esc(amiDisplayLabel(r.amiPercent))}</td>
        <td style="font-size:0.8rem;">${assistanceLabel(r.amiPercent)}</td>
        <td style="font-size:0.8rem;">${addrCell(r)}</td>
        <td style="font-weight:600;">${r._score.toFixed(1)}</td>
        <td>${daysWaiting}</td>
        <td><span class="badge ${STATUS_COLORS[r.status] || ''}">${STATUS_LABELS[r.status] || r.status}</span></td>
        <td>${docsCell(r)}</td>
        <td><button class="btn btn-secondary btn-sm edit-entry-btn" data-id="${r.id}" style="white-space:nowrap;">Edit Entry</button></td>
      </tr>`;
    }).join('');
    wireClickableRows(tbody);
  }

  // ── Waitlisted section ──────────────────────────────────────────────────────
  const wSection = document.getElementById('waitlistedSection');
  const wBody    = document.getElementById('waitlistedBody');
  if (!waitlisted.length) {
    wSection.classList.add('hidden');
  } else {
    wSection.classList.remove('hidden');
    wBody.innerHTML = waitlisted.map((r, i) => {
      const enrolledMs  = r.enrolledAt?.toDate ? r.enrolledAt.toDate().getTime() : 0;
      const daysWaiting = enrolledMs ? Math.floor((Date.now() - enrolledMs) / 86400000) : '—';
      return `<tr class="clickable-row" data-id="${r.id}" data-client-id="${r.clientId || ''}">
        <td style="text-align:center;font-weight:600;color:var(--text-muted);">${i + 1}</td>
        <td style="font-weight:600;">${esc(toTitleCase(r.clientName))}</td>
        <td>${esc(amiDisplayLabel(r.amiPercent))}</td>
        <td style="font-size:0.8rem;">${assistanceLabel(r.amiPercent)}</td>
        <td style="font-size:0.8rem;">${addrCell(r)}</td>
        <td>${daysWaiting}</td>
        <td>${docsCell(r)}</td>
        <td><button class="btn btn-secondary btn-sm edit-entry-btn" data-id="${r.id}" style="white-space:nowrap;">Edit Entry</button></td>
      </tr>`;
    }).join('');
    wireClickableRows(wBody);
  }
}

function toggleClosureSection() {
  const isClosed = document.getElementById('editHigStatus').value === 'closed';
  document.getElementById('closureSection').classList.toggle('hidden', !isClosed);
  if (isClosed && !document.getElementById('editClosureDate').value) {
    document.getElementById('editClosureDate').value = new Date().toISOString().split('T')[0];
  }
}

function openEditModal(id) {
  const r = allRows.find(x => x.id === id);
  if (!r) return;
  editingId      = id;
  _editingRecord = r;

  document.getElementById('higEditTitle').textContent  = toTitleCase(r.clientName);
  document.getElementById('editHigScope').value        = r.scopeOfWork     || '';
  document.getElementById('editHigStatus').value       = r.status          || 'needs_scope';
  document.getElementById('editHigNotes').value        = r.notes           || '';

  // Closure fields
  document.getElementById('editClosureDate').value     = r.closureDate
    ? (r.closureDate.toDate ? r.closureDate.toDate() : new Date(r.closureDate)).toISOString().split('T')[0]
    : '';
  document.getElementById('editClosureValue').value    = r.closureOutcomeValue || '';
  document.getElementById('editClosureAwardType').value = r.closureAwardType || 'Direct Assistance';
  document.getElementById('editClosureOutcome').value  = r.closureOutcome  || '';
  toggleClosureSection();

  _editFile   = r.driveFileId   ? { id: r.driveFileId,   name: r.driveFileName   || '', url: r.driveFileUrl   || '' } : null;
  _editFolder = r.driveFolderId ? { id: r.driveFolderId, name: r.driveFolderName || '', url: r.driveFolderUrl || '' } : null;
  renderSowUI();
  renderFolderUI();
  renderQrewUI();

  document.getElementById('higEditError').classList.add('hidden');

  if (r.clientId) {
    const anchor = document.getElementById('higClientAnchor');
    anchor.href        = `client.html?id=${r.clientId}`;
    anchor.textContent = toTitleCase(r.clientName) || r.clientId;
    document.getElementById('higLinkedBar').classList.remove('hidden');
    document.getElementById('higLinkSection').classList.add('hidden');
  } else {
    document.getElementById('higLinkedBar').classList.add('hidden');
    document.getElementById('higLinkSection').classList.remove('hidden');
    document.getElementById('higLinkSearch').value = r.clientName || '';
    renderHigLinkResults();
  }

  document.getElementById('higEditModal').classList.remove('hidden');
}

function renderSowUI() {
  const link      = document.getElementById('editHigFileLink');
  const nameSpan  = document.getElementById('editHigFileName');
  const linkBtn   = document.getElementById('linkSowBtn');
  const unlinkBtn = document.getElementById('unlinkSowBtn');
  if (_editFile) {
    link.href = _editFile.url;
    link.classList.remove('hidden');
    nameSpan.textContent = _editFile.name;
    linkBtn.textContent  = 'Change Document';
    unlinkBtn.classList.remove('hidden');
  } else {
    link.classList.add('hidden');
    nameSpan.textContent = 'No document linked';
    linkBtn.textContent  = 'Link Document';
    unlinkBtn.classList.add('hidden');
  }
}

function renderFolderUI() {
  const link      = document.getElementById('editHigFolderLink');
  const nameSpan  = document.getElementById('editHigFolderName');
  const linkBtn   = document.getElementById('linkHigFolderBtn');
  const unlinkBtn = document.getElementById('unlinkHigFolderBtn');
  if (_editFolder) {
    link.href = _editFolder.url;
    link.classList.remove('hidden');
    nameSpan.textContent = _editFolder.name;
    linkBtn.textContent  = 'Change Folder';
    unlinkBtn.classList.remove('hidden');
  } else {
    link.classList.add('hidden');
    nameSpan.textContent = 'No folder linked';
    linkBtn.textContent  = 'Link Folder';
    unlinkBtn.classList.add('hidden');
  }
}

function closeModal() {
  editingId   = null;
  _editFile   = null;
  _editFolder = null;
  document.getElementById('higEditModal').classList.add('hidden');
}

async function removeFromList() {
  if (!editingId) return;
  const name = _editingRecord?.clientName || 'this entry';
  if (!confirm(`Remove "${toTitleCase(name)}" from the Repair Ready list? This cannot be undone.`)) return;

  const btn = document.getElementById('higRemoveBtn');
  btn.disabled = true;
  btn.textContent = 'Removing…';

  try {
    await deleteDoc(doc(db, 'higWaitlist', editingId));
    allRows = allRows.filter(r => r.id !== editingId);
    closeModal();
    render();
  } catch (err) {
    document.getElementById('higEditError').textContent = 'Remove failed: ' + err.message;
    document.getElementById('higEditError').classList.remove('hidden');
    btn.disabled = false;
    btn.textContent = 'Remove from List';
  }
}

async function saveEdit() {
  if (!editingId) return;
  const errorEl = document.getElementById('higEditError');
  const saveBtn = document.getElementById('higEditSave');
  errorEl.classList.add('hidden');
  saveBtn.disabled = true;
  saveBtn.textContent = 'Saving…';

  try {
    const status    = document.getElementById('editHigStatus').value;
    const prevStatus = _editingRecord.status;
    const qrewJobId  = _editingRecord.qrewJobId || '';
    const isClosed = status === 'closed';

    const closureDateVal = document.getElementById('editClosureDate').value;
    const closureFields = isClosed ? {
      closureDate:          closureDateVal ? new Date(closureDateVal + 'T12:00:00') : null,
      closureOutcomeValue:  parseFloat(document.getElementById('editClosureValue').value) || 0,
      closureAwardType:     document.getElementById('editClosureAwardType').value,
      closureOutcome:       document.getElementById('editClosureOutcome').value.trim(),
    } : {};

    const updates = {
      scopeOfWork:     document.getElementById('editHigScope').value.trim(),
      status,
      notes:           document.getElementById('editHigNotes').value.trim(),
      driveFileId:     _editFile?.id    || '',
      driveFileName:   _editFile?.name  || '',
      driveFileUrl:    _editFile?.url   || '',
      driveFolderId:   _editFolder?.id   || '',
      driveFolderName: _editFolder?.name || '',
      driveFolderUrl:  _editFolder?.url  || '',
      updatedAt:       serverTimestamp(),
      ...closureFields,
    };
    await updateDoc(doc(db, 'higWaitlist', editingId), updates);

    // Sync closure to linked client profile
    if (isClosed && _editingRecord?.clientId) {
      await updateDoc(doc(db, 'clients', _editingRecord.clientId), {
        status:              'closed',
        ...closureFields,
        updatedAt:           serverTimestamp(),
      });
    }

    const idx = allRows.findIndex(x => x.id === editingId);
    if (idx !== -1) allRows[idx] = { ...allRows[idx], ...updates };
    render();

    // Trigger survey on closure
    if (isClosed && _editingRecord?.clientId) {
      try {
        const clientSnap = await getDoc(doc(db, 'clients', _editingRecord.clientId));
        const clientData = clientSnap.exists() ? clientSnap.data() : {};
        const result = await triggerSurveyClosure(_editingRecord.clientId, { ...clientData, ...closureFields });
        const noteEl = document.getElementById('higSurveyNote');
        if (noteEl) {
          noteEl.textContent = result.emailSent
            ? `Survey link sent to ${result.email}.`
            : 'No email on file — survey token created but not sent.';
          noteEl.classList.remove('hidden');
          setTimeout(() => { closeModal(); }, 2500);
        } else {
          closeModal();
        }
      } catch (_) {
        closeModal();
      }
    } else {
      closeModal();
    }

    // Push status to Qrew in the background (non-blocking)
    if (qrewJobId && status !== prevStatus) {
      pushStatusToQrew(qrewJobId, status).then(result => {
        if (result === 'failed') console.warn('[Qrew sync] Status push failed — check Qrew endpoint');
        else if (result === 'synced') console.info(`[Qrew sync] → ${HOUSING_TO_QREW[status]}`);
      });
    }
  } catch (err) {
    errorEl.textContent = 'Save failed: ' + err.message;
    errorEl.classList.remove('hidden');
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save';
  }
}

// ── Link search (inside edit modal for unlinked records) ─────────────────────

async function renderHigLinkResults() {
  const search    = document.getElementById('higLinkSearch').value.toLowerCase().trim();
  const resultsEl = document.getElementById('higLinkResults');

  if (!_allClients.length) {
    resultsEl.innerHTML = '<div style="padding:0.75rem;color:var(--text-muted);">Loading…</div>';
    try {
      const snap = await getDocs(collection(db, 'clients'));
      _allClients = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch (_) { _allClients = []; }
  }

  if (!search) {
    resultsEl.innerHTML = '<div style="padding:0.75rem;color:var(--text-muted);">Start typing to search clients.</div>';
    return;
  }

  const matches = _allClients.filter(c =>
    (c.clientName || '').toLowerCase().includes(search) ||
    (c.counselor  || '').toLowerCase().includes(search) ||
    (c.rxNumbers  || []).some(rx => rx.toLowerCase().includes(search))
  ).slice(0, 20);

  if (!matches.length) {
    resultsEl.innerHTML = '<div style="padding:0.75rem;color:var(--text-muted);">No clients found.</div>';
    return;
  }

  resultsEl.innerHTML = matches.map(c => `
    <div class="client-selector-item" data-client-id="${c.id}">
      <div>
        <div class="cs-name">${esc(toTitleCase(c.clientName || ''))}</div>
        <div class="cs-meta">${esc(c.counselor || '')} · ${esc(c.counselingType || '')} · ${esc(amiDisplayLabel(c.amiPercent))}</div>
      </div>
      <span style="font-size:0.75rem;color:var(--primary);font-weight:600;">Link →</span>
    </div>`).join('');

  resultsEl.querySelectorAll('.client-selector-item').forEach(item => {
    item.addEventListener('click', () => linkHigClientToEntry(item.dataset.clientId));
  });
}

async function linkHigClientToEntry(clientDocId) {
  if (!editingId) return;
  const errorEl = document.getElementById('higEditError');
  errorEl.classList.add('hidden');

  try {
    const clientSnap = await getDoc(doc(db, 'clients', clientDocId));
    if (!clientSnap.exists()) throw new Error('Client not found.');
    const c = clientSnap.data();

    const updates = {
      clientId:        clientDocId,
      clientName:      c.clientName      || _editingRecord.clientName || '',
      amiPercent:      c.amiPercent      || '',
      streetAddress:   c.streetAddress   || '',
      city:            c.city            || '',
      zipCode:         c.zipCode         || '',
      driveFolderId:   c.driveFolderId   || '',
      driveFolderName: c.driveFolderName || '',
      driveFolderUrl:  c.driveFolderUrl  || '',
      updatedAt:       serverTimestamp(),
    };

    await updateDoc(doc(db, 'higWaitlist', editingId), updates);

    const idx = allRows.findIndex(x => x.id === editingId);
    if (idx !== -1) allRows[idx] = { ...allRows[idx], ...updates };
    _editingRecord = { ..._editingRecord, ...updates };

    const anchor = document.getElementById('higClientAnchor');
    anchor.href        = `client.html?id=${clientDocId}`;
    anchor.textContent = toTitleCase(c.clientName || '') || clientDocId;
    document.getElementById('higLinkedBar').classList.remove('hidden');
    document.getElementById('higLinkSection').classList.add('hidden');
    document.getElementById('higEditTitle').textContent = toTitleCase(c.clientName || '');

    render();
  } catch (err) {
    errorEl.textContent = 'Link failed: ' + err.message;
    errorEl.classList.remove('hidden');
  }
}

async function resyncHigFromClient() {
  if (!editingId || !_editingRecord?.clientId) return;
  const btn = document.getElementById('higResyncBtn');
  btn.disabled = true;
  btn.textContent = 'Syncing…';

  try {
    const clientSnap = await getDoc(doc(db, 'clients', _editingRecord.clientId));
    if (!clientSnap.exists()) throw new Error('Client not found.');
    const c = clientSnap.data();

    const updates = {
      clientName:      c.clientName      || '',
      amiPercent:      c.amiPercent      || '',
      driveFolderId:   c.driveFolderId   || '',
      driveFolderName: c.driveFolderName || '',
      driveFolderUrl:  c.driveFolderUrl  || '',
      updatedAt:       serverTimestamp(),
    };

    await updateDoc(doc(db, 'higWaitlist', editingId), updates);

    const idx = allRows.findIndex(x => x.id === editingId);
    if (idx !== -1) allRows[idx] = { ...allRows[idx], ...updates };
    _editingRecord = { ..._editingRecord, ...updates };

    document.getElementById('higEditTitle').textContent = toTitleCase(c.clientName || '');
    render();
    btn.textContent = 'Synced ✓';
    setTimeout(() => { btn.textContent = 'Re-sync from client'; btn.disabled = false; }, 1500);
  } catch (err) {
    alert('Re-sync failed: ' + err.message);
    btn.disabled = false;
    btn.textContent = 'Re-sync from client';
  }
}

// ── Client selector ───────────────────────────────────────────────────────────

async function openClientSelector() {
  document.getElementById('clientSelectorSearch').value = '';
  document.getElementById('clientSelectorList').innerHTML =
    '<div style="padding:1.5rem;text-align:center;color:var(--text-muted);">Loading…</div>';
  document.getElementById('clientSelectorModal').classList.remove('hidden');

  // Load all clients once and cache
  if (!_allClients.length) {
    const snap = await getDocs(collection(db, 'clients'));
    _allClients = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }
  renderClientSelector();
}

function closeClientSelector() {
  document.getElementById('clientSelectorModal').classList.add('hidden');
}

function renderClientSelector() {
  const search    = document.getElementById('clientSelectorSearch').value.toLowerCase();
  const listedIds = new Set(allRows.map(r => r.clientId).filter(Boolean));

  // Eligible: POST clients not already on the list
  const eligible = _allClients.filter(c =>
    c.counselingType === 'POST' &&
    (c.status || 'active') === 'active' &&
    !listedIds.has(c.id) &&
    (!search ||
      (c.clientName || '').toLowerCase().includes(search) ||
      (c.counselor  || '').toLowerCase().includes(search))
  ).sort((a, b) => (a.clientName || '').localeCompare(b.clientName || ''));

  const list = document.getElementById('clientSelectorList');
  if (!eligible.length) {
    list.innerHTML = '<div style="padding:1.5rem;text-align:center;color:var(--text-muted);">No eligible POST clients found.</div>';
    return;
  }

  list.innerHTML = eligible.map(c => `
    <div class="client-selector-item" data-client-id="${c.id}">
      <div>
        <div class="cs-name">${esc(toTitleCase(c.clientName))}</div>
        <div class="cs-meta">${esc(c.counselor || '')} · ${esc(amiDisplayLabel(c.amiPercent))} · POST</div>
      </div>
      <span style="font-size:0.75rem;color:var(--primary);font-weight:600;">Add →</span>
    </div>`).join('');

  list.querySelectorAll('.client-selector-item').forEach(item => {
    item.addEventListener('click', () => addClientToList(item.dataset.clientId));
  });
}

async function addClientToList(clientId) {
  const client = _allClients.find(c => c.id === clientId);
  if (!client) return;

  try {
    const newDoc = await addDoc(collection(db, 'higWaitlist'), {
      clientId,
      clientName:      client.clientName      || '',
      amiPercent:      client.amiPercent       || '',
      streetAddress:   client.streetAddress    || '',
      city:            client.city             || '',
      zipCode:         client.zipCode          || '',
      driveFolderId:   client.driveFolderId    || '',
      driveFolderName: client.driveFolderName  || '',
      driveFolderUrl:  client.driveFolderUrl   || '',
      scopeOfWork:     '',
      status:          'needs_scope',
      notes:           '',
      enrolledAt:      serverTimestamp(),
      updatedAt:       serverTimestamp(),
    });

    // Add to local list immediately
    allRows.push({ id: newDoc.id, clientId, clientName: client.clientName,
      amiPercent: client.amiPercent, streetAddress: client.streetAddress || '',
      city: client.city || '', zipCode: client.zipCode || '',
      status: 'needs_scope', enrolledAt: new Date() });
    closeClientSelector();
    render();
  } catch (err) {
    alert('Failed to add client: ' + err.message);
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function esc(str) {
  if (str == null) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}


