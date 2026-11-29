// Cal.com webhook receiver for rivetory.com.
// URL: https://rivetory.com/api/calcom-webhook
// Subscribe in Cal.com (Settings, Developer, Webhooks) to:
//   BOOKING_CREATED, BOOKING_RESCHEDULED, BOOKING_CANCELLED,
//   MEETING_STARTED, MEETING_ENDED
// with a secret. Set that secret as the CALCOM_WEBHOOK_SECRET Pages
// secret on the rivetory-agent-desk project. Until it is set this
// endpoint answers 503 so Cal.com keeps retrying; it never processes
// an unverified payload.
//
// Verification: Cal.com signs each delivery with X-Cal-Signature-256,
// the hex HMAC-SHA256 of the raw body keyed with the webhook secret.
// Verified with a constant-time compare. Fails closed.
//
// What each event does:
//   BOOKING_CREATED: sends the owner a prep note (what to have ready)
//     and logs the booking plus a draft fact sheet to
//     services@rivetory.com. Mail goes through the Sitewhip mail
//     endpoint (functions/api/rivetory-pilot.js on sitewhip.com),
//     authenticated with RIVETORY_INTERNAL_TOKEN. That endpoint is the
//     verified sending path; this project holds no Resend key.
//   BOOKING_RESCHEDULED / BOOKING_CANCELLED: inbox log only.
//   MEETING_STARTED / MEETING_ENDED: inbox log only.
// All other triggers: acknowledged, ignored.
const MAIL_ENDPOINT = 'https://www.sitewhip.com/api/rivetory-pilot';
const INBOX = 'services@rivetory.com';

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(secret, raw) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sendMail(env, { to, prospectEmail, subject, text }) {
  const res = await fetch(MAIL_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Rivetory-Internal': env.RIVETORY_INTERNAL_TOKEN },
    body: JSON.stringify({ kind: 'mail', to, prospectEmail, subject, text }),
  });
  return res.ok;
}

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== '') out[k] = obj[k];
  return out;
}

function fmtWhen(start, end, timeZone) {
  try {
    const opts = { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: timeZone || 'America/Boise' };
    const s = new Intl.DateTimeFormat('en-US', opts).format(new Date(start));
    const e = end ? new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: timeZone || 'America/Boise' }).format(new Date(end)) : '';
    return e ? `${s} to ${e}` : s;
  } catch {
    return String(start || '');
  }
}

function draftFactSheet(payload) {
  const responses = payload.responses || payload.bookingResponses || {};
  const answers = [];
  for (const [k, v] of Object.entries(responses)) {
    const val = (v && typeof v === 'object' && 'value' in v) ? v.value : v;
    if (val !== undefined && val !== null && String(val).trim() !== '') answers.push(`${k}: ${val}`);
  }
  const meta = payload.metadata || {};
  for (const [k, v] of Object.entries(meta)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') answers.push(`${k}: ${v}`);
  }
  const lines = [
    `Company: ${payload.company || payload.eventTitle || '(from booking answers)'}`,
    `Contact: ${(payload.attendees && payload.attendees[0] && payload.attendees[0].name) || '(not given)'}`,
    `Email: ${(payload.attendees && payload.attendees[0] && payload.attendees[0].email) || '(not given)'}`,
  ];
  if (answers.length) lines.push('', 'Booking answers:', ...answers.map((a) => `- ${a}`));
  lines.push('', 'Still to confirm on the call: services, service area, hours, emergency rules, response time, on-call tech number, how jobs are booked, where summaries go.');
  return lines.join('\n');
}

