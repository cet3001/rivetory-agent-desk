// Desk setup: GET the pilot record + cap state, POST to save + provision.
// GET /api/desk-setup?pilot=<id>
// POST /api/desk-setup { pilotId, plan, company, greeting, emergency,
//   afterHours, voiceId, techName, techNumber, booking, area }
//
// Guardrails (Cal, Nov 28): at most 3 concurrent free pilots. A free pilot
// past the cap becomes a waitlist entry instead of a desk. Paid pilots skip
// the cap and go through the exact same setup flow. A pilot that is already
// live is returned as-is: a retry or double-submit never creates a second desk.
const OPS_BASE = 'https://ops.rivetory.com';
const VOICES = [
  { id: 'eryn', name: 'Eryn', desc: 'Warm and steady', voiceId: 'DXFkLCBUTmvXpp2QwZjA', audio: '/assets/audio/voices/eryn.mp3' },
  { id: 'sarah', name: 'Sarah', desc: 'Calm and reassuring', voiceId: 'EXAVITQu4vr4xnSDxMaL', audio: '/assets/audio/voices/sarah.mp3' },
  { id: 'eric', name: 'Eric', desc: 'Smooth and trustworthy', voiceId: 'cjVigY5qzO86Huf0OWal', audio: '/assets/audio/voices/eric.mp3' },
  { id: 'roger', name: 'Roger', desc: 'Relaxed and friendly', voiceId: 'CwhRBWXzGAHq8TQ4Fs17', audio: '/assets/audio/voices/roger.mp3' },
];

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

