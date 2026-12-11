// PHFA template-based Excel builders
// Loads the blank PHFA templates and writes the current month's data into them.
// All formatting, formulas, merged cells, logos and print setup come from the
// templates; this module only writes data into the white entry cells.

const TEMPLATE_BASE = '/PHFA_HUD_Form_Kit/templates/';
const LOGO_BASE     = '/PHFA_HUD_Form_Kit/logos/';

const AGENCY_NAME = 'Housing Opportunities Inc.';
const AUTH_NAME   = 'Zabriawn Smith';

// Cache raw template buffers so we only fetch each file once per session.
const _bufCache = {};

async function fetchBuf(url) {
  if (!_bufCache[url]) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Failed to load ${url} (HTTP ${r.status})`);
    _bufCache[url] = await r.arrayBuffer();
  }
  return _bufCache[url].slice(); // copy so ExcelJS can mutate freely
}

async function loadWb(templateName) {
  const buf = await fetchBuf(TEMPLATE_BASE + templateName);

  // ExcelJS 4.x throws "Cannot read properties of undefined (reading 'anchors')"
  // when the xlsx zip contains drawing XML in certain formats.  Since we always
  // re-add logos via addLogo() after loading, it's safe to strip drawings/media
  // from the zip first so ExcelJS never sees them.
  const jz = await window.JSZip.loadAsync(buf.slice());

  const toRemove = Object.keys(jz.files).filter(f =>
    f.startsWith('xl/drawings/') || f.startsWith('xl/media/')
  );
  toRemove.forEach(f => jz.remove(f));

  // Remove drawing references from worksheet XML (<drawing r:id="..."/>)
  // AND their Relationship entries so ExcelJS never tries to look them up.
  const wsPaths = Object.keys(jz.files).filter(f =>
    /xl\/worksheets\/sheet\d+\.xml$/.test(f)
  );
  for (const wp of wsPaths) {
    let txt = await jz.files[wp].async('string');
    txt = txt.replace(/<drawing\s[^>]*\/>/gi, '');
    jz.file(wp, txt);
  }

  const relPaths = Object.keys(jz.files).filter(f =>
    /xl\/worksheets\/_rels\/.+\.rels$/.test(f)
  );
  for (const rp of relPaths) {
    let txt = await jz.files[rp].async('string');
    txt = txt.replace(/<Relationship[^>]*relationships\/drawing[^>]*\/>/gi, '');
    jz.file(rp, txt);
  }

  // Remove drawing/image <Override> entries from [Content_Types].xml
  const ctFile = jz.files['[Content_Types].xml'];
  if (ctFile) {
    let ct = await ctFile.async('string');
    ct = ct.replace(/<Override[^>]*\/(drawings|media)[^>]*\/>/gi, '');
    jz.file('[Content_Types].xml', ct);
  }

  const cleanBuf = await jz.generateAsync({ type: 'arraybuffer' });
  const wb = new window.ExcelJS.Workbook();
  await wb.xlsx.load(cleanBuf);
  return wb;
}

// Add (or re-add) the PHFA logo to a worksheet.
// ExcelJS may drop embedded images on load; we always re-insert to be safe.
async function addLogo(wb, ws, type, tl, ext) {
  const fname = type === 'invoice' ? 'PHFA_logo_invoice.png' : 'PHFA_logo_forms.png';
  const buf   = await fetchBuf(LOGO_BASE + fname);
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const imgId = wb.addImage({ base64: btoa(bin), extension: 'png' });
  ws.addImage(imgId, { tl, ext });
}

function isNofaSession(s, nofaRxSet) {
  return nofaRxSet.has((s.rxNumber || '').trim()) || s.rxGuarantor === 'NOFA';
}

function roundTo25(h) { return Math.round(h * 4) / 4; }
function roundTo15(m) { return Math.round(m / 15) * 15; }

const FIRST_NAME_ALIASES = {
  'dan': 'daniel', 'bill': 'william', 'will': 'william',
  'bob': 'robert',  'rob': 'robert',  'mike': 'michael',
  'jim': 'james',   'tom': 'thomas',  'liz': 'elizabeth',
  'beth': 'elizabeth', 'kate': 'katherine', 'kathy': 'katherine',
};
function normalizeName(name) {
  const parts = String(name || '').trim().split(/\s+/);
  if (!parts.length || !parts[0]) return String(name || '').trim();
  const canon = FIRST_NAME_ALIASES[parts[0].toLowerCase()] || parts[0].toLowerCase();
  const first = canon.charAt(0).toUpperCase() + canon.slice(1);
  return parts.length > 1 ? `${first} ${parts.slice(1).join(' ')}` : first;
}

// Day number from "YYYY-MM-DD" string without full Date parsing (timezone-safe).
function parseDay(dateStr) {
  if (!dateStr) return 0;
  const parts = String(dateStr).split('-');
  return parts.length >= 3 ? (parseInt(parts[2], 10) || 0) : 0;
}

// JS Date at local midnight from a Date object (strips any existing time component).
function mkDate(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

// JS Date at local midnight from "YYYY-MM-DD" string.
function strToDate(str) {
  if (!str) return null;
  const [y, m, d] = String(str).split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

// Copy row height and cell styles from one row to another.
function copyRowStyle(ws, srcNum, dstNum) {
  const src = ws.getRow(srcNum);
  const dst = ws.getRow(dstNum);
  src.eachCell({ includeEmpty: true }, (cell, col) => {
    try {
      dst.getCell(col).style = JSON.parse(JSON.stringify(cell.style || {}));
    } catch {}
  });
  if (src.height) dst.height = src.height;
}

// Insert `count` empty rows at `insertAt`, then copy the style of `styleFrom`
// onto each new row so they look like the template's existing data rows.
function spliceAndStyle(ws, insertAt, count, styleFrom) {
  ws.spliceRows(insertAt, 0, ...Array.from({ length: count }, () => []));
  for (let i = 0; i < count; i++) {
    copyRowStyle(ws, styleFrom, insertAt + i);
  }
}

// YYYYMMDD string from the last-day-of-month Date object (used for file names).
export function phfaDateStr(ld) {
  const y = ld.getFullYear();
  const m = String(ld.getMonth() + 1).padStart(2, '0');
  const d = String(ld.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

// ── PAR — Personnel Activity Report (one per employee) ───────────────────────
//
// Header: W10=period date, W12=emp#, H14=name, W14=title,
//         AG13=base, AP13=fringe, AG14=pay-rate effective date
// Day columns: col = 14 + day (column O = day 1 … column AS = day 31)
// Category rows written here:
//   21 = Processing–Intake (admin_cml events)
//   46 = Counseling (all NOFA sessions)
//   64 = Training/Certification (TAL "T" entries)
//   80 = Marketing/Outreach (TAL "M" entries)
//   98–103 = Section 4 non-NOFA sessions by hudType
export async function buildPHFAPAR(counselor, data) {
  const { ld, sessions, hudEvents, nofaRxSet } = data;
  const daysInMonth = ld.getDate();

  const calByDay  = {};  // row 46
  const cmlByDay  = {};  // row 21
  const talTByDay = {};  // row 64
  const talMByDay = {};  // row 80

  // admin_direct S1 rows (parRow label → template row number)
  const S1_ROW_MAP = {
    'Processing-Intake':  21,
    'Processing-Billing': 34,
    'Supervision':        40,
    'Management':         42,
    'Counseling':         46,
    'Group Education':    52,
  };
  const s1DirectByRow = {};  // templateRow → { day → hours }

  const S4_MAP = {
    counseling_session: 98,
    group_education:    99,
    case_management:    100,
  };
  const s4ByRow = {};

  sessions
    .filter(s => s.counselor === counselor.name)
    .forEach(s => {
      const d = s.dateObj.getDate();
      const h = roundTo25(parseFloat(s.hours) || 0);
      if (!h) return;
      const isCourt = s.billingType === 'Court' || s.counselingType === 'COURT';
      if (isNofaSession(s, nofaRxSet)) {
        if (isCourt) {
          cmlByDay[d] = (cmlByDay[d] || 0) + h; // Court → row 21 (CML/Processing-Intake)
        } else {
          calByDay[d] = (calByDay[d] || 0) + h;
        }
      } else {
        const row = S4_MAP[s.hudType] || 103;
        if (!s4ByRow[row]) s4ByRow[row] = {};
        s4ByRow[row][d] = (s4ByRow[row][d] || 0) + h;
      }
    });

  hudEvents
    .filter(e =>
      e.counselorId === counselor.id ||
      (!e.counselorId && e.counselorName === counselor.name)
    )
    .forEach(e => {
      const d = parseDay(e.date);
      if (!d) return;
      if (e.type === 'admin_cml') {
        cmlByDay[d] = (cmlByDay[d] || 0) + roundTo25((e.durationMinutes || 0) / 60);
      } else if (e.type === 'admin_direct') {
        const templateRow = S1_ROW_MAP[e.parRow];
        if (templateRow) {
          if (!s1DirectByRow[templateRow]) s1DirectByRow[templateRow] = {};
          s1DirectByRow[templateRow][d] = (s1DirectByRow[templateRow][d] || 0) + roundTo25((e.durationMinutes || 0) / 60);
        }
      } else if (e.type === 'training_marketing') {
        const h = roundTo25((e.durationMinutes || 0) / 60);
        if (e.costType === 'T')      talTByDay[d] = (talTByDay[d] || 0) + h;
        else if (e.costType === 'M') talMByDay[d] = (talMByDay[d] || 0) + h;
      }
    });

  const wb = await loadWb('PAR_TEMPLATE.xlsx');
  const ws = wb.getWorksheet('Sheet1');

  ws.getCell('W10').value = mkDate(ld);
  ws.getCell('W12').value = counselor.staffNumber || '';
  ws.getCell('H14').value = counselor.name || '';
  ws.getCell('W14').value = counselor.staffTitle || '';
  if (counselor.baseSalary != null) ws.getCell('AG13').value = parseFloat(counselor.baseSalary);
  if (counselor.fringe     != null) ws.getCell('AP13').value = parseFloat(counselor.fringe);
  if (counselor.payRateEffectiveDate) {
    ws.getCell('AG14').value = strToDate(counselor.payRateEffectiveDate) || counselor.payRateEffectiveDate;
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const col = 14 + d;
    if (calByDay[d])  ws.getCell(46, col).value = calByDay[d];
    if (cmlByDay[d])  ws.getCell(21, col).value = cmlByDay[d];
    if (talTByDay[d]) ws.getCell(64, col).value = talTByDay[d];
    if (talMByDay[d]) ws.getCell(80, col).value = talMByDay[d];
    Object.entries(s1DirectByRow).forEach(([row, days]) => {
      if (days[d]) {
        const cell = ws.getCell(Number(row), col);
        cell.value = (cell.value || 0) + days[d];
      }
    });
    Object.entries(s4ByRow).forEach(([row, days]) => {
      if (days[d]) ws.getCell(Number(row), col).value = days[d];
    });
  }

  await addLogo(wb, ws, 'forms', { col: 1, row: 0 }, { width: 558, height: 74 });

  return wb.xlsx.writeBuffer();
}

// ── CML — Case Management Activity Log (one per employee) ────────────────────
//
// C10=employee name, C12=period date
// Data from row 19: A=date, B=staff name, C=description; RX: rxNum, D=minutes
// Template holds rows 19-48 (30 rows) with total at row 49.
// Produces a CML for every employee (even if empty).
export async function buildPHFACML(counselor, data) {
  const { ld, hudEvents, sessions, nofaRxSet, clientMap } = data;

  const isMyCml = e =>
    e.counselorId === counselor.id ||
    (!e.counselorId && e.counselorName === counselor.name);

  const adminEntries = hudEvents
    .filter(e => e.type === 'admin_cml' && isMyCml(e))
    .map(e => ({
      date:    strToDate(e.date),
      name:    counselor.name,
      desc:    (e.description || '') + (e.rxNumber ? `; RX: ${e.rxNumber}` : ''),
      minutes: roundTo15(e.durationMinutes || 0),
    }));

  // Court appearance sessions auto-count as CML
  const courtEntries = (sessions || [])
    .filter(s =>
      s.counselor === counselor.name &&
      (s.billingType === 'Court' || s.counselingType === 'COURT') &&
      isNofaSession(s, nofaRxSet || new Set())
    )
    .map(s => {
      const client = (clientMap || {})[s.clientId];
      const dateStr = s.dateObj
        ? `${s.dateObj.getFullYear()}-${String(s.dateObj.getMonth()+1).padStart(2,'0')}-${String(s.dateObj.getDate()).padStart(2,'0')}`
        : (typeof s.date === 'string' ? s.date.slice(0, 10) : '');
      const county = (s.caseStatus || '').replace(/^Court — /i, '');
      const desc   = [county ? `Court — ${county}` : 'Court Appearance',
                      client?.clientName || s.clientName || '',
                      s.rxNumber ? `RX: ${s.rxNumber}` : ''].filter(Boolean).join('; ');
      return {
        date:    strToDate(dateStr),
        name:    counselor.name,
        desc,
        minutes: roundTo15((parseFloat(s.hours) || 0) * 60),
      };
    });

  const entries = [...adminEntries, ...courtEntries]
    .sort((a, b) => (a.date || 0) - (b.date || 0));

  const DATA_START = 19;
  const TMPL_DATA  = 30;
  const TMPL_TOTAL = 49;

  const wb = await loadWb('CML_TEMPLATE.xlsx');
  const ws = wb.getWorksheet('Case Management Log');

  ws.getCell('C10').value = counselor.name || '';
  ws.getCell('C12').value = mkDate(ld);
  ws.getCell('C18').value = 'Description of Activity'; // fix stray "3" in Oct template

  let totalRow = TMPL_TOTAL;
  if (entries.length > TMPL_DATA) {
    const extra    = entries.length - TMPL_DATA;
    spliceAndStyle(ws, TMPL_TOTAL, extra, TMPL_TOTAL - 1);
    totalRow       = TMPL_TOTAL + extra;
    const lastData = DATA_START + entries.length - 1;
    ws.getCell(totalRow, 4).value = { formula: `SUM(D${DATA_START}:D${lastData})/60` };
  }

  entries.forEach((e, i) => {
    const r = DATA_START + i;
    ws.getCell(r, 1).value = e.date;
    ws.getCell(r, 2).value = e.name;
    ws.getCell(r, 3).value = e.desc;
    ws.getCell(r, 4).value = e.minutes;
  });

  await addLogo(wb, ws, 'forms', { col: 0, row: 0 }, { width: 411, height: 78 });

  return wb.xlsx.writeBuffer();
}

// ── CAL — Counseling Activity Log (agency-wide) ───────────────────────────────
//
// D9=period date; staff block rows 14-18 (name in A, title in D)
// Data from row 24: A=date, B=rxNum(number), C=counselor, D=firstName, E=lastName,
//                   F=counseling type ("Face to face" / "Tele"), G=case status, H=minutes
// Template holds rows 24-50 (27 rows) with total formula in H55.
export async function buildPHFACAL(data) {
  const { ld, counselors, clientMap, nofaRxSet, sessions } = data;

  function deliveryType(s) {
    const d = (s.delivery || s.deliveryMethod || '').toLowerCase();
    return (d.includes('tele') || d.includes('phone') || d.includes('video'))
      ? 'Tele' : 'Face to face';
  }

  const rows = sessions
    .filter(s => isNofaSession(s, nofaRxSet))
    .map(s => {
      const c = clientMap[s.clientId] || {};
      return {
        date:      new Date(s.dateObj.getFullYear(), s.dateObj.getMonth(), s.dateObj.getDate()),
        rxNum:     Number((s.rxNumber || '').trim()) || (s.rxNumber || '').trim(),
        counselor: s.counselor || '',
        firstName: c.firstName || '',
        lastName:  c.lastName  || '',
        type:      deliveryType(s),
        status:    'In progress',
        minutes:   roundTo15((parseFloat(s.hours) || 0) * 60),
      };
    })
    .sort((a, b) => a.date - b.date);

  const DATA_START   = 24;
  const TMPL_DATA    = 27;  // rows 24-50
  const TMPL_TOTAL_R = 55;

  const wb = await loadWb('CAL_TEMPLATE.xlsx');
  const ws = wb.getWorksheet('Sheet 1');

  ws.getCell('D9').value = mkDate(ld);

  const activeCounselors = counselors.filter(c => c.active !== false);
  activeCounselors.slice(0, 5).forEach((c, i) => {
    ws.getCell(14 + i, 1).value = c.name || '';
    ws.getCell(14 + i, 4).value = c.staffTitle || '';
  });

  if (rows.length > TMPL_DATA) {
    const extra    = rows.length - TMPL_DATA;
    const insertAt = DATA_START + TMPL_DATA;  // row 51
    spliceAndStyle(ws, insertAt, extra, insertAt - 1);
    const lastData = DATA_START + rows.length - 1;
    const totalRow = TMPL_TOTAL_R + extra;
    ws.getCell(totalRow, 8).value = { formula: `SUM(H${DATA_START}:H${lastData})/60` };
  }

  rows.forEach((row, i) => {
    const r = DATA_START + i;
    ws.getCell(r, 1).value = row.date;
    ws.getCell(r, 2).value = row.rxNum;
    ws.getCell(r, 3).value = row.counselor;
    ws.getCell(r, 4).value = row.firstName;
    ws.getCell(r, 5).value = row.lastName;
    ws.getCell(r, 6).value = row.type;
    ws.getCell(r, 7).value = row.status;
    ws.getCell(r, 8).value = row.minutes;
  });

  await addLogo(wb, ws, 'forms', { col: 0, row: 0 }, { width: 348, height: 67 });

  return wb.xlsx.writeBuffer();
}

// ── TAL — Training Activity Log (agency-wide) ─────────────────────────────────
//
// E13=period date
// Data from row 19: A=date, B=start time (h:mm AM/PM), C=staff#, D=name,
//                   E=description, F=activity type, G=cost type ("M"/"T"), H=hours
// Template holds rows 19-42 (24 rows) with total in H43.
export async function buildPHFATAL(data) {
  const { ld, counselors, hudEvents } = data;

  const cMap = {};
  counselors.forEach(c => { cMap[c.id] = c; });
  const cByName = {};
  counselors.forEach(c => { cByName[normalizeName(c.name)] = c; });

  function parseTime(str) {
    if (!str) return null;
    const clean = String(str).trim();
    const isPM  = /PM/i.test(clean);
    const hm    = clean.replace(/\s*(AM|PM)/i, '').split(':');
    let h = parseInt(hm[0], 10) || 0;
    const m = parseInt(hm[1], 10) || 0;
    if (isPM && h < 12) h += 12;
    else if (!isPM && h === 12) h = 0;
    return (h * 60 + m) / (24 * 60); // fraction-of-day for Excel
  }

  const entries = hudEvents
    .filter(e => e.type === 'training_marketing')
    .map(e => ({
      date:    strToDate(e.date),
      time:    parseTime(e.startTime),
      staffNo: (cMap[e.counselorId] || cByName[normalizeName(e.counselorName)] || {}).staffNumber || '',
      name:    e.counselorName || '',
      desc:    e.description || '',
      actType: e.costType === 'M' ? 'Marketing and outreach' : 'Training',
      cost:    e.costType || '',
      hours:   roundTo25((e.durationMinutes || 0) / 60),
    }))
    .sort((a, b) => (a.date || 0) - (b.date || 0));

  const DATA_START = 19;
  const TMPL_DATA  = 24;  // rows 19-42
  const TMPL_TOTAL = 43;

  const wb = await loadWb('TAL_TEMPLATE.xlsx');
  const ws = wb.getWorksheet('Training Activity Log');

  ws.getCell('E13').value = mkDate(ld);

  let totalRow = TMPL_TOTAL;
  if (entries.length > TMPL_DATA) {
    const extra    = entries.length - TMPL_DATA;
    spliceAndStyle(ws, TMPL_TOTAL, extra, TMPL_TOTAL - 1);
    totalRow       = TMPL_TOTAL + extra;
    const lastData = DATA_START + entries.length - 1;
    ws.getCell(totalRow, 8).value = { formula: `SUM(H${DATA_START}:H${lastData})` };
  }

  entries.forEach((e, i) => {
    const r = DATA_START + i;
    ws.getCell(r, 1).value = e.date;
    if (e.time !== null) {
      const cell  = ws.getCell(r, 2);
      cell.value  = e.time;
      cell.numFmt = 'h:mm AM/PM';
    }
    ws.getCell(r, 3).value = e.staffNo;
    ws.getCell(r, 4).value = e.name;
    ws.getCell(r, 5).value = e.desc;
    ws.getCell(r, 6).value = e.actType;
    ws.getCell(r, 7).value = e.cost;
    ws.getCell(r, 8).value = e.hours;
  });

  await addLogo(wb, ws, 'forms', { col: 0, row: 0 }, { width: 406, height: 78 });

  return wb.xlsx.writeBuffer();
}

// ── INV — HUD Monthly Invoice ─────────────────────────────────────────────────
//
// G14=period date, G16=authorized name
// Employee rows 26-35 (10 slots, sorted by emp#):
//   C=emp#, D=name padded + invoiceCode, H=base, I=fringe, J=total hours
//   K26:L35 formulas (salary/total cost) are left untouched
// I50=0.10 (de minimis indirect rate)
export async function buildPHFAINV(data) {
  const { ld, counselors, sessions, nofaRxSet, hudEvents } = data;

  const wb = await loadWb('INV_TEMPLATE.xlsx');
  const ws = wb.getWorksheet('Sheet1');

  ws.getCell('G14').value = mkDate(ld);
  ws.getCell('G16').value = AUTH_NAME;

  const active = counselors
    .filter(c => c.active !== false && c.staffNumber)
    .sort((a, b) => Number(a.staffNumber) - Number(b.staffNumber));

  active.forEach((c, i) => {
    if (i >= 10) return;
    const r = 26 + i;

    const isMine = e =>
      e.counselorId === c.id || (!e.counselorId && e.counselorName === c.name);

    const s1h = sessions
      .filter(s => s.counselor === c.name && isNofaSession(s, nofaRxSet))
      .reduce((sum, s) => sum + (parseFloat(s.hours) || 0), 0);

    const cmlH = hudEvents
      .filter(e => e.type === 'admin_cml' && isMine(e))
      .reduce((sum, e) => sum + (e.durationMinutes || 0) / 60, 0);

    const s2h = hudEvents
      .filter(e => e.type === 'training_marketing' && e.costType === 'T' && isMine(e))
      .reduce((sum, e) => sum + (e.durationMinutes || 0) / 60, 0);

    const s3h = hudEvents
      .filter(e => e.type === 'training_marketing' && e.costType === 'M' && isMine(e))
      .reduce((sum, e) => sum + (e.durationMinutes || 0) / 60, 0);

    const totalHrs = roundTo25(s1h + cmlH + s2h + s3h);
    if (!totalHrs) return;

    // D column: "Name                                    CODE" (name padded to 40 chars)
    const invoiceName = c.invoiceName || c.name || '';
    const invoiceCode = c.invoiceCode || '';
    const dVal = invoiceCode ? invoiceName.padEnd(40) + invoiceCode : invoiceName;

    ws.getCell(r, 3).value  = c.staffNumber || '';
    ws.getCell(r, 4).value  = dVal;
    ws.getCell(r, 8).value  = parseFloat(c.baseSalary) || null;
    ws.getCell(r, 9).value  = parseFloat(c.fringe)     || null;
    ws.getCell(r, 10).value = totalHrs;
  });

  ws.getCell('I50').value = 0.10;

  await addLogo(wb, ws, 'invoice', { col: 1, row: 0 }, { width: 482, height: 75 });

  return wb.xlsx.writeBuffer();
}
