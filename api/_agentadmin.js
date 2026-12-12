// Your side of the sales agents, from the Telegram bot: approve or reject applications,
// list / pause / resume agents, reset a PIN, record a sale and its commissions, mark commissions paid.
const { sheet, say, esc, fmtN, rebuild, parseNaira } = require('./_lib');
const A = require('./_agents');
const { SITE } = require('../build');

const agents = async () => A.objects((await sheet('rows', { tab: 'Agents' })).rows);
const find = async (code) => (await agents()).find((a) => a.CODE === String(code || '').toUpperCase());
const now = () => new Date().toISOString();

// New PIN, new PIN version (signs out old sessions), and a ready WhatsApp message to send the agent.
async function issuePin(a, extra = {}) {
  const pin = A.newPin();
  await sheet('update', { tab: 'Agents', key: 'CODE', id: a.CODE, set: { PIN: A.hashPin(pin), 'PIN VERSION': (Number(a['PIN VERSION']) || 0) + 1, FAILS: 0, 'LOCKED UNTIL': '', ...extra } });
  const msg = `Hi ${a.NAME}, welcome to Cars by Youni agents.\nSign in at ${SITE}/agent\nAgent code: ${a.CODE}\nPIN: ${pin}\nKeep your PIN private.`;
  return { pin, wa: `https://wa.me/${a.PHONE}?text=${encodeURIComponent(msg)}` };
}

async function decide(code, ok) {
  const a = await find(code);
  if (!a) return say(`No agent ${esc(code)}.`);
  if (a.STATUS !== 'pending') return say(`${esc(a.NAME)} is already ${a.STATUS}.`);
  if (!ok) { await sheet('update', { tab: 'Agents', key: 'CODE', id: a.CODE, set: { STATUS: 'rejected' } }); return say(`Rejected ${esc(a.NAME)}.`); }
  const { pin, wa } = await issuePin(a, { STATUS: 'active', APPROVED: now() });
  return say(`✅ <b>${esc(a.NAME)}</b> is an agent.\nCode <b>${a.CODE}</b> · PIN <b>${pin}</b>\n<a href="${wa}">Send them their login on WhatsApp</a>`);
}

async function list() {
  const all = (await agents()).filter((a) => a.STATUS !== 'rejected');
  const coms = A.objects((await sheet('rows', { tab: 'Commissions' })).rows);
  if (!all.length) return say(`No agents yet. People apply at ${SITE}/agent`);
  return say(all.map((a) => {
    const owed = coms.filter((c) => c.AGENT === a.CODE && c.STATUS === 'owed').reduce((t, c) => t + (Number(c.AMOUNT) || 0), 0);
    return `<b>${esc(a.NAME)}</b> ${a.CODE} · ${a.STATUS} · +${a.PHONE}${owed ? ` · owed ${fmtN(owed)}` : ''}`;
  }).join('\n'));
}

async function setStatus(code, status) {
  const a = await find(code);
  if (!a || a.STATUS === 'pending' || a.STATUS === 'rejected') return say(`No active or paused agent ${esc(code || '')}.`);
  await sheet('update', { tab: 'Agents', key: 'CODE', id: a.CODE, set: { STATUS: status } });
  return say(status === 'paused' ? `⏸ ${esc(a.NAME)} is paused and signed out.` : `▶️ ${esc(a.NAME)} can sign in again.`);
}

async function resetPin(code) {
  const a = await find(code);
  if (!a || a.STATUS !== 'active') return say(`No active agent ${esc(code || '')}.`);
  const { pin, wa } = await issuePin(a);
  return say(`New PIN for ${esc(a.NAME)}: <b>${pin}</b> (old sessions are signed out)\n<a href="${wa}">Send it on WhatsApp</a>`);
}

