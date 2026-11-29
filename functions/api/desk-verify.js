// GET /api/desk-verify?token=... - one-time token check for the ops server.
// The token is minted by desk-setup / desk-checkout / desk-confirm and stored
// in KV with the spec. Consumed on first read: a replayed token fails.
function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export async function onRequestGet({ request, env }) {
  const token = new URL(request.url).searchParams.get('token') || '';
  if (!token || !env.PILOTS) return json(404, { ok: false, error: 'invalid_token' });
  const key = 'provision-token:' + token;
  const stored = await env.PILOTS.get(key, 'json');
  if (!stored) return json(404, { ok: false, error: 'invalid_token' });
  await env.PILOTS.delete(key);
  if (stored.expiresAt && stored.expiresAt < Date.now()) return json(404, { ok: false, error: 'token_expired' });
  return json(200, { ok: true, pilotId: stored.pilotId, spec: stored.spec || null, plan: stored.plan || null, sessionId: stored.sessionId || null });
}
