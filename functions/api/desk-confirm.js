// GET /api/desk-confirm?pilot=<id>&session_id=<sid> - confirm a Stripe
// payment after the buyer returns from Checkout. The ops server retrieves
// the session from Stripe and checks payment_status + the pilot id. Only
// then is the pilot marked paid, which unlocks provisioning without a cap.
const OPS_BASE = 'https://ops.rivetory.com';

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export async function onRequestGet({ request, env }) {
  if (!env.PILOTS) return json(500, { ok: false, error: 'pilots_store_not_configured' });
  const url = new URL(request.url);
  const pilotId = url.searchParams.get('pilot') || '';
  const sessionId = url.searchParams.get('session_id') || '';
  if (!pilotId || !sessionId) return json(400, { ok: false, error: 'missing_params' });
  const record = await env.PILOTS.get('pilot:' + pilotId, 'json');
  if (!record) return json(404, { ok: false, error: 'pilot_not_found' });
  if (record.paid === true && record.stripeSessionId === sessionId) return json(200, { ok: true, paid: true, plan: record.plan });
  const token = crypto.randomUUID();
  await env.PILOTS.put('provision-token:' + token, JSON.stringify({ pilotId, sessionId, expiresAt: Date.now() + 600000 }), { expirationTtl: 600 });
  let res;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    res = await fetch(OPS_BASE + '/desk/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, pilotId, sessionId }), signal: ctrl.signal });
    clearTimeout(t);
  } catch { return json(500, { ok: false, error: 'confirm_timeout' }); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) return json(500, { ok: false, error: 'confirm_failed', detail: data.error || 'confirm failed' });
  if (data.paid) {
    record.paid = true;
    record.plan = data.plan || record.plan;
    record.stripeSessionId = sessionId;
    await env.PILOTS.put('pilot:' + pilotId, JSON.stringify(record));
    return json(200, { ok: true, paid: true, plan: record.plan });
  }
  return json(200, { ok: true, paid: false });
}
