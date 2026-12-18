// Daily pick: scores every forwarded post, sends Zee the best ones with Approve / Skip buttons.
// Runs from Vercel cron (see vercel.json) and from the /digest command.
const { env, segment, parseNaira, sheet, gemini, say, tg, esc, fmtN, okSecret } = require('./_lib');

const TOP = 5;

const SYSTEM = `You screen used and new car adverts forwarded from Lagos car-dealer WhatsApp groups for a reseller.
For EACH input advert return one JSON object. Return ONLY a JSON array, same order as input:
{"id":<same id>,"name":"<Year Make Model Trim, e.g. 2019 Toyota Camry SE>","price":"<asking price as written, e.g. 18.5m, or empty>",
 "is_new":<true only if brand new / zero mileage>,"category":"New"|"Foreign Used"|"Used",
 "power":"Fuel"|"Electric"|"Hybrid","body":"Sedan"|"SUV"|"Pickup"|"Hatchback"|"Bus"|"Coupe",
 "year":<number or null>,"mileage_km":<number or null>,"location":"<city the car is in, e.g. Lagos, or empty>",
 "score":<0-100>,"reason":"<one short line: why it would or would not sell>"}
category: "Foreign Used" = tokunbo / foreign used / direct import; "Used" = Nigerian used / registered.
Scoring for a Nigerian buyer (be strict, most adverts are average):
- Demand and resale: Toyota, Lexus, Honda, Hyundai, Kia, and for premium Mercedes-Benz, Range Rover, Lexus LX/GX, Prado/Land Cruiser, BMW X-series score high. Rare brands with costly parts score low.
- Average buyers: fuel economy, cheap available parts, 2012 or newer, clean title.
- Affluent buyers: 2018 or newer, low mileage, tokunbo or new, top trim and features.
- Red flags lower the score hard: accident, flood, repainted, engine/gear issue, "as is", missing year or price, price far below market (likely scam).`;

// Read one car on the spot (Approve tapped before the evening pick has read it).
async function readOne(it) {
  const r = await gemini(SYSTEM, JSON.stringify([{ id: it.id, photos: it.photos.length, text: String(it.text || '').slice(0, 1500) }]));
  const s = (Array.isArray(r) ? r : Array.isArray(r?.items) ? r.items : Object.values(r || {}).find(Array.isArray) || [r])[0];
  if (!s?.name) throw new Error(`couldn't read car #${it.id}`);
  const naira = parseNaira(s.price);
  return { ...s, naira, segment: segment(naira, s.is_new) };
}

async function runDigest() {
  const { items } = await sheet('pending');
  if (!items.length) return { scanned: 0, sent: 0 };

  const ads = items.map((it) => ({ id: it.id, photos: it.photos.length, text: String(it.text || '').slice(0, 1500) }));
  const scored = await gemini(SYSTEM, JSON.stringify(ads));
  const list = Array.isArray(scored) ? scored : Array.isArray(scored?.items) ? scored.items : Object.values(scored || {}).find(Array.isArray) || [];
  const byId = new Map(list.map((s) => [String(s.id), s]));
  if (!byId.size) throw new Error('Gemini returned no scores; posts kept in the Inbox for the next run');

  const ranked = [], updates = [];
  let outside = 0, noPhoto = 0;
  for (const it of items) {
    const s = byId.get(String(it.id));
    if (!s) continue; // not scored this time: stays 'collecting' for the next run
    const naira = parseNaira(s.price);
    const seg = segment(naira, s.is_new);
    const data = { ...s, score: Math.max(0, Math.min(100, Math.round(Number(s.score) || 0))), naira, segment: seg };
    if (!it.photos.length) { noPhoto++; updates.push({ id: it.id, status: 'passed', data }); continue; }
    if (!seg) { outside++; updates.push({ id: it.id, status: 'passed', data }); continue; }
    ranked.push({ it, data });
  }
  ranked.sort((a, b) => (b.data.score || 0) - (a.data.score || 0));
  const top = ranked.slice(0, TOP);
  ranked.slice(TOP).forEach((r) => updates.push({ id: r.it.id, status: 'passed', data: r.data }));

  for (const { it, data } of top) {
    await tg('sendPhoto', {
      chat_id: env('OWNER_CHAT_ID'), photo: it.photos[0], parse_mode: 'HTML',
      caption: `<b>#${it.id} ${esc(data.name)}</b>\n${fmtN(data.naira)} · ${esc(data.category)} · ${data.segment === 'affluent' ? 'Affluent' : 'Average'} buyer\n` +
        `Score <b>${data.score}</b>/100 · ${it.photos.length} photos\n${esc(data.reason)}`,
      reply_markup: { inline_keyboard: [[{ text: '✅ Approve', callback_data: 'a:' + it.id }, { text: '✖ Skip', callback_data: 's:' + it.id }]] },
    });
    updates.push({ id: it.id, status: 'sent', data });
  }
  await sheet('set', { items: updates });
  await say(`Scanned ${items.length} posts. Sent you the top ${top.length}.` +
    (outside ? `\n${outside} outside your price bands.` : '') + (noPhoto ? `\n${noPhoto} had no photos.` : ''));
  return { scanned: items.length, sent: top.length };
}

module.exports = async (req, res) => {
  if (!okSecret((req.headers.authorization || '').replace(/^Bearer /, ''))) return res.status(401).end();
  try { res.json(await runDigest()); }
  catch (e) { await say('Daily pick failed: ' + esc(e.message)).catch(() => {}); res.status(500).json({ error: e.message }); }
};
module.exports.runDigest = runDigest;
module.exports.readOne = readOne;
