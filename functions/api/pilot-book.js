// Create a setup-call booking from the pilot form, via the Cal.com API v2.
// POST /api/pilot-book
// Body: { start, name, email, timeZone, company, mobile, idempotencyKey }
// Reads CALCOM_API_KEY and CALCOM_EVENT_TYPE_ID from the Pages env.
// Until both are set this answers 503 { ok:false, error:'booking_not_configured' }
// and the pilot page falls back to the embedded Cal.com booker.
//
// Double-booking guard, two layers:
//   1. The caller sends one idempotency key per form submission (generated
//      once in the browser and reused across retries). It is forwarded as
//      the Idempotency-Key header on the Cal.com call.
//   2. Before creating, this handler lists the attendee's bookings in the
//      same window; if one already exists at the same start time it returns
//      that booking instead of creating a second one. If the list call
//      fails the create still goes ahead with the idempotency header, so a
//      list outage never blocks a real booking.
//
// API shape (Cal.com API v2, documented; verify live when the key lands):
//   POST https://api.cal.com/v2/bookings
//   headers: Authorization: Bearer <key>, cal-api-version: 2024-08-13,
//            Idempotency-Key: <key>
//   body: { eventTypeId, start, attendee: { name, email, timeZone },
//           metadata: { source, company, mobile } }
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function onRequestPost({ request, env }) {
  if (!env.CALCOM_API_KEY || !env.CALCOM_EVENT_TYPE_ID)
    return json(503, { ok: false, error: 'booking_not_configured' });
  let d;
  try { d = await request.json(); } catch { return json(400, { ok: false, error: 'bad_json' }); }
  const start = String(d.start || '');
  const name = String(d.name || '').trim().slice(0, 80);
  const email = String(d.email || '').trim().slice(0, 200);
  const timeZone = String(d.timeZone || 'America/Boise').slice(0, 60);
  const company = String(d.company || '').trim().slice(0, 120);
  const mobile = String(d.mobile || '').trim().slice(0, 40);
  const idempotencyKey = String(d.idempotencyKey || '').trim().slice(0, 100);
  if (!start || Number.isNaN(Date.parse(start))) return json(400, { ok: false, error: 'bad_start' });
  if (name.length < 2) return json(400, { ok: false, error: 'bad_name' });
  if (!EMAIL_RE.test(email)) return json(400, { ok: false, error: 'bad_email' });
  if (!idempotencyKey) return json(400, { ok: false, error: 'bad_idempotency_key' });

  const headers = {
    Authorization: `Bearer ${env.CALCOM_API_KEY}`,
    'Content-Type': 'application/json',
    'cal-api-version': '2024-08-13',
    'Idempotency-Key': idempotencyKey,
  };

  // Layer 2: return an existing booking at the same start instead of a duplicate.
  try {
    const qs = new URLSearchParams({ attendeeEmail: email, take: '50' });
    const list = await fetch(`https://api.cal.com/v2/bookings?${qs}`, { headers });
    if (list.ok) {
      const body = await list.json().catch(() => ({}));
      const items = (body.data && (body.data.bookings || body.data)) || [];
      const existing = (Array.isArray(items) ? items : []).find(
        (b) => b && (b.startTime || b.start) && new Date(b.startTime || b.start).getTime() === new Date(start).getTime() && b.status !== 'cancelled'
      );
      if (existing) return json(200, { ok: true, duplicate: true, booking: { uid: existing.uid, start: existing.startTime || existing.start } });
    }
  } catch { /* list failure never blocks the create */ }

  let res;
  try {
    res = await fetch('https://api.cal.com/v2/bookings', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        eventTypeId: Number(env.CALCOM_EVENT_TYPE_ID),
        start,
        attendee: { name, email, timeZone },
        metadata: { source: 'rivetory-pilot-form', company, mobile },
      }),
    });
  } catch {
    return json(502, { ok: false, error: 'cal_unreachable' });
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return json(502, { ok: false, error: 'cal_error', status: res.status, detail: (body && (body.message || body.error)) || undefined });
  const data = body.data || body;
  return json(200, { ok: true, booking: { uid: data.uid, start: data.startTime || data.start || start } });
}

export const onRequestGet = () => new Response('Method Not Allowed', { status: 405 });
