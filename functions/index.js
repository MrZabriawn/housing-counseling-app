'use strict';

const { onRequest }        = require('firebase-functions/v2/https');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const admin = require('firebase-admin');
const https = require('https');

admin.initializeApp();
const db = admin.firestore();

// ── Public stats endpoint ──────────────────────────────────────────────────────

const STATS_ALLOWED_ORIGINS = [
  'https://housingopps.org',
  'https://www.housingopps.org',
  'https://housingopps.webflow.io',
];

// Per-months cache: months → { data, computedAt }
const _statsCache = new Map();
const STATS_CACHE_TTL_MS = 60 * 60 * 1000;

/**
 * GET /api/public-stats?months=12
 * Returns aggregate counseling stats for the rolling window ending today.
 * Public, read-only, no auth required. No personal data returned.
 */
exports.publicStats = onRequest(
  { cors: STATS_ALLOWED_ORIGINS, invoker: 'public' },
  async (req, res) => {
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

    const raw    = parseInt(req.query.months, 10);
    const months = Number.isFinite(raw) && raw >= 1 && raw <= 36 ? raw : 12;

    const now = Date.now();
    const cached = _statsCache.get(months);
    if (cached && (now - cached.computedAt) < STATS_CACHE_TTL_MS) {
      return res.json(cached.data);
    }

    try {
      const periodEnd   = new Date();
      const periodStart = new Date(periodEnd);
      periodStart.setMonth(periodStart.getMonth() - months);

      const { Timestamp } = admin.firestore;
      const [sessSnap, clientSnap] = await Promise.all([
        db.collectionGroup('sessions')
          .where('date', '>=', Timestamp.fromDate(periodStart))
          .where('date', '<=', Timestamp.fromDate(periodEnd))
          .get(),
        db.collection('clients')
          .where('closureDate', '>=', Timestamp.fromDate(periodStart))
          .where('closureDate', '<=', Timestamp.fromDate(periodEnd))
          .get(),
      ]);

      let sessionCount = 0;
      const households = new Set();

      for (const docSnap of sessSnap.docs) {
        const s = docSnap.data();
        if (s.deleted) continue;
        sessionCount++;
        households.add(docSnap.ref.parent.parent.id);
      }

      // Sum direct assistance (grants, forgivable loans, etc.) — exclude purchase prices
      let outcomeValue = 0;
      for (const docSnap of clientSnap.docs) {
        const c = docSnap.data();
        if (c.deleted || c.status !== 'closed') continue;
        if (c.closureAwardType !== 'Direct Assistance') continue;
        if ((c.closureOutcome || '').startsWith('Purchased')) continue;
        outcomeValue += Number(c.closureOutcomeValue) || 0;
      }

      const data = {
        sessions:     sessionCount,
        households:   households.size,
        outcomeValue: Math.round(outcomeValue * 100) / 100,
        periodStart:  periodStart.toISOString().split('T')[0],
        periodEnd:    periodEnd.toISOString().split('T')[0],
        updatedAt:    new Date().toISOString(),
      };

      _statsCache.set(months, { data, computedAt: now });
      return res.json(data);
    } catch (err) {
      console.error('publicStats query failed:', err.message, err.code);
      return res.status(500).json({ error: 'Stats unavailable' });
    }
  }
);

/**
 * Fires when a new workshopRegistration document is created.
 * Posts a summary card to the Google Chat space via webhook.
 */
/**
 * Called by the registration page immediately after writing the reg doc.
 * POST /api/workshop-registered  { regId: "<doc id>" }
 */
