import { db } from './firebase-config.js';
import { EMAIL_SERVICE_URL, GOOGLE_CHAT_CLOSURE_WEBHOOK } from './app-config.js';
import {
  addDoc, collection, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';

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
    const firstName = (client.clientName || '').split(' ')[0] || 'there';
    const htmlBody  = `<p>Dear ${firstName},</p>`
      + `<p>Thank you for working with Housing Opportunities, Inc. As part of our commitment to continuous improvement, we'd like to hear about your experience.</p>`
      + `<p>Please take a few minutes to complete our brief satisfaction survey:</p>`
      + `<p><a href="${surveyUrl}" style="display:inline-block;background:#2563eb;color:#fff;padding:0.6rem 1.25rem;border-radius:6px;text-decoration:none;font-weight:600;">Complete Your Survey →</a></p>`
      + `<p style="font-size:0.85em;color:#64748b;">This link will expire in 30 days.</p>`
      + `<p>Thank you for your time.<br><br>Housing Opportunities, Inc.<br><a href="mailto:office@housingopps.org">office@housingopps.org</a></p>`;

    fetch(EMAIL_SERVICE_URL, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        to:       clientEmail,
        cc:       'office@housingopps.org',
        subject:  'Housing Opportunities — Your Feedback Matters',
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
