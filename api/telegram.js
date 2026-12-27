// Telegram webhook for the car-scout bot.
// Forward car posts here → they wait in the Inbox tab → daily pick → Approve → selling price → listed on the site.
const { here, chat, renderUrl, warm, tagFor, bandLabel, PAINT_PALETTE, sendPhotoSafe, env, FOLDER, parseNaira, tg, say, tgFileDataUri, sheet, gemini, cloudUpload, publicIdFromUrl, cloudDelete, rebuild, esc, fmtN, okSecret } = require('./_lib');
const { runDigest, readOne } = require('./digest');
const { getCsv, parseSheet, slugOf, SITE } = require('../build');
const agentAdmin = require('./_agentadmin');
const staff = require('./_staff');
const { runRoundup } = require('./roundup');

// Every command, once: fills Telegram's "/" menu (your chat only) and the /help list.
const COMMANDS = [
  ['help', 'Show everything I can do'],
  ['approve', 'Start listing a car: /approve 14 (its Inbox number)'],
  ['digest', 'Run the evening pick now'],
  ['roundup', "Send today's carousel now (also comes at 9pm)"],
  ['refresh', 'Update the website from your sheet now'],
  ['ask', 'Ask about your business: /ask profit this month'],
  ['sold', 'Mark a car sold + commission: /sold 15 TUNDE47 250k'],
  ['paid', "Mark an agent's commission paid: /paid TUNDE47"],
  ['agents', 'List agents, status and what you owe them'],
  ['pause', 'Stop an agent signing in: /pause TUNDE47'],
  ['resume', 'Let a paused agent back in: /resume TUNDE47'],
  ['resetpin', 'New PIN for an agent: /resetpin TUNDE47'],
  ['staff', 'List staff who can help with the bot'],
  ['removestaff', 'Take a staff member off: /removestaff ID'],
  ['forget', 'Delete a buyer\'s data: /forget 0803…'],
  ['groupid', 'Send this inside a group to get its ID'],
];
const HELP = `<b>How it works</b>
Forward car posts to me (photos + details). I reply with the car's number and an ✅ Approve button.
Every evening I send you the best picks. Approve one and I ask condition, fuel, body type and your price, then show the post to list, redo or cancel.
Ask me anything that ends with ? (e.g. how many cars are listed?).

<b>Commands</b> (tap / or the Menu button to pick one)
${COMMANDS.map(([c, d]) => `/${c}: ${d.replace(/&/g, '&amp;').replace(/</g, '&lt;')}`).join('\n')}`;

let menuSet = false;
// Puts the commands in the "/" pop-up of your private chat with the bot.
const setMenu = () => tg('setMyCommands', { commands: COMMANDS.map(([command, description]) => ({ command, description })), scope: { type: 'chat', chat_id: Number(env('OWNER_CHAT_ID')) } }).catch(() => {});

// The approval steps: the same options as the website's showroom filters.
const STEPS = [
  { key: 'category', label: 'Condition', opts: ['New', 'Foreign Used', 'Used'] },
  { key: 'power', label: 'Fuel', opts: ['Fuel', 'Electric', 'Hybrid'] },
  { key: 'body', label: 'Body type', opts: ['Sedan', 'SUV', 'Pickup', 'Hatchback', 'Bus', 'Coupe'] },
];

const COPY = `You write vehicle sales copy for Cars by Youni, a vetted Lagos car marketplace.
You get the advert text, the confirmed details and a photo of the car.
Return ONLY JSON: {"description":string,"whatsapp":string,"paint":string,"box_2d":[ymin,xmin,ymax,xmax]}.
box_2d: the bounding box of the main car in the photo, normalised to 0-1000.
paint: the car's main body colour in the photo, one word from: white, silver, grey, black, red, orange, yellow, gold, blue, green, brown, beige.
description: 2-3 plain sentences for the website: condition, body type, fuel, colour and features you can see in the photo or read in the advert, and who it suits. No price, no phone numbers, no emoji.
whatsapp: 3-5 short lines for social posts with the naira price, one clear call to action, minimal emoji, professional Nigerian-market tone.
Use the confirmed details over the advert where they differ. Never invent specs that are neither in the advert nor visible in the photo. Do not mention WhatsApp numbers or the seller.`;

const getItem = async (id) => (await sheet('get', { id })).item;
const saveData = (id, data, status) => sheet('set', { items: [{ id, data, ...(status ? { status } : {}) }] });