export async function onRequestPost({ request, env }) {
  if (!env.CALCOM_WEBHOOK_SECRET) return json(503, { ok: false, error: 'webhook_not_configured' });
  if (!env.RIVETORY_INTERNAL_TOKEN) return json(503, { ok: false, error: 'mail_not_configured' });

  const raw = await request.text();
  const signature = request.headers.get('X-Cal-Signature-256') || '';
  const expected = await hmacHex(env.CALCOM_WEBHOOK_SECRET, raw);
  if (!signature || !timingSafeEqual(signature.toLowerCase(), expected.toLowerCase()))
    return json(401, { ok: false, error: 'bad_signature' });

  let payload;
  try { payload = JSON.parse(raw); } catch { return json(400, { ok: false, error: 'bad_json' }); }

  const trigger = payload.triggerEvent || payload.type || '';
  const attendee = (payload.attendees && payload.attendees[0]) || payload.attendee || {};
  const prospectEmail = attendee.email || payload.email || '';
  const name = attendee.name || payload.name || 'there';
  const firstName = String(name).split(/\s+/)[0] || 'there';
  const when = fmtWhen(payload.startTime || payload.start, payload.endTime || payload.end, attendee.timeZone || payload.timeZone);
  const uid = payload.uid || payload.bookingUid || '';
  const cancelLink = (payload.links && payload.links.cancel) || '';
  const rescheduleLink = (payload.links && payload.links.reschedule) || '';

  if (trigger === 'BOOKING_CREATED') {
    const prepText = [
      `Hi ${firstName},`,
      '',
      `Your Rivetory setup call is booked for ${when}.`,
      '',
      'What to have ready (five things, and the call is done):',
      '1. Your service area and the towns you cover',
      '2. Your hours and your after-hours rule',
      '3. Your on-call tech\u2019s name and number',
      '4. How you want jobs booked: a visit time, a callback window, or both',
      '5. Where summaries should go: your mobile number and email',
      '',
      'On the call we build your fact sheet, connect your line and test the desk with you. Then the 14-day pilot starts.',
      '',
      'You keep your number. Nothing changes for your customers, and calls forward to the desk only when you set it.',
      '',
      cancelLink ? `Need to move it? Reschedule or cancel here: ${rescheduleLink || cancelLink}` : '',
      '',
      'Rivetory Agent Desk',
      'services@rivetory.com, (208) 510-0776',
    ].filter((l) => l !== '').join('\n');

    const inboxText = [
      'Cal.com booking created for a Rivetory setup call.',
      '',
      `When: ${when}`,
      `Attendee: ${name} (${prospectEmail || 'no email given'})`,
      `Booking UID: ${uid || '(not given)'}`,
      `Event: ${payload.title || payload.eventTitle || '(not given)'}`,
      '',
      'Draft fact sheet from the booking:',
      draftFactSheet({ ...payload, company: (payload.metadata && payload.metadata.company) || '' }),
      '',
      'Next step: prep for the call with the five things above, then build the desk within one business day of the call.',
    ].join('\n');

    const okPrep = prospectEmail ? await sendMail(env, { to: prospectEmail, prospectEmail, subject: 'Your Rivetory setup call is booked, here is what to have ready', text: prepText }) : true;
    const okInbox = await sendMail(env, { to: INBOX, prospectEmail, subject: `Setup call booked: ${name} (${when})`, text: inboxText });
    if (!okPrep || !okInbox) return json(502, { ok: false, error: 'send_failed' });
    return json(200, { ok: true, event: trigger });
  }

  if (trigger === 'BOOKING_RESCHEDULED' || trigger === 'BOOKING_CANCELLED') {
    const verb = trigger === 'BOOKING_RESCHEDULED' ? 'rescheduled' : 'cancelled';
    const inboxText = [
      `Cal.com booking ${verb} for a Rivetory setup call.`,
      '',
      `When: ${when}`,
      `Attendee: ${name} (${prospectEmail || 'no email given'})`,
      `Booking UID: ${uid || '(not given)'}`,
      trigger === 'BOOKING_RESCHEDULED' ? 'Action: confirm the new time with the owner if the prep note needs re-sending.' : 'Action: none, unless the owner rebooks. The pilot form at rivetory.com/start-a-pilot stays open to them.',
    ].join('\n');
    const okInbox = await sendMail(env, { to: INBOX, prospectEmail, subject: `Setup call ${verb}: ${name} (${when})`, text: inboxText });
    if (!okInbox) return json(502, { ok: false, error: 'send_failed' });
    return json(200, { ok: true, event: trigger });
  }

  if (trigger === 'MEETING_STARTED' || trigger === 'MEETING_ENDED') {
    const verb = trigger === 'MEETING_STARTED' ? 'started' : 'ended';
    const inboxText = [
      `Rivetory setup call ${verb}.`,
      '',
      `When: ${when}`,
      `Attendee: ${name} (${prospectEmail || 'no email given'})`,
      `Booking UID: ${uid || '(not given)'}`,
      trigger === 'MEETING_ENDED' ? 'Action: build the desk within one business day and text the owner the moment it is live.' : '',
    ].filter((l) => l !== '').join('\n');
    const okInbox = await sendMail(env, { to: INBOX, prospectEmail, subject: `Setup call ${verb}: ${name}`, text: inboxText });
    if (!okInbox) return json(502, { ok: false, error: 'send_failed' });
    return json(200, { ok: true, event: trigger });
  }

  return json(200, { ok: true, ignored: true, event: trigger });
}

export const onRequestGet = () => new Response('Method Not Allowed', { status: 405 });