// A KV record that says live is only trusted if the ops server agrees.
// A desk paused or torn down server-side must not keep showing as live,
// and the pilot must be able to save again and provision a fresh desk.
// Fail open (trust the record) if the ops server cannot be reached.
async function syncLiveState(env, pilotId, record) {
  if (record.status !== 'live' || !record.slug) return record;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(OPS_BASE + '/desk/status/' + record.slug, { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return record;
    const data = await res.json();
    if (data.live === false) {
      record.status = 'intake';
      record.deskNumber = null;
      record.assistantId = null;
      record.liveAt = null;
      await env.PILOTS.put('pilot:' + pilotId, JSON.stringify(record));
    }
  } catch { /* trust the record when the ops server cannot be reached */ }
  return record;
}

async function getCaps() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(OPS_BASE + '/desk/caps', { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

export async function onRequestGet({ request, env }) {
  const pilotId = new URL(request.url).searchParams.get('pilot') || '';
  if (!env.PILOTS) return json(500, { ok: false, error: 'pilots_store_not_configured' });
  const record = await env.PILOTS.get('pilot:' + pilotId, 'json');
  if (!record) return json(404, { ok: false, error: 'pilot_not_found' });
  await syncLiveState(env, pilotId, record);
  const caps = await getCaps();
  return json(200, { ok: true, pilot: record, caps, voices: VOICES });
}

export async function onRequestPost({ request, env }) {
  if (!env.PILOTS) return json(500, { ok: false, error: 'pilots_store_not_configured' });
  let body;
  try { body = await request.json(); } catch { return json(400, { ok: false, error: 'bad_json' }); }
  const pilotId = String(body.pilotId || '').trim();
  const record = await env.PILOTS.get('pilot:' + pilotId, 'json');
  if (!record) return json(404, { ok: false, error: 'pilot_not_found' });
  await syncLiveState(env, pilotId, record);
  if (record.status === 'live') {
    return json(200, { ok: true, status: 'live', deskNumber: record.deskNumber, assistantId: record.assistantId, slug: record.slug, plan: record.plan });
  }
  const plan = String(body.plan || '');
  if (['free', 'core', 'pro'].indexOf(plan) < 0) return json(400, { ok: false, error: 'bad_plan' });
  const voice = VOICES.find((v) => v.voiceId === String(body.voiceId || ''));
  if (!voice) return json(400, { ok: false, error: 'bad_voice' });
  const str = (v, max) => String(v || '').trim().slice(0, max);
  const company = str(body.company, 24);
  const greeting = str(body.greeting, 600);
  const emergency = str(body.emergency, 400);
  const afterHours = str(body.afterHours, 400);
  const techName = str(body.techName, 100);
  const techNumber = str(body.techNumber, 30);
  const booking = String(body.booking || record.booking || '');
  const area = str(body.area, 200);
  if (company.length < 2) return json(400, { ok: false, error: 'company_too_short' });
  if (greeting.length < 10) return json(400, { ok: false, error: 'greeting_too_short' });
  if (emergency.length < 10) return json(400, { ok: false, error: 'emergency_too_short' });
  if (techName.length < 2 || techNumber.replace(/\D/g, '').length < 7) return json(400, { ok: false, error: 'bad_tech' });
  if (['visit', 'callback', 'both'].indexOf(booking) < 0) return json(400, { ok: false, error: 'bad_booking' });
  if (area.length < 2) return json(400, { ok: false, error: 'bad_area' });

  // Save the edited script on the record first, so a retry never loses it.
  record.company = company; record.techName = techName; record.techNumber = techNumber;
  record.booking = booking; record.area = area; record.plan = plan;
  record.greeting = greeting; record.emergency = emergency; record.afterHours = afterHours;
  record.voiceId = voice.voiceId;
  await env.PILOTS.put('pilot:' + pilotId, JSON.stringify(record));

  if (plan === 'free') {
    const caps = await getCaps();
    if (!caps) return json(500, { ok: false, error: 'caps_unavailable' });
    if (caps.freeSlotsRemaining <= 0) {
      record.status = 'waitlist';
      record.waitlistAt = new Date().toISOString();
      await env.PILOTS.put('pilot:' + pilotId, JSON.stringify(record));
      return json(200, { ok: true, status: 'waitlist', freeSlotsRemaining: 0, activeFreePilots: caps.activeFreePilots });
    }
  } else if (record.paid !== true) {
    return json(200, { ok: true, status: 'needs_payment', plan });
  }

  // Provision: mint a one-time token carrying the spec, call the ops server.
  const spec = {
    pilotId, company, ownerName: record.name, ownerMobile: record.mobile, ownerEmail: record.email,
    serviceArea: area.split(',').map((s) => s.trim()).filter(Boolean),
    techName, techNumber, bookingMode: booking,
    greeting, emergencyDefinition: emergency, afterHoursMessage: afterHours,
    voiceId: voice.voiceId, plan, paid: record.paid === true,
  };
  const token = crypto.randomUUID();
  await env.PILOTS.put('provision-token:' + token, JSON.stringify({ pilotId, spec, expiresAt: Date.now() + 600000 }), { expirationTtl: 600 });
  record.status = 'provisioning';
  await env.PILOTS.put('pilot:' + pilotId, JSON.stringify(record));
  let res;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 25000);
    res = await fetch(OPS_BASE + '/desk/provision', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, pilotId }), signal: ctrl.signal,
    });
    clearTimeout(t);
  } catch {
    return json(500, { ok: false, error: 'provision_timeout', detail: 'The desk is still being built. Save again in a minute.' });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    record.status = 'intake';
    await env.PILOTS.put('pilot:' + pilotId, JSON.stringify(record));
    return json(500, { ok: false, error: 'provision_failed', detail: data.error || 'provisioning failed' });
  }
  record.status = 'live';
  record.assistantId = data.assistantId;
  record.deskNumber = data.deskNumber;
  record.slug = data.slug;
  record.liveAt = new Date().toISOString();
  await env.PILOTS.put('pilot:' + pilotId, JSON.stringify(record));
  return json(200, { ok: true, status: 'live', deskNumber: data.deskNumber, assistantId: data.assistantId, slug: data.slug, plan });
}