// /sold 15 [BUYERCODE] [extra costs, e.g. 250k]
async function sold(args) {
  const id = (args.find((t) => /^#?\d+$/.test(t)) || '').replace('#', '');
  if (!id) return say('Send /sold, the car number, the buyer agent\'s code if any, and extra costs on the car if any.\nExample: /sold 15 TUNDE47 250k');
  const carId = 'CBY-' + id;
  const buyerCode = (args.find((t) => /^[a-z]{1,6}\d{2}$/i.test(t)) || '').toUpperCase();
  const extra = parseNaira(args.find((t) => /^\d[\d,.]*\s*[km]?$/i.test(t) && t !== id && t !== '#' + id) || '') || 0;
  const [snap, item, all] = await Promise.all([sheet('snapshot'), sheet('get', { id }).then((r) => r.item), agents()]);
  const coms = A.objects((await sheet('rows', { tab: 'Commissions' })).rows);
  if (coms.some((c) => String(c.CAR).startsWith(carId + ' '))) return say(`${carId} already has commissions recorded.`);
  const listing = A.objects(snap.listings).find((r) => r.ID === carId);
  if (!listing) return say(`${carId} isn't on the website tab.`);
  const cost = A.objects(snap.costs).find((r) => r.ID === carId);
  const profit = cost ? Number(String(cost['PROFIT (NAIRA)']).replace(/[^\d.-]/g, '')) : NaN;
  if (!Number.isFinite(profit)) return say(`No profit found for ${carId} in the Costs tab, so I can't work out commission. Mark it Sold in the Sheet instead.`);
  const finderCode = (String(item?.group || '').match(/^agent:([A-Z0-9]+):/) || [])[1] || '';
  const known = (c) => c && all.some((a) => a.CODE === c);
  if (buyerCode && !known(buyerCode)) return say(`No agent ${esc(buyerCode)}. Check /agents.`);
  const net = profit - extra;
  const split = A.commissions(net, buyerCode, known(finderCode) ? finderCode : '');
  for (const c of split) {
    await sheet('append', { tab: 'Commissions', row: { ID: 'auto', DATE: now(), CAR: `${carId} ${listing.NAME}`, AGENT: c.agent, ROLE: c.role, 'NET MARGIN': net, RATE: c.rate, AMOUNT: c.amount, STATUS: 'owed' } });
  }
  await sheet('update', { tab: 'Sheet1', key: 'ID', id: carId, set: { STATUS: 'Sold', 'DATE SOLD': now() } });
  await rebuild().catch(() => {});
  const name = (code) => all.find((a) => a.CODE === code)?.NAME || code;
  return say(`🎉 <b>${esc(listing.NAME)}</b> marked Sold (the site updates in about a minute).\nNet margin ${fmtN(net)}${extra ? ` (after ${fmtN(extra)} extra costs)` : ''}\n` +
    (split.length ? split.map((c) => `${c.role === 'buyer' ? 'Buyer agent' : 'Finder'} ${esc(name(c.agent))}: <b>${fmtN(c.amount)}</b> owed`).join('\n') : 'No agent commission on this one.') +
    (split.length ? '\nWhen you pay, send /paid and the agent code.' : ''));
}

// /paid TUNDE47 marks all of that agent's owed commissions paid; /paid 3 marks commission #3.
async function paid(arg) {
  const coms = A.objects((await sheet('rows', { tab: 'Commissions' })).rows).filter((c) => c.STATUS === 'owed');
  const pick = /^\d+$/.test(arg || '') ? coms.filter((c) => String(c.ID) === arg) : coms.filter((c) => c.AGENT === String(arg || '').toUpperCase());
  if (!pick.length) return say(arg ? `Nothing owed for ${esc(arg)}.` : 'Send /paid and the agent code, like /paid TUNDE47.');
  for (const c of pick) await sheet('update', { tab: 'Commissions', key: 'ID', id: c.ID, set: { STATUS: 'paid', 'PAID ON': now() } });
  return say(`Marked ${pick.length} commission${pick.length > 1 ? 's' : ''} paid: ${fmtN(pick.reduce((t, c) => t + (Number(c.AMOUNT) || 0), 0))}.`);
}

// Returns a promise when the message is an agent command, else null.
function command(text) {
  const [cmd, ...args] = text.trim().split(/\s+/);
  switch (cmd.toLowerCase().replace(/@\w+$/, '')) {
    case '/agents': return list();
    case '/pause': return setStatus(args[0], 'paused');
    case '/resume': return setStatus(args[0], 'active');
    case '/resetpin': return resetPin(args[0]);
    case '/sold': return sold(args);
    case '/paid': return paid(args[0]);
    default: return null;
  }
}

module.exports = { decide, command, sold, paid };
