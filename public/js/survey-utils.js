import { db } from './firebase-config.js';
import { EMAIL_SERVICE_URL, GOOGLE_CHAT_CLOSURE_WEBHOOK } from './app-config.js';
import {
  addDoc, collection, doc, getDoc, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

const TRACK_PIXEL_BASE = 'https://counseling.housingopps.org/api/track-open';

const DEFAULT_SUBJECT = 'Help Us Improve Our Housing Counseling — Quick Survey';
const DEFAULT_BODY    = (firstName, surveyUrl, pixelUrl) =>
  `<p>Dear ${firstName},</p>`
  + `<p>Thank you for working with Housing Opportunities, Inc.</p>`
  + `<p>The following survey contains questions <strong>only about our housing counseling services</strong>. `
  + `Your honest feedback helps us improve the quality of counseling we provide to every client.</p>`
  + `<p>It takes just a few minutes:</p>`
  + `<p><a href="${surveyUrl}" style="display:inline-block;background:#2563eb;color:#fff;padding:0.6rem 1.25rem;border-radius:6px;text-decoration:none;font-weight:600;">Complete Your Survey →</a></p>`
  + `<p style="font-size:0.85em;color:#64748b;">This link will expire in 30 days.</p>`
  + `<p>Thank you for your time.<br><br>Housing Opportunities, Inc.<br>`
  + `<a href="mailto:office@housingopps.org">office@housingopps.org</a></p>`
  + `<img src="${pixelUrl}" width="1" height="1" style="display:block;width:1px;height:1px;opacity:0;" alt="">`;

const DEFAULT_SUBJECT_STALE = "We'd Still Love Your Feedback — Quick Survey";
const DEFAULT_BODY_STALE    = (firstName, surveyUrl, pixelUrl) =>
  `<p>Dear ${firstName},</p>`
  + `<p>We know it's been some time since you worked with Housing Opportunities, Inc., and we appreciate your patience.</p>`
  + `<p>Even though time has passed, your experience still matters to us. The brief survey below <strong>only asks about our housing counseling services</strong>, and your honest feedback helps us grow as an organization and serve future clients better.</p>`
  + `<p>It takes just a few minutes:</p>`
  + `<p><a href="${surveyUrl}" style="display:inline-block;background:#2563eb;color:#fff;padding:0.6rem 1.25rem;border-radius:6px;text-decoration:none;font-weight:600;">Complete Your Survey →</a></p>`
  + `<p style="font-size:0.85em;color:#64748b;">This link will expire in 30 days.</p>`
  + `<p>Thank you for taking the time — we truly value your feedback.<br><br>Housing Opportunities, Inc.<br>`
  + `<a href="mailto:office@housingopps.org">office@housingopps.org</a></p>`
  + `<img src="${pixelUrl}" width="1" height="1" style="display:block;width:1px;height:1px;opacity:0;" alt="">`;

let _templateCache = null;

async function loadTemplate() {
  if (_templateCache) return _templateCache;
  try {
    const snap = await getDoc(doc(db, 'config', 'surveyEmailTemplate'));
    if (snap.exists()) {
      _templateCache = snap.data();
      return _templateCache;
    }
  } catch (_) {}
  return null;
}

export function detectProgramBlock(counselingType) {
  const t = (counselingType || '').toLowerCase();
  if (t === 'pre' || t.includes('pre-purchase') || t.includes('pre purchase')) return 'buyer-ready';
  if (t.includes('rent')) return 'rent-ready';
  return null;
}

// Creates a survey token, fires email + Chat notification.
// Returns { emailSent: bool, email: string } for inline confirmation.
export async function triggerSurveyClosure(clientId, client) {
  const programBlock = detectProgramBlock(client.counselingType);
  const clientEmail  = client.email || '';
  const expiresAt    = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  const tokenRef = await addDoc(collection(db, 'surveyTokens'), {
    clientId,
    clientName:     client.clientName    || '',
    email:          clientEmail,
    counselingType: client.counselingType || '',
    programBlock,
    counselor:      client.counselor     || '',
    expiresAt,
    used:           false,
    createdAt:      serverTimestamp(),
  });

  const surveyUrl   = `https://counseling.housingopps.org/survey.html?token=${tokenRef.id}`;
  const blockLabels = { 'buyer-ready': 'Buyer Ready', 'rent-ready': 'Rent Ready' };
  const addonNote   = programBlock && blockLabels[programBlock]
    ? ` + ${blockLabels[programBlock]} add-on` : ' (core only)';

  if (clientEmail && EMAIL_SERVICE_URL) {
    const firstName  = (client.clientName || '').split(' ')[0] || 'there';
    const pixelUrl   = `${TRACK_PIXEL_BASE}?token=${tokenRef.id}`;
    const tmpl       = await loadTemplate();

    // Detect stale files: last session (or intake) more than 120 days ago
    const refDateRaw = client.lastSessionDate || client.intakeDate;
    const refDate    = refDateRaw ? new Date(refDateRaw) : null;
    const isStale    = refDate && (Date.now() - refDate.getTime()) > 120 * 24 * 60 * 60 * 1000;

    const subject   = tmpl?.subject || (isStale ? DEFAULT_SUBJECT_STALE : DEFAULT_SUBJECT);
    const htmlBody  = tmpl?.htmlBody
      ? tmpl.htmlBody
          .replace(/\{firstName\}/g, firstName)
          .replace(/\{surveyUrl\}/g, surveyUrl)
          .replace(/\{pixelUrl\}/g,  pixelUrl)
      : isStale
        ? DEFAULT_BODY_STALE(firstName, surveyUrl, pixelUrl)
        : DEFAULT_BODY(firstName, surveyUrl, pixelUrl);

    fetch(EMAIL_SERVICE_URL, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        to:       clientEmail,
        cc:       'office@housingopps.org',
        subject,
        htmlBody,
      }),
    }).catch(() => {});
  }

  if (GOOGLE_CHAT_CLOSURE_WEBHOOK) {
    const outcome   = client.closureOutcomeCategory || client.closureOutcome || '—';
    const emailNote = clientEmail ? `Survey sent${addonNote}` : `No email on file — survey not sent`;
    const text = `🔒 *File Closed*\n`
      + `*Client:* ${client.clientName || '(unknown)'}\n`
      + `*Type:* ${client.counselingType || '—'}\n`
      + `*Counselor:* ${client.counselor || '—'}\n`
      + `*Outcome:* ${outcome}\n`
      + `*Survey:* ${emailNote}`;

    fetch(GOOGLE_CHAT_CLOSURE_WEBHOOK, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ text }),
    }).catch(() => {});
  }

  return { emailSent: !!clientEmail, email: clientEmail };
}
