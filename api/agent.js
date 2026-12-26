// The /agent page's API. One endpoint, ?a=<action>. Agents sign in with their code and PIN;
// everything else needs that session, and only ever touches the agent's own leads, cars and commissions.
const crypto = require('crypto');
const { env, sheet, tg, esc, cloudUpload, FOLDER } = require('./_lib');
const A = require('./_agents');
const { getCsv, parseSheet, assignSlugs, priceLabel, carFacts, sized, SITE } = require('../build');

const COOKIE = 'yc_agent';
const send = (res, code, body, headers = {}) => { res.status(code); Object.entries(headers).forEach(([k, v]) => res.setHeader(k, v)); res.json(body); };
const fail = (res, code, error) => send(res, code, { error });
const now = () => new Date().toISOString();
// Lagos calendar day (UTC+1), the same day the Sheet script uses.
const lagosDay = (t) => new Date(new Date(t).getTime() + 36e5).toISOString().slice(0, 10);
const today = () => lagosDay(Date.now());
const cookie = (req) => (String(req.headers.cookie || '').match(/(?:^|;\s*)yc_agent=([^;]+)/) || [])[1];
const owner = (text, extra = {}) => tg('sendMessage', { chat_id: env('OWNER_CHAT_ID'), text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra }).catch(() => {});
const log = (agent, action, detail) => sheet('append', { tab: 'Activity', row: { WHEN: now(), AGENT: agent, ACTION: action, DETAIL: A.clean(detail, 300) } }).catch(() => {});
// Today's Activity rows for one agent (or one hashed network) and action: used for daily limits.
const todays = async (agent, action) => A.objects((await sheet('rows', { tab: 'Activity' })).rows)
  .filter((r) => r.AGENT === agent && r.ACTION === action && lagosDay(r.WHEN) === today()).length;
// The network a request came from, hashed: raw IPs are never stored.
const net = (req) => 'net:' + crypto.createHmac('sha256', env('CRON_SECRET')).update(String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()).digest('hex').slice(0, 12);
const agents = async () => A.objects((await sheet('rows', { tab: 'Agents' })).rows);

// The signed-in agent, or null. Paused agents and old PIN versions are signed out here.
async function whoami(req) {
  const s = A.readSession(cookie(req));
  if (!s) return null;
  const a = (await agents()).find((x) => x.CODE === s.c);
  return a && a.STATUS === 'active' && String(a['PIN VERSION']) === s.v ? a : null;
}