function stepMessage(id, d, i) {
  const st = STEPS[i], guess = d[st.key];
  const rows = [];
  st.opts.forEach((o, j) => {
    if (j % 3 === 0) rows.push([]);
    rows[rows.length - 1].push({ text: (o === guess ? '✓ ' : '') + o, callback_data: `f:${id}:${i}:${j}` });
  });
  return tg('sendMessage', {
    chat_id: chat(), parse_mode: 'HTML',
    text: `<b>#${id} ${esc(d.name || '')}</b> · step ${i + 1} of ${STEPS.length + 1}\n${st.label}?` + (guess ? ` (✓ = my guess from the advert)` : ''),
    reply_markup: { inline_keyboard: rows },
  });
}

// The price is always yours: when staff finish the steps, the question comes to your chat.
async function askPrice(id, d) {
  const by = here.getStore()?.staff;
  await tg('sendMessage', {
    chat_id: env('OWNER_CHAT_ID'),
    text: `Selling price for #${id} ${d.name || ''}? (step ${STEPS.length + 1} of ${STEPS.length + 1}) Asking is ${d.naira ? fmtN(d.naira) : 'unknown'}.${by ? ` Steps done by ${by}: ${d.category}, ${d.power}, ${d.body}.` : ''} Reply with your price (e.g. 21.5m) or "same".`,
    reply_markup: { force_reply: true, input_field_placeholder: '21.5m' },
  });
  if (by) return say(`✓ #${id} is ready. Zee will set the price and list it.`);
}

async function writeCopy(c, d, sell, imageB64) {
  const facts = `Advert:\n${c.text}\n\nConfirmed details:\nCar: ${d.name}\nCondition: ${d.category}\nFuel: ${d.power}\nBody type: ${d.body}\nSelling price: ${fmtN(sell)}`;
  // Copywriting must never block a listing: plain copy if Gemini is down.
  return gemini(COPY, facts, imageB64).catch(() => ({
    description: `${d.name}, ${String(d.category || 'used').toLowerCase()} ${String(d.body || '').toLowerCase()}. Sourced and checked by Cars by Youni before listing. Nationwide delivery available.`,
    whatsapp: `🚘 ${d.name}\n💰 ${fmtN(sell)}\n✅ Checked by Cars by Youni\n📩 Send a DM to book an inspection.`,
  }));
}

// Gemini's own box format, [ymin, xmin, ymax, xmax] in 0-1000 -> [left, top, right, bottom] fractions for the renderer.
const carBox = (b) => (Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) ? [b[1], b[0], b[3], b[2]].map((v) => v / 1000) : undefined);

// Everything the bookmark post needs, from the answers given in the approval steps.
const postOpts = (d) => ({
  name: d.name, price: fmtN(d.sell), tag: tagFor(d.sell, /^new$/i.test(d.category || '')),
  palette: PAINT_PALETTE[String(d.paint || '').toLowerCase()] || 'graphite',
  condition: d.category, fuel: d.power, body: d.body, band: bandLabel(d.sell), box: d.box,
});

const postCaption = (copy) => `${copy.whatsapp}\n\nMore cars this week 👉 ${env('SITE_URL') || 'autoprimecars.vercel.app'}/best-cars-this-week`.slice(0, 1024);
const reviewKeys = (id) => ({ inline_keyboard: [[{ text: '✅ List it', callback_data: `l:${id}` }, { text: '🔄 New caption', callback_data: `r:${id}` }, { text: '✖ Cancel', callback_data: `c:${id}` }]] });

// Price received: polish photos, write the copy from photo + answers, then show a preview to approve.
async function prepare(id, sellText) {
  const c = await getItem(id);
  if (!c) return say(`I can't find #${id}.`);
  if (c.status === 'listed') return say(`#${id} is already listed.`);
  const d = c.data || {};
  const sell = /^same$/i.test(sellText.trim()) ? d.naira : parseNaira(sellText);
  if (!sell) return say(`I couldn't read a price in "${esc(sellText)}". Reply to the price question again, like 21.5m.`);

  await say(`Polishing ${c.photos.length} photos and writing the caption for #${id}…`);
  const files = await Promise.all(c.photos.map((f) => tgFileDataUri(f)));
  const urls = await Promise.all(files.map((f) => cloudUpload(f, `${FOLDER}/${id}`)));
  const copy = await writeCopy(c, d, sell, files[0].split(',')[1]);
  const box = carBox(copy.box_2d);
  await saveData(id, { ...d, sell, urls, copy, paint: copy.paint, box }, 'review');

  await say(`<b>Preview #${id}</b> · ${esc(d.category)} · ${esc(d.power)} · ${esc(d.body)} · ${fmtN(sell)}${d.naira ? ` (margin ${fmtN(sell - d.naira)})` : ''}\n\nWebsite description:\n${esc(copy.description)}`);
  const post = renderUrl(urls[0], postOpts({ ...d, sell, paint: copy.paint, box }));
  if (!(await warm(post))) await say('The post design failed to draw, so this preview is the plain photo.');
  return sendPhotoSafe(post, urls[0], { caption: postCaption(copy), reply_markup: reviewKeys(id) });
}

