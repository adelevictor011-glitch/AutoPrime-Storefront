// 9pm Lagos: today's listed cars as a ready-to-post carousel, sent to Zee; then a rebuild so
// /best-cars-this-week stays fresh. Runs from Vercel cron (see vercel.json).
const { getCsv, parseSheet, dateKey, cleanImg } = require('../build');
const { env, renderUrl, warm, coverImage, tagFor, bandLabel, tg, say, rebuild, esc, fmtN, okSecret } = require('./_lib');

const lagosToday = () => new Date(Date.now() + 3600e3).toISOString().slice(0, 10); // Lagos is UTC+1, no DST

async function runRoundup(today = lagosToday()) {
  const { cars, rate } = parseSheet(await getCsv());
  const todays = cars.filter((c) => dateKey(c.dateIn) === today && String(c.status).toLowerCase() !== 'sold' && c.images.length && c.basePrice > 0);
  if (!todays.length) { await say('No new cars listed today, so no carousel tonight.'); return { cars: 0 }; }

  const site = env('SITE_URL') || 'autoprimecars.vercel.app';
  const picks = todays.slice(0, 9); // Telegram albums take 10 photos: 1 cover + 9 cars
  const nice = new Date(today + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const slide = (c) => {
    const naira = c.basePrice * rate;
    // shortcut: the sheet has no paint colour, so roundup slides use the graphite backdrop; store paint in the sheet if that matters
    // shortcut: with PHOTOS = drive the saved post is a Drive link too and gets drawn on twice; switch to images.slice(1) if that mode is used
    return renderUrl(cleanImg(c.images.find((i) => !i.includes('/api/render')) || c.images[0]), { name: c.name, price: fmtN(naira), tag: tagFor(naira, /^new$/i.test(c.category)), palette: 'graphite',
      condition: c.category, fuel: c.power, body: c.body, band: bandLabel(naira) });
  };
  const caption = `Fresh on the lot today 🚗\n\n` +
    picks.map((c, i) => `${i + 1}. ${c.name} · ${fmtN(c.basePrice * rate)}`).join('\n') +
    `\n\nSourced and checked before listing. See them all 👉 ${site}/best-cars-this-week`;
  const media = [
    { type: 'photo', media: coverImage(cleanImg(picks[0].images.find((i) => !i.includes('/api/render')) || picks[0].images[0]), { headline: `FRESH ON THE LOT · ${nice.toUpperCase()}` }), caption: caption.slice(0, 1024) },
    ...picks.map((c) => ({ type: 'photo', media: slide(c) })),
  ];
  try {
    if (!(await Promise.all(media.slice(1).map((m) => warm(m.media)))).every(Boolean)) throw new Error('render');
    await tg('sendMediaGroup', { chat_id: env('OWNER_CHAT_ID'), media });
  } catch (e) {
    // If a slide can't be drawn, send the plain photos so the post still goes out.
    await tg('sendMediaGroup', { chat_id: env('OWNER_CHAT_ID'), media: picks.map((c, i) => ({ type: 'photo', media: cleanImg(c.images[0]), ...(i ? {} : { caption: caption.slice(0, 1024) }) })) });
  }
  await say(`☝️ Tonight's carousel: ${picks.length} car(s). Save the slides and post them with the caption.` +
    (todays.length > picks.length ? `\n${todays.length - picks.length} more listed today did not fit in one carousel.` : ''));
  await rebuild();
  return { cars: picks.length };
}

module.exports = async (req, res) => {
  if (!okSecret((req.headers.authorization || '').replace(/^Bearer /, ''))) return res.status(401).end();
  try { res.json(await runRoundup()); }
  catch (e) { await say('Tonight\'s carousel failed: ' + esc(e.message)).catch(() => {}); res.status(500).json({ error: e.message }); }
};
module.exports.runRoundup = runRoundup;
module.exports.lagosToday = lagosToday;