const actions = {
  // ---- open to anyone ----
  async apply(req, res, b) {
    if (b.website) return send(res, 200, { ok: true }); // honeypot: bots fill every field
    const who = net(req);
    if ((await todays(who, 'apply')) >= 3) return fail(res, 429, 'Too many applications from this network today. Please try again tomorrow.');
    const name = A.clean(b.name, 60), phone = A.phone(b.phone), area = A.clean(b.area, 60), about = A.clean(b.about, 500);
    if (name.length < 2 || !phone) return fail(res, 400, 'Please give your name and a working phone number.');
    const all = await agents();
    if (all.some((a) => a.PHONE === phone && a.STATUS !== 'rejected')) return fail(res, 400, 'This number has already applied. We will reach out to you.');
    if (all.filter((a) => a.STATUS === 'pending').length >= 30) return fail(res, 429, 'Applications are closed for now. Please try again soon.');
    const code = A.makeCode(name, new Set(all.map((a) => a.CODE)));
    log(who, 'apply', code);
    await sheet('append', { tab: 'Agents', row: { CODE: code, NAME: name, PHONE: phone, AREA: area, ABOUT: about, STATUS: 'pending', 'PIN VERSION': 0, FAILS: 0, APPLIED: now() } });
    await owner(`🧑‍💼 <b>New agent application</b>\n${esc(name)} · +${phone}${area ? ' · ' + esc(area) : ''}\n${esc(about || '(no note)')}`,
      { reply_markup: { inline_keyboard: [[{ text: '✅ Approve', callback_data: 'ag:ok:' + code }, { text: '✖ Reject', callback_data: 'ag:no:' + code }]] } });
    return send(res, 200, { ok: true });
  },

  async login(req, res, b) {
    const code = A.clean(b.code, 12).toUpperCase(), pin = String(b.pin || '');
    const a = (await agents()).find((x) => x.CODE === code);
    const bad = () => fail(res, 401, 'Wrong agent code or PIN.');
    if (!a || !/^\d{6}$/.test(pin)) return bad();
    if (a.STATUS === 'paused') return fail(res, 403, 'Your account is paused. Please contact Cars by Youni.');
    if (a.STATUS !== 'active') return bad();
    if (a['LOCKED UNTIL'] && new Date(a['LOCKED UNTIL']) > new Date()) return fail(res, 429, 'Too many wrong tries. Try again in 15 minutes.');
    if (!A.checkPin(pin, a.PIN)) {
      const fails = (Number(a.FAILS) || 0) + 1;
      await sheet('update', { tab: 'Agents', key: 'CODE', id: code, set: fails >= 5 ? { FAILS: 0, 'LOCKED UNTIL': new Date(Date.now() + 9e5).toISOString() } : { FAILS: fails } });
      if (fails >= 5) { log(code, 'locked', '5 wrong PINs'); owner(`🔒 Agent ${code} was locked for 15 minutes after 5 wrong PINs.`); return fail(res, 429, 'Too many wrong tries. Try again in 15 minutes.'); }
      return bad();
    }
    if (a.FAILS || a['LOCKED UNTIL']) await sheet('update', { tab: 'Agents', key: 'CODE', id: code, set: { FAILS: 0, 'LOCKED UNTIL': '' } });
    log(code, 'login', '');
    return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=${A.signSession(code, a['PIN VERSION'])}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 86400}` });
  },

  async logout(req, res) {
    return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });
  },

  // ---- signed-in agents only (checked in the handler) ----
  async me(req, res, b, a) {
    const [leads, coms, cars] = await Promise.all([
      sheet('rows', { tab: 'Leads' }).then((r) => A.objects(r.rows).filter((l) => l.AGENT === a.CODE)),
      sheet('rows', { tab: 'Commissions' }).then((r) => A.objects(r.rows).filter((c) => c.AGENT === a.CODE)),
      myCars(a.CODE),
    ]);
    const by = (s) => leads.filter((l) => l.STATUS === s).length;
    const sum = (st) => coms.filter((c) => c.STATUS === st).reduce((t, c) => t + (Number(c.AMOUNT) || 0), 0);
    return send(res, 200, {
      name: a.NAME, code: a.CODE,
      leads: { total: leads.length, contacted: by('Contacted'), inspections: by('Inspection booked'), sold: by('Sold') },
      cars: { submitted: cars.length, listed: cars.filter((c) => c.status === 'listed').length },
      commission: { owed: sum('owed'), paid: sum('paid') },
      rates: { buyer: A.RATES.buyer, finder: A.RATES.finder, min: A.MIN_PAYOUT },
    });
  },

  async cars(req, res, b, a) {
    const { cars, rate } = parseSheet(await getCsv());
    const slugs = assignSlugs(cars);
    const list = cars.map((c, i) => ({ c, slug: slugs[i] })).filter(({ c }) => String(c.status).toLowerCase() !== 'sold').map(({ c, slug }) => {
      const link = `${SITE}/showroom/${slug}?ref=${a.CODE}`;
      const price = priceLabel(c.basePrice, rate);
      return {
        id: c.id, name: c.name, price, facts: carFacts(c), image: c.images[0] ? sized(c.images[0], 600) : '', post: c.images[0] || '', link,
        caption: `${c.name}\n${price}\n${carFacts(c)}\nChecked before listing. Nationwide delivery.\nSee it and chat with us: ${link}`,
      };
    });
    return send(res, 200, { cars: list });
  },

  async leads(req, res, b, a) {
    const rows = A.objects((await sheet('rows', { tab: 'Leads' })).rows).filter((l) => l.AGENT === a.CODE).reverse();
    return send(res, 200, { leads: rows.map((l) => ({ id: l.ID, buyer: l.BUYER, phone: l.PHONE, car: l.CAR, note: l.NOTE, status: l.STATUS, created: l.CREATED, next: A.AGENT_MOVES[l.STATUS] || [] })) });
  },

  async lead(req, res, b, a) {
    const buyer = A.clean(b.buyer, 60), phone = A.phone(b.phone), car = A.clean(b.car, 80), note = A.clean(b.note, 300);
    if (buyer.length < 2 || !phone) return fail(res, 400, "Add the buyer's name and a working phone number.");
    if (b.consent !== true) return fail(res, 400, 'Only add buyers who agreed to be contacted by Cars by Youni.');
    const mine = A.objects((await sheet('rows', { tab: 'Leads' })).rows).filter((l) => l.AGENT === a.CODE);
    if (mine.filter((l) => l.CREATED && lagosDay(l.CREATED) === today()).length >= A.LIMITS.leads) return fail(res, 429, `You can add up to ${A.LIMITS.leads} buyers a day.`);
    const { id } = await sheet('append', { tab: 'Leads', row: { ID: 'auto', AGENT: a.CODE, BUYER: buyer, PHONE: phone, CAR: car, NOTE: note, STATUS: 'New', CONSENT: 'yes', CREATED: now(), UPDATED: now() } });
    log(a.CODE, 'lead', `#${id} ${buyer} for ${car}`);
    await owner(`🙋 <b>New buyer from ${esc(a.NAME)}</b> (${a.CODE})\n${esc(buyer)} · +${phone}\nWants: ${esc(car || 'not said')}${note ? '\n' + esc(note) : ''}`);
    return send(res, 200, { ok: true, id });
  },

  async leadstatus(req, res, b, a) {
    const l = A.objects((await sheet('rows', { tab: 'Leads' })).rows).find((x) => String(x.ID) === String(b.id) && x.AGENT === a.CODE);
    if (!l) return fail(res, 404, 'Buyer not found.');
    if (!(A.AGENT_MOVES[l.STATUS] || []).includes(b.status)) return fail(res, 400, `You can't move this buyer to "${A.clean(b.status, 30)}".`);
    await sheet('update', { tab: 'Leads', key: 'ID', id: l.ID, set: { STATUS: b.status, UPDATED: now() } });
    log(a.CODE, 'lead status', `#${l.ID} ${l.STATUS} -> ${b.status}`);
    if (b.status === 'Inspection booked') await owner(`📅 <b>${esc(a.NAME)}</b> booked an inspection: ${esc(l.BUYER)} · +${l.PHONE} for ${esc(l.CAR || 'a car')}`);
    return send(res, 200, { ok: true });
  },

  // One photo at a time, through us, so nobody can fill your Cloudinary: JPEG/PNG/WebP, 3 MB, a daily cap.
  async photo(req, res, b, a) {
    const uri = String(b.photo || '');
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(uri) || uri.length > 3e6) return fail(res, 400, 'That photo could not be used. Try a JPG under 3 MB.');
    if ((await todays(a.CODE, 'photo')) >= A.LIMITS.photos) return fail(res, 429, `You can upload up to ${A.LIMITS.photos} photos a day.`);
    const url = (await cloudUpload(uri, `${FOLDER}/agents/${a.CODE}`, 'c_limit,w_1600')) + '.jpg'; // served as JPEG
    log(a.CODE, 'photo', url.split('/').pop());
    return send(res, 200, { url });
  },

  async car(req, res, b, a) {
    const text = A.clean(String(b.text || '').replace(/\r/g, ''), 1500);
    const mine = new RegExp(`^https://res\\.cloudinary\\.com/${env('CLOUDINARY_CLOUD_NAME')}/image/upload/c_limit,w_1600/${FOLDER}/agents/${a.CODE}/[\\w-]+\\.(?:jpe?g|png|webp|heic)$`, 'i');
    const photos = Array.isArray(b.photos) ? b.photos.map(String) : [];
    if (text.length < 10) return fail(res, 400, 'Describe the car: make, model, year, price, location.');
    if (!photos.length || photos.length > 10 || !photos.every((p) => mine.test(p))) return fail(res, 400, 'Add 1 to 10 photos.');
    if ((await myCars(a.CODE)).filter((c) => c.day === today()).length >= A.LIMITS.cars) return fail(res, 429, `You can submit up to ${A.LIMITS.cars} cars a day.`);
    const { id } = await sheet('collect', { group: `agent:${a.CODE}:${Date.now()}`, file_id: photos.join(','), text: `[From agent ${a.NAME} (${a.CODE})]\n${text}` });
    log(a.CODE, 'car', `#${id}`);
    await tg('sendPhoto', { chat_id: env('OWNER_CHAT_ID'), photo: photos[0], parse_mode: 'HTML',
      caption: `🚗 <b>Car from agent ${esc(a.NAME)}</b> (${a.CODE}) · this is car #${id}\n${esc(text.slice(0, 700))}`,
      reply_markup: { inline_keyboard: [[{ text: `✅ Approve #${id}`, callback_data: 'a:' + id }]] } }).catch(() => owner(`🚗 Car #${id} from agent ${esc(a.NAME)}. Send /approve ${id}`));
    return send(res, 200, { ok: true, id });
  },

  async commissions(req, res, b, a) {
    const rows = A.objects((await sheet('rows', { tab: 'Commissions' })).rows).filter((c) => c.AGENT === a.CODE).reverse();
    return send(res, 200, { commissions: rows.map((c) => ({ car: c.CAR, role: c.ROLE, amount: Number(c.AMOUNT) || 0, status: c.STATUS, date: String(c.DATE).slice(0, 10), paid: String(c['PAID ON'] || '').slice(0, 10) })) });
  },
};

// Cars this agent submitted, from the Inbox (GROUP = agent:<CODE>:<time>).
const myCars = async (code) => (await sheet('agentcars', { code })).cars || [];

const OPEN = new Set(['apply', 'login', 'logout']);
module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const a = String(req.query?.a || '');
  const fn = actions[a];
  if (!fn) return fail(res, 404, 'Unknown action.');
  if (req.method !== (['me', 'cars', 'leads', 'commissions'].includes(a) ? 'GET' : 'POST')) return fail(res, 405, 'Wrong method.');
  try {
    if (OPEN.has(a)) return await fn(req, res, req.body || {});
    const agent = await whoami(req);
    if (!agent) return fail(res, 401, 'Please sign in.');
    return await fn(req, res, req.body || {}, agent);
  } catch (e) {
    console.error('agent', a, e);
    return fail(res, 500, 'Something went wrong. Please try again.');
  }
};
module.exports.actions = actions;