async function listCar(id) {
  const c = await getItem(id);
  if (!c) return say(`I can't find #${id}.`);
  if (c.status === 'listed') return say(`#${id} is already listed.`);
  const d = c.data || {};
  if (!d.urls || !d.sell) return say(`#${id} has no preview yet. Tap Approve on it again.`);
  // Keep the post in Cloudinary: its CDN copy survives our deploys (Vercel's cache doesn't) and can be resized for phones.
  const render = renderUrl(d.urls[0], postOpts(d));
  const post = await cloudUpload(render, `carsbyyouni/${id}`, 'q_auto/f_auto').catch(() => render);
  const listed = await sheet('list', {
    id,
    row: {
      // PRICE is unrounded so PRICE × rate shows your exact naira price on the site
      ID: 'CBY-' + id, NAME: d.name, PRICE: d.sell / c.rate, CATEGORY: d.category || 'Used',
      POWER: d.power || 'Fuel', 'BODY TYPE': d.body || '', STATUS: 'Available', IMAGE: [post, ...d.urls].join(','), DESCRIPTION: d.copy.description, // branded post first, then the photos
      'DATE IN': new Date().toISOString().slice(0, 10),
      MILEAGE: d.mileage_km ? `${Number(d.mileage_km).toLocaleString('en-NG')} km` : '', LOCATION: d.location || '',
    },
    cost: d.naira ? d.naira / c.rate : 0, // asking price, same dollar units as PRICE; goes to the private Costs tab
  });
  await rebuild();
  await say(`✅ <b>#${id} ${esc(d.name)}</b> is on the site at ${fmtN(d.sell)}. Pages refresh in a few minutes.`);
  await sharePack(id, d, post);
  // If the sheet copied the photos to Drive (PHOTOS = drive), drop the Cloudinary copies to stay on the free plan.
  if (String(listed.images || '').includes('drive.google.com')) await cloudDelete(d.urls.map(publicIdFromUrl).filter(Boolean)).catch(() => {});
}

// After listing: the post with one-tap buttons. WhatsApp opens with the caption and the car's page link
// (whose preview is the post). Instagram can't be pre-filled from a link, so: save photo, Copy caption, Open Instagram.
async function sharePack(id, d, post) {
  let link = SITE;
  try { // the car's page address, worked out the way the next build will name it
    link = `${SITE}/showroom/${slugOf(parseSheet(await getCsv()).cars, 'CBY-' + id, d.name)}`;
  } catch { /* fall back to the showroom */ }
  const wa = `${d.copy?.whatsapp || d.name}\n\nPhotos and price: ${link}`;
  const ig = `${d.copy?.whatsapp || d.name}\n\nDM us or tap the link in our bio. #carsbyyouni #carsforsale #lagoscars`.slice(0, 256);
  return sendPhotoSafe(post.replace('/f_auto/', '/f_jpg/'), d.urls[0], {
    caption: 'Ready to post.\nWhatsApp: tap Share.\nInstagram: save this photo, tap Copy caption, then Open Instagram and paste.',
    reply_markup: { inline_keyboard: [
      [{ text: '📲 Share on WhatsApp', url: 'https://wa.me/?text=' + encodeURIComponent(wa) }],
      [{ text: '📋 Copy caption', copy_text: { text: ig } }, { text: '📸 Open Instagram', url: 'https://www.instagram.com/' }],
    ] },
  });
}

// Posts in your car groups/channels (SOURCE_CHAT_IDS) go straight to the Inbox, whoever posted them.
const isSource = (chat) => env('SOURCE_CHAT_IDS').split(',').map((x) => x.trim()).includes(String(chat.id));

async function collect(m, react) {
  const text = m.text || m.caption || '';
  const photo = m.photo ? m.photo[m.photo.length - 1].file_id : '';
  if (!photo && !text) return;
  const r = await sheet('collect', { group: m.media_group_id || '', file_id: photo, text });
  // In your own chat: a receipt with the car's number and an Approve button, so you never need the Sheet.
  if (r.created && react) await tg('sendMessage', { chat_id: m.chat.id, reply_to_message_id: m.message_id, text: `Got it, this is car #${r.id}.`,
    reply_markup: { inline_keyboard: [[{ text: `✅ Approve #${r.id}`, callback_data: 'a:' + r.id }]] } }).catch(() => {});
}