exports.workshopRegistered = onRequest(
  { secrets: ['GCHAT_WORKSHOP_WEBHOOK'], cors: true, invoker: 'public' },
  async (req, res) => {
    if (req.method !== 'POST') return res.status(405).end();

    const { regId } = req.body || {};
    if (!regId || typeof regId !== 'string') return res.status(400).json({ error: 'Missing regId' });

    const webhookUrl = (process.env.GCHAT_WORKSHOP_WEBHOOK || '').trim();
    if (!webhookUrl) return res.status(200).json({ ok: true }); // silent no-op if not configured

    try {
      const regDoc = await db.collection('workshopRegistrations').doc(regId).get();
      if (!regDoc.exists) return res.status(404).json({ error: 'Registration not found' });

      const reg = regDoc.data();
      let workshopTitle = reg.workshopId || '';
      let locationLabel = reg.locationId || '';
      let seatsLeft = null;

      try {
        const wsDoc = await db.collection('workshops').doc(reg.workshopId).get();
        if (wsDoc.exists) {
          const ws = wsDoc.data();
          workshopTitle = ws.title || workshopTitle;
          const loc = (ws.locations || []).find(l => l.id === reg.locationId);
          if (loc) {
            locationLabel = loc.label || locationLabel;
            const filled = loc.seatCount || 0;
            const cap    = loc.cap    || 0;
            if (cap) seatsLeft = cap - filled;
          }
        }
      } catch (_) {}

      const name  = [reg.firstName, reg.lastName].filter(Boolean).join(' ') || 'Unknown';
      const city  = reg.city ? ` · ${reg.city}` : '';
      const seats = seatsLeft !== null ? `\n*Seats remaining:* ${seatsLeft} at ${locationLabel}` : '';
      const text  = `*New HOME School registration* 🏡\n*Workshop:* ${workshopTitle}\n*Name:* ${name}${city}\n*Location:* ${locationLabel}${seats}`;

      await postJson(webhookUrl, { text });
      return res.json({ ok: true });
    } catch (err) {
      console.error('workshopRegistered notify failed:', err.message);
      return res.status(500).json({ error: 'Notification failed' });
    }
  }
);

