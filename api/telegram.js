// Telegram webhook for the car-scout bot.
// Forward car posts here → they wait in the Inbox tab → daily pick → Approve → selling price → listed on the site.
const { postImage, badgeFor, sendPhotoSafe, env, FOLDER, parseNaira, tg, say, tgFileDataUri, sheet, gemini, cloudUpload, publicIdFromUrl, cloudDelete, rebuild, esc, fmtN, okSecret } = require('./_lib');
const { runDigest } = require('./digest');
const { runRoundup } = require('./roundup');

const HELP = `Forward car posts to me (photos + details). I keep them in the Inbox tab.
Every evening I send you the best picks for average and affluent buyers.
Tap ✅ Approve, reply with your selling price, and I polish the photos and list the car on the site.
/digest runs the pick now. /roundup sends today's carousel now (it also comes at 9pm).`;

const COPY = `You write vehicle sales copy for Cars by Youni, a vetted Lagos car marketplace.
Return ONLY JSON: {"description":string,"whatsapp":string}.
description: 2-3 plain sentences for the website: condition, key features, who it suits. No price, no phone numbers, no emoji.
whatsapp: 3-5 short lines with the naira price, one clear call to action, minimal emoji, professional Nigerian-market tone.
Never invent features the advert does not mention. Do not mention WhatsApp numbers or the seller.`;

async function listCar(id, sellText) {
  const c = (await sheet('get', { id })).item;
  if (!c) return say(`I can't find #${id}.`);
  if (c.status === 'listed') return say(`#${id} is already listed.`);
  const d = c.data || {};
  const sell = /^same$/i.test(sellText.trim()) ? d.naira : parseNaira(sellText);
  if (!sell) return say(`I couldn't read a price in "${esc(sellText)}". Tap Approve again and reply like 21.5m.`);

  await say(`Polishing ${c.photos.length} photos for #${id}…`);
  const urls = await Promise.all(c.photos.map(async (f) => cloudUpload(await tgFileDataUri(f), `${FOLDER}/${id}`)));
  // Copywriting must never block a listing: plain copy if Gemini is down.
  const copy = await gemini(COPY, `Advert:\n${c.text}\n\nCar: ${d.name}\nSelling price: ${fmtN(sell)}`).catch(() => ({
    description: `${d.name}, ${(d.category || 'used').toLowerCase()}. Sourced and checked by Cars by Youni before listing. Nationwide delivery available.`,
    whatsapp: `🚘 ${d.name}\n💰 ${fmtN(sell)}\n✅ Checked by Cars by Youni\n📩 Send a DM to book an inspection.`,
  }));

  const listed = await sheet('list', {
    id,
    row: {
      // PRICE is unrounded so PRICE × rate shows your exact naira price on the site
      ID: 'CBY-' + id, NAME: d.name, PRICE: sell / c.rate, CATEGORY: d.category || 'Used',
      POWER: d.power || 'Fuel', 'BODY TYPE': d.body || '', STATUS: 'Available', IMAGE: urls.join(','), DESCRIPTION: copy.description,
      'DATE IN': new Date().toISOString().slice(0, 10),
    },
    cost: d.naira ? d.naira / c.rate : 0, // asking price, same dollar units as PRICE; goes to the private Costs tab
  });
  await rebuild();
  await say(`✅ <b>#${id} ${esc(d.name)}</b> is on the site at ${fmtN(sell)}${d.naira ? ` (margin ${fmtN(sell - d.naira)})` : ''}. Pages refresh in a few minutes. Your post is below 👇`);
  // Ready to post: branded square image with the caption underneath. Long-press to save, then post.
  const post = postImage(urls[0], { name: d.name, price: fmtN(sell), badge: badgeFor(sell, /new/i.test(d.category || '')) });
  await sendPhotoSafe(post, urls[0], { caption: `${copy.whatsapp}\n\nMore cars this week 👉 ${env('SITE_URL') || 'autoprimecars.vercel.app'}/best-cars-this-week`.slice(0, 1024) });
  // If the sheet copied the photos to Drive (PHOTOS = drive), drop the Cloudinary copies (after the post went out) to stay on the free plan.
  if (String(listed.images || '').includes('drive.google.com')) await cloudDelete(urls.map(publicIdFromUrl).filter(Boolean)).catch(() => {});
}

