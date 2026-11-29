// Next open setup-call slots for the pilot form, via the Cal.com API v2.
// GET /api/pilot-slots?days=7
// Reads CALCOM_API_KEY and CALCOM_EVENT_TYPE_ID from the Pages env.
// Until both are set this answers 503 { ok:false, error:'booking_not_configured' }
// and the pilot page falls back to the embedded Cal.com booker, so the
// page works with or without the key.
//
// API shape (Cal.com API v2, documented; verify live when the key lands):
//   GET https://api.cal.com/v2/slots/available?eventTypeId=&startTime=&endTime=
//   headers: Authorization: Bearer <key>, cal-api-version: 2024-08-13
//   response: { status:'success', data: { slots: { 'YYYY-MM-DD': [{ time }] } } }
// The response shape varies by version, so this handler normalizes the
// three shapes seen in the docs: data.slots as an object keyed by date,
// data.slots as an array of { start, end } or { time }, and data as an array.
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function normalizeSlots(data) {
  const out = [];
  const push = (start, end) => {
    if (!start) return;
    out.push({ start, end: end || start });
  };
  if (!data) return out;
  const slots = data.slots !== undefined ? data.slots : data;
  if (Array.isArray(slots)) {
    for (const s of slots) {
      if (typeof s === 'string') push(s);
      else if (s) push(s.start || s.time, s.end);
    }
  } else if (slots && typeof slots === 'object') {
    for (const day of Object.values(slots)) {
      if (!Array.isArray(day)) continue;
      for (const s of day) {
        if (typeof s === 'string') push(s);
        else if (s) push(s.start || s.time, s.end);
      }
    }
  }
  out.sort((a, b) => new Date(a.start) - new Date(b.start));
  return out;
}

export async function onRequestGet({ request, env }) {
  if (!env.CALCOM_API_KEY || !env.CALCOM_EVENT_TYPE_ID)
    return json(503, { ok: false, error: 'booking_not_configured' });
  const url = new URL(request.url);
  const days = Math.min(Math.max(parseInt(url.searchParams.get('days') || '7', 10) || 7, 1), 14);
  const start = new Date();
  const end = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const qs = new URLSearchParams({
    eventTypeId: String(env.CALCOM_EVENT_TYPE_ID),
    startTime: start.toISOString(),
    endTime: end.toISOString(),
  });
  let res;
  try {
    res = await fetch(`https://api.cal.com/v2/slots/available?${qs}`, {
      headers: { Authorization: `Bearer ${env.CALCOM_API_KEY}`, 'cal-api-version': '2024-08-13' },
    });
  } catch {
    return json(502, { ok: false, error: 'cal_unreachable' });
  }
  if (!res.ok) return json(502, { ok: false, error: 'cal_error', status: res.status });
  const body = await res.json().catch(() => ({}));
  return json(200, { ok: true, slots: normalizeSlots(body.data) });
}

export const onRequestPost = () => new Response('Method Not Allowed', { status: 405 });
