// Sales agents: PINs, sessions, commission maths and the Sheet tabs they live in.
// Agents only ever reach the Agents, Leads, Commissions and Activity tabs, through the
// whitelisted 'rows' / 'append' / 'update' actions in sheet/apps-script.gs.
const crypto = require('crypto');
const { env } = require('./_lib');

// ---- commission (agreed Dec 2026) ----
// Net margin = profit in naira from the Costs tab, minus extra costs on that car (inspection, transport, repairs, papers).
// Buyer agent 15%, finder 10% (25% if one agent did both). ₦100k minimum per agent on deals that net at least ₦1m.
const RATES = { buyer: 0.15, finder: 0.1 };
const MIN_PAYOUT = 100000, MIN_PAYOUT_FROM = 1000000;

function commissions(net, buyer, finder) {
  const out = [];
  const add = (agent, role) => {
    if (!agent) return;
    let amount = Math.round(net * RATES[role]);
    if (net >= MIN_PAYOUT_FROM) amount = Math.max(amount, MIN_PAYOUT);
    out.push({ agent, role, rate: RATES[role], amount: Math.max(0, amount) });
  };
  add(buyer, 'buyer');
  add(finder, 'finder');
  return out;
}

// ---- PINs ----
const newPin = () => String(crypto.randomInt(0, 1e6)).padStart(6, '0');
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(String(pin), salt, 32).toString('hex');
}
function checkPin(pin, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const got = crypto.scryptSync(String(pin), salt, 32);
  return crypto.timingSafeEqual(got, Buffer.from(hash, 'hex'));
}

// ---- sessions: a signed cookie; a PIN reset (new PIN version) signs every old session out ----
const SESSION_DAYS = 30;
// AGENT_SECRET (optional) lets you sign every agent out on its own, without touching the bot's secret.
const key = () => crypto.createHmac('sha256', env('AGENT_SECRET') || env('CRON_SECRET')).update('agent-session').digest();
function signSession(code, ver, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ c: code, v: String(ver), e: now + SESSION_DAYS * 864e5 })).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', key()).update(body).digest('base64url');
}
function readSession(token, now = Date.now()) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', key()).update(body).digest('base64url');
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString());
    return s.e > now ? s : null;
  } catch { return null; }
}

// ---- small helpers ----
// Leading = + - @ dropped: the Sheet would run "=IMAGE(...)" typed on the public apply form as a formula.
const clean = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().replace(/^[=+\-@\s]+/, '').slice(0, max);
// Nigerian numbers to 234XXXXXXXXXX; null if it can't be a phone number.
function phone(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.startsWith('0') && d.length === 11) d = '234' + d.slice(1);
  return /^\d{10,15}$/.test(d) ? d : null;
}
// TUNDE47 style: letters from the name plus two digits, not already taken.
function makeCode(name, taken) {
  const base = (String(name).trim().split(/\s+/)[0].toUpperCase().replace(/[^A-Z]/g, '') || 'AGENT').slice(0, 6); // first name
  for (let i = 0; i < 200; i++) {
    const code = base + String(crypto.randomInt(10, 100));
    if (!taken.has(code)) return code;
  }
  throw new Error('no free agent code');
}
// Sheet tab (array of rows, header first) -> array of objects keyed by header.
const objects = (rows) => {
  const [head, ...rest] = rows || [];
  return head ? rest.map((r) => Object.fromEntries(head.map((h, i) => [String(h).trim().toUpperCase(), r[i]]))) : [];
};

const LEAD_STEPS = ['New', 'Contacted', 'Inspection booked', 'Sold', 'Lost'];
const AGENT_MOVES = { New: ['Contacted', 'Lost'], Contacted: ['Inspection booked', 'Lost'], 'Inspection booked': ['Lost'] }; // only you mark Sold
const LIMITS = { leads: 30, cars: 20, photos: 60 }; // per agent per day

module.exports = { commissions, RATES, MIN_PAYOUT, newPin, hashPin, checkPin, signSession, readSession, clean, phone, makeCode, objects, LEAD_STEPS, AGENT_MOVES, LIMITS };