function postJson(url, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = https.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
    }, res => {
      res.resume();
      res.on('end', resolve);
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

// ── PayOpps placement consumer ────────────────────────────────────────────────
//
// PayOpps writes to payoppsPlacements/{clientId}_{tenantId} whenever a manager
// links a tenancy to a counseling client, and again nightly for any changes.
// This trigger picks that up and applies it to the rentList row.

// Fields PayOpps owns. We skip processing if none of them changed — that means
// the write was our own write-back (applied/appliedAt/appliedTo/skippedReason),
// which would otherwise cause an infinite loop.
const PAYOPPS_OWNED_FIELDS = [
  'clientId', 'tenantId', 'propertyId', 'propertyAddress',
  'monthlyRentAgreed', 'placedMoveInDate', 'suggestedStatus',
  'tenancyStatus', 'tenancyEnded', 'complete', 'missing', 'restricted',
];

function payoppsFieldsChanged(before, after) {
  return PAYOPPS_OWNED_FIELDS.some(
    f => JSON.stringify(before[f]) !== JSON.stringify(after[f])
  );
}

exports.applyPayOppsPlacement = onDocumentWritten(
  { document: 'payoppsPlacements/{id}' },
  async (event) => {
    const afterSnap = event.data.after;
    if (!afterSnap.exists) return; // deletion — nothing to do

    const after  = afterSnap.data();
    const before = event.data.before.exists ? event.data.before.data() : {};

    // Skip our own write-back; only process when PayOpps changed something real.
    if (event.data.before.exists && !payoppsFieldsChanged(before, after)) return;

    const placementRef = afterSnap.ref;
    const { clientId, tenancyEnded, complete, suggestedStatus, missing } = after;

    const writeBack = (fields) =>
      placementRef.update({ ...fields, appliedAt: admin.firestore.FieldValue.serverTimestamp() });

    if (!clientId) {
      return writeBack({ applied: false, skippedReason: 'no_client_id' });
    }

    // Tenancy has already ended — record it, don't place
    if (tenancyEnded === true) {
      return writeBack({ applied: false, skippedReason: 'tenancy_ended' });
    }

    // Placement data is incomplete — can't flip status to placed
    if (!complete || suggestedStatus !== 'Placed') {
      const reason = complete ? 'no_suggested_status' : `incomplete:${(missing || []).join(',')}`;
      return writeBack({ applied: false, skippedReason: reason });
    }

    // Find the most recent non-inactive rentList row for this client
    let rrSnap;
    try {
      rrSnap = await db.collection('rentList')
        .where('clientId', '==', clientId)
        .where('status', 'in', ['waitlisted', 'placed'])
        .get();
    } catch (err) {
      console.error('applyPayOppsPlacement: rentList query failed', clientId, err.message);
      return writeBack({ applied: false, skippedReason: 'query_error' });
    }

    if (rrSnap.empty) {
      // Client was housed through PayOpps but never added to Rent Ready.
      // Don't create a row — flag it for a counselor to handle.
      return writeBack({ applied: false, skippedReason: 'no_rent_list_row' });
    }

    // Multiple rows: take the most recently enrolled
    const rrDoc = rrSnap.docs.reduce((latest, d) => {
      const a = latest.data().enrolledAt?.toMillis?.() || 0;
      const b = d.data().enrolledAt?.toMillis?.() || 0;
      return b > a ? d : latest;
    });

    // Build the update — map PayOpps' "Placed" to our stored enum value
    const moveInStr = after.placedMoveInDate || '';
    const rrUpdate = {
      status:            'placed',
      propertyAddress:   after.propertyAddress   || '',
      monthlyRentAgreed: after.monthlyRentAgreed  ?? null,
      placedMoveInDate:  moveInStr ? new Date(moveInStr + 'T12:00:00') : null,
      _placedViaPayOpps: true,
      updatedAt:         admin.firestore.FieldValue.serverTimestamp(),
    };

    try {
      await db.collection('rentList').doc(rrDoc.id).update(rrUpdate);
    } catch (err) {
      console.error('applyPayOppsPlacement: rentList update failed', rrDoc.id, err.message);
      return writeBack({ applied: false, skippedReason: 'write_error' });
    }

    return writeBack({ applied: true, appliedTo: rrDoc.id });
  }
);

// Qrew status values this endpoint accepts, all map directly to Housing statuses.
const QREW_TO_HOUSING = {
  er_review:    'er_review',
  repair_ready: 'repair_ready',
  complete:     'complete',
};

/**
 * Leg 1 — Receive status pushes from Qrew.
 *
 * POST /api/qrew-status-update
 * Header:  X-Api-Key: <shared secret>
 * Body:    { housingRecordId, status, _syncSource: "qrew" }
 * Returns: { ok: true }
 */
exports.qrewStatusUpdate = onRequest(
  { secrets: ['QREW_SYNC_API_KEY'], cors: false, invoker: 'public' },
  async (req, res) => {
    const expectedKey = (process.env.QREW_SYNC_API_KEY || '').trim();

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const providedKey = (req.headers['x-api-key'] || '').trim();
    if (!expectedKey || providedKey !== expectedKey) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { housingRecordId, status, _syncSource } = req.body || {};

    if (_syncSource !== 'qrew') {
      return res.status(400).json({ error: 'Invalid _syncSource — expected "qrew"' });
    }
    if (!housingRecordId || typeof housingRecordId !== 'string') {
      return res.status(400).json({ error: 'Missing or invalid housingRecordId' });
    }
    const housingStatus = QREW_TO_HOUSING[status];
    if (!housingStatus) {
      return res.status(400).json({ error: `Invalid status "${status}". Accepted: ${Object.keys(QREW_TO_HOUSING).join(', ')}` });
    }

    try {
      await db.collection('higWaitlist').doc(housingRecordId).update({
        status:      housingStatus,
        _syncSource: 'qrew',
        updatedAt:   admin.firestore.FieldValue.serverTimestamp(),
      });
      return res.json({ ok: true });
    } catch (err) {
      if (err.code === 5 || err.code === 'not-found') {
        return res.status(404).json({ error: 'Housing record not found' });
      }
      if (err.code === 3) {
        return res.status(400).json({ error: 'Invalid housingRecordId' });
      }
      console.error('qrewStatusUpdate: Firestore update failed', housingRecordId);
      return res.status(500).json({ error: 'Update failed' });
    }
  }
);

// ── Survey email open tracking pixel ──────────────────────────────────────────
// GET /api/track-open?token=TOKEN_ID
// Stamps emailOpenedAt on the surveyToken doc, returns a 1×1 transparent GIF.
// Many email clients block remote images; this fires when images are displayed.

const TRANSPARENT_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'
);

exports.trackEmailOpen = onRequest(
  { cors: false, invoker: 'public' },
  async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.set('Content-Type', 'image/gif');

    const tokenId = (req.query.token || '').trim();
    if (tokenId) {
      try {
        const ref = db.collection('surveyTokens').doc(tokenId);
        const snap = await ref.get();
        if (snap.exists && !snap.data().emailOpenedAt) {
          await ref.update({ emailOpenedAt: admin.firestore.FieldValue.serverTimestamp() });
        }
      } catch (_) { /* silent — pixel still returns */ }
    }

    res.send(TRANSPARENT_GIF);
  }
);
