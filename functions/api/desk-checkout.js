// POST /api/desk-checkout { pilotId, plan } - start a paid plan.
// Mints a one-time token and asks the ops server to open a Stripe Checkout
// session on Rivetory's own Stripe account (Core $297/mo, Pro $497/mo).
// The browser is redirected to Stripe; payment is confirmed by desk-confirm.
const OPS_BASE = 'https://ops.rivetory.com';

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export async function onRequestPost({ request, env }) {
  if (!env.PILOTS) return json(500, { ok: false, error: 'pilots_store_not_configured' });
  let body;
  try { body = await request.json(); } catch { return json(400, { ok: false, error: 'bad_json' }); }
  const pilotId = String(body.pilotId || '').trim();
  const plan = String(body.plan || '');
  if (['core', 'pro'].indexOf(plan) < 0) return json(400, { ok: false, error: 'bad_plan' });
  const record = await env.PILOTS.get('pilot:' + pilotId, 'json');
  if (!record) return json(404, { ok: false, error: 'pilot_not_found' });
  if (record.paid === true && record.plan === plan) return json(200, { ok: true, alreadyPaid: true });
  const token = crypto.randomUUID();
  await env.PILOTS.put('provision-token:' + token, JSON.stringify({ pilotId, plan, ownerEmail: record.email, company: record.company, expiresAt: Date.now() + 600000 }), { expirationTtl: 600 });
  let res;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    res = await fetch(OPS_BASE + '/desk/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, pilotId, plan, ownerEmail: record.email, company: record.company }), signal: ctrl.signal });
    clearTimeout(t);
  } catch { return json(500, { ok: false, error: 'checkout_timeout' }); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) return json(500, { ok: false, error: 'checkout_failed', detail: data.error || 'checkout failed' });
  record.stripeSessionId = data.sessionId;
  await env.PILOTS.put('pilot:' + pilotId, JSON.stringify(record));
  return json(200, { ok: true, checkoutUrl: data.checkoutUrl, sessionId: data.sessionId });
}