// Posts in your car groups/channels (SOURCE_CHAT_IDS) go straight to the Inbox, whoever posted them.
const isSource = (chat) => env('SOURCE_CHAT_IDS').split(',').map((x) => x.trim()).includes(String(chat.id));

async function collect(m, react) {
  const text = m.text || m.caption || '';
  const photo = m.photo ? m.photo[m.photo.length - 1].file_id : '';
  if (!photo && !text) return;
  const r = await sheet('collect', { group: m.media_group_id || '', file_id: photo, text });
  if (r.created && react) await tg('setMessageReaction', { chat_id: m.chat.id, message_id: m.message_id, reaction: [{ type: 'emoji', emoji: '👀' }] }).catch(() => {});
}

async function onMessage(m) {
  const text = m.text || m.caption || '';
  const reply = m.reply_to_message?.text || '';
  const askedFor = reply.match(/^Selling price for #(\d+)/);
  if (askedFor) return listCar(askedFor[1], m.text || '');
  if (/^\/start|^\/help/.test(text)) return say(esc(HELP));
  if (/^\/roundup/.test(text)) return runRoundup();
  if (/^\/digest/.test(text)) { const r = await runDigest(); if (!r.scanned) await say('Nothing new in the Inbox yet.'); return; }
  return collect(m, true);
}

async function onButton(q) {
  const [act, id] = String(q.data || '').split(':');
  await tg('answerCallbackQuery', { callback_query_id: q.id });
  const msg = q.message;
  const mark = (label) => tg('editMessageReplyMarkup', { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: { inline_keyboard: [[{ text: label, callback_data: 'x' }]] } }).catch(() => {});
  if (act === 's') { await sheet('set', { items: [{ id, status: 'skipped' }] }); return mark('Skipped'); }
  if (act === 'a') {
    const d = (await sheet('get', { id })).item?.data || {};
    await mark('Approved, waiting for price');
    return tg('sendMessage', {
      chat_id: msg.chat.id,
      text: `Selling price for #${id} ${d.name || ''}? Asking is ${d.naira ? fmtN(d.naira) : 'unknown'}. Reply with your price (e.g. 21.5m) or "same".`,
      reply_markup: { force_reply: true, input_field_placeholder: '21.5m' },
    });
  }
}

module.exports = async (req, res) => {
  // One-time: open /api/telegram?setup=<CRON_SECRET> in a browser to connect the bot.
  if (req.method === 'GET') {
    if (!okSecret(req.query.setup)) return res.status(401).end();
    const url = `https://${req.headers.host}/api/telegram`;
    await tg('setWebhook', { url, secret_token: env('CRON_SECRET'), allowed_updates: ['message', 'channel_post', 'callback_query'], drop_pending_updates: true });
    return res.send('Bot connected to ' + url + '. Now message the bot /start.');
  }
  if (!okSecret(req.headers['x-telegram-bot-api-secret-token'])) return res.status(401).end();

  const u = req.body || {};
  const post = u.message || u.channel_post;
  const from = (u.message || u.callback_query)?.from;
  try {
    if (post && ['group', 'supergroup', 'channel'].includes(post.chat.type)) {
      // Groups and channels: collect quietly from your source groups; never reply there.
      if (isSource(post.chat)) await collect(post, false);
      else if (/^\/groupid/.test(post.text || '')) { // the answer only ever goes to your private chat
        await say(`"${esc(post.chat.title)}" ID: <code>${post.chat.id}</code>\nAdd it to SOURCE_CHAT_IDS in Vercel (comma-separate several), then redeploy.`);
      }
      return res.end();
    }
    if (!from) return res.end();
    if (!env('OWNER_CHAT_ID')) {
      await tg('sendMessage', { chat_id: from.id, text: `Your chat ID is ${from.id}. Add it in Vercel as OWNER_CHAT_ID, redeploy, then send /start.` });
    } else if (String(from.id) === env('OWNER_CHAT_ID')) {
      if (u.message) await onMessage(u.message);
      if (u.callback_query) await onButton(u.callback_query);
    } // anyone else is ignored
  } catch (e) {
    // Always answer 200 so Telegram doesn't resend the same update in a loop.
    await say('Something failed: ' + esc(e.message)).catch(() => {});
  }
  res.end();
};
