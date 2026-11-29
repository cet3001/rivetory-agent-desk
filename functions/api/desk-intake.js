// POST /api/desk-intake - store a pilot request in KV so the setup page can
// prefill the script + voice form. The Sitewhip mail endpoint stays the
// source of truth for the inbox email; this is only the setup-page store.
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export async function onRequestPost({ request, env }) {
  if (!env.PILOTS) return json(500, { ok: false, error: 'pilots_store_not_configured' });
  let body;
  try { body = await request.json(); } catch { return json(400, { ok: false, error: 'bad_json' }); }
  const pilotId = String(body.pilotId || '').trim();
  if (!/^[0-9a-z-]{8,64}$/i.test(pilotId)) return json(400, { ok: false, error: 'bad_pilot_id' });
  const booking = String(body.booking || '');
  if (['visit', 'callback', 'both'].indexOf(booking) < 0) return json(400, { ok: false, error: 'bad_booking' });
  const str = (v, max) => String(v || '').trim().slice(0, max);
  const key = 'pilot:' + pilotId;
  const existing = await env.PILOTS.get(key, 'json');
  if (existing && (existing.status === 'live' || existing.status === 'provisioning')) {
    return json(200, { ok: true, id: pilotId, existing: true });
  }
  const record = {
    pilotId,
    company: str(body.company, 100),
    name: str(body.name, 100),
    mobile: str(body.mobile, 30),
    email: str(body.email, 120),
    area: str(body.area, 200),
    techName: str(body.techName, 100),
    techNumber: str(body.techNumber, 30),
    booking,
    status: 'intake',
    plan: null,
    paid: false,
    createdAt: new Date().toISOString(),
  };
  if (record.company.length < 2 || record.name.length < 2 || record.mobile.length < 7 || record.email.indexOf('@') < 1) {
    return json(400, { ok: false, error: 'missing_fields' });
  }
  await env.PILOTS.put(key, JSON.stringify(record));
  return json(200, { ok: true, id: pilotId });
}