async function onMessage(m) {
  const text = m.text || m.caption || '';
  const reply = m.reply_to_message?.text || '';
  const askedFor = reply.match(/^Selling price for #(\d+)/);
  if (askedFor) return prepare(askedFor[1], m.text || '');
  if (/^\/start|^\/help/.test(text)) { await setMenu(); return say(HELP); }
  if (/^\/roundup/.test(text)) return runRoundup();
  if (/^\/refresh/.test(text)) { const r = await rebuild(); return say(r && r.ok ? 'Updating the website from your sheet. Give it about 2 minutes.' : 'I could not start the update. The site still refreshes by itself every morning.'); }
  const approve = text.match(/^\/approve\s*#?(\d+)/);
  if (approve) return startSteps(approve[1]);
  if (/^\/approve/.test(text)) return say('Send /approve and the car\'s Inbox number, like /approve 14.');
  if (/^\/staff\b/.test(text)) return staff.list();
  if (/^\/removestaff/.test(text)) return staff.remove(text.split(/\s+/)[1]);
  const forget = text.match(/^\/forget\s+(\+?[\d\s-]{7,})/);
  if (forget) { const r = await sheet('forget', { phone: forget[1] }); return say(r.error ? 'The Sheet script needs redeploying first.' : `Deleted ${r.removed} lead(s) for that number.`); }
  if (/^\/forget/.test(text)) return say('Send /forget and the buyer\'s phone number, like /forget 08031234567. It deletes their leads.');
  const agentCmd = /^\//.test(text) ? agentAdmin.command(text) : null;
  if (agentCmd) return agentCmd;
  if (isQuestion(m)) return answer(text.replace(/^\/ask\s*/, ''));
  if (/^\/digest/.test(text)) { const r = await runDigest(); if (!r.scanned) await say('Nothing new in the Inbox yet.'); return; }
  return collect(m, true);
}

// Staff: forward cars, /approve, and the step buttons. Prices, listing, money and questions stay with you.
async function onStaffMessage(m) {
  const text = m.text || m.caption || '';
  if (/^Selling price for #/.test(m.reply_to_message?.text || '')) return say('Only Zee sets prices.');
  if (/^\/start|^\/help/.test(text)) return say(esc(staff.STAFF_HELP));
  const approve = text.match(/^\/approve\s*#?(\d+)/);
  if (approve) return startSteps(approve[1]);
  if (/^\//.test(text)) return say('That one is for Zee only. You can forward cars and send /approve 14.');
  if (isQuestion(m)) return say('Business questions are for Zee only.'); // answers come from costs and profit
  return collect(m, true);
}

// Your questions about the business: "/ask …", or any text without a photo that ends in "?".
const isQuestion = (m) => !m.photo && /^\/ask\b|\?\s*$/.test(m.text || '');

const ASK = `You are the back-office assistant for Cars by Youni, a Lagos car reseller run by Zee.
Answer Zee's question using ONLY the sheet data given (listings = cars on the website; PRICE is in US dollars, multiply by the RATE row for naira;
costs = private cost and profit per car; archive = sold cars after 45 days; inbox = car posts received, with status collecting / sent / passed / review / listed).
Be brief and exact: lead with the number or answer, naira like ₦75,000,000, no more than 6 short lines. Do arithmetic carefully.
If the data can't answer it, say what's missing. Return ONLY JSON: {"answer":"..."}`;

async function answer(q) {
  if (!q.trim()) return say('Ask me anything about your cars, like: how many cars are listed? or what profit did I make this month?');
  let data = await sheet('snapshot').catch(() => null);
  if (!data || data.error) {
    // the Sheet script hasn't been redeployed with "snapshot" yet: answer from the public listings only
    data = { listings: (await getCsv()).split('\n').slice(0, 200), note: 'Only the public listings are available: costs, archive and inbox need the Sheet script redeployed.' };
  }
  const r = await gemini(ASK, `Question: ${q}\n\nSheet data (JSON):\n${JSON.stringify(data).slice(0, 120000)}`).catch(() => null);
  return say(r?.answer ? esc(String(r.answer)) : "I couldn't answer that just now. Try again in a minute.");
}

// Approve from the daily pick or by hand (/approve 14): same steps either way.
async function startSteps(id) {
  const c = await getItem(id);
  if (!c) return say(`I can't find #${id} in the Inbox.`);
  if (c.status === 'listed') return say(`#${id} is already listed.`);
  if (!c.photos.length) return say(`#${id} has no photos yet. Send the photos, then tap Approve again.`);
  let d = c.data;
  if (!d?.name) {
    d = await readOne(c).catch(() => null);
    if (!d) return say(`I couldn't read #${id} just now. Try again in a minute, or send /digest.`);
    await saveData(id, d, 'sent');
  }
  return stepMessage(id, d, 0);
}

async function onButton(q, role = 'owner') {
  const [act, id, a, b] = String(q.data || '').split(':');
  // A slow step (reading the car, drawing the post) can outlast Telegram's wait, so it sends the same tap again.
  // That repeat can no longer be answered: skip it, the first run is still finishing the job.
  const fresh = await tg('answerCallbackQuery', { callback_query_id: q.id }).then(() => true, (e) => !/too old|query id is invalid/i.test(e.message));
  if (!fresh) return;
  if (role === 'staff' && !['a', 'f', 'x'].includes(act)) return say('Only Zee can do that.');
  const msg = q.message;
  const mark = (label) => tg('editMessageReplyMarkup', { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: { inline_keyboard: [[{ text: label, callback_data: 'x' }]] } }).catch(() => {});
  if (act === 'st') { await mark(id === 'ok' ? 'Made staff' : 'Ignored'); return staff.decide(a, id === 'ok'); } // staff request
  if (act === 'ag') { await mark(id === 'ok' ? 'Approving…' : 'Rejected'); return agentAdmin.decide(a, id === 'ok'); } // agent application
  if (act === 's') { await sheet('set', { items: [{ id, status: 'skipped' }] }); return mark('Skipped'); }
  if (act === 'a') { await mark('Approved'); return startSteps(id); }
  if (act === 'f') { // an answer to step a: option b
    const st = STEPS[+a], value = st && st.opts[+b];
    if (!value) return;
    const c = await getItem(id);
    const d = { ...(c.data || {}), [st.key]: value };
    await saveData(id, d);
    await mark(`${st.label}: ${value} ✓`);
    return +a + 1 < STEPS.length ? stepMessage(id, d, +a + 1) : askPrice(id, d);
  }
  if (act === 'l') { await mark('Listing…'); return listCar(id); }
  if (act === 'r') { // new caption, same preview
    const c = await getItem(id), d = c.data || {};
    if (!d.urls) return say(`#${id} has no preview yet.`);
    const img = (await tgFileDataUri(c.photos[0])).split(',')[1];
    const copy = await writeCopy(c, d, d.sell, img);
    await saveData(id, { ...d, copy });
    await say(`New website description for #${id}:\n${esc(copy.description)}`);
    return tg('editMessageCaption', { chat_id: msg.chat.id, message_id: msg.message_id, caption: postCaption(copy), reply_markup: reviewKeys(id) });
  }
  if (act === 'c') {
    const c = await getItem(id), d = c.data || {};
    await cloudDelete((d.urls || []).map(publicIdFromUrl).filter(Boolean)).catch(() => {});
    await saveData(id, { ...d, urls: null }, 'skipped');
    return mark('Cancelled');
  }
}

module.exports = async (req, res) => {
  // One-time: open /api/telegram?setup=<CRON_SECRET> in a browser to connect the bot.
  if (req.method === 'GET') {
    if (!okSecret(req.query.setup)) return res.status(401).end();
    const url = `https://${req.headers.host}/api/telegram`;
    await tg('setWebhook', { url, secret_token: env('CRON_SECRET'), allowed_updates: ['message', 'channel_post', 'callback_query'], drop_pending_updates: true });
    if (env('OWNER_CHAT_ID')) await setMenu();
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
      if (!menuSet) { menuSet = true; setMenu(); } // once per server start: the "/" menu is there without asking
      if (u.message) await onMessage(u.message);
      if (u.callback_query) await onButton(u.callback_query);
    } else if (u.message?.chat.type === 'private' || u.callback_query) {
      const member = await staff.find(from.id);
      if (member?.STATUS === 'active') {
        await here.run({ chat: from.id, staff: member.NAME }, () => (u.message ? onStaffMessage(u.message) : onButton(u.callback_query, 'staff')));
      } else if (u.message) await staff.request(from); // first message: ask you whether they're staff
    }
  } catch (e) {
    // Always answer 200 so Telegram doesn't resend the same update in a loop.
    // type and ids only: message text can carry sellers' phone numbers
    console.error('telegram', Object.keys(u).filter((k) => k !== 'update_id').join(), u.update_id, e);
    await tg('sendMessage', { chat_id: from?.id || env('OWNER_CHAT_ID'), text: 'Something failed: ' + e.message }).catch(() => {});
  }
  res.end();
};
