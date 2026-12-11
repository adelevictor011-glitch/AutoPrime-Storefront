// Shared helpers for the car-scout bot. Files starting with "_" are not routes on Vercel.
const crypto = require('crypto');

const env = (k) => process.env[k] || '';
// Lot to Listing "Showroom polish", one effect per step: the sheet's IMAGE cell splits URLs on commas.
const XFORM = 'e_improve/e_auto_contrast/e_auto_brightness/e_saturation:25/e_sharpen:60/q_auto/f_auto';
const FOLDER = 'carsbyyouni';

// ---- buyer bands (naira) ----
// average: used 8m–35m, new 20m–46,999,999 · affluent: used >35m, new >=47m
function segment(priceNaira, isNew) {
  const p = Number(priceNaira) || 0;
  if (isNew) return p >= 47e6 ? 'affluent' : p >= 20e6 ? 'average' : null;
  return p > 35e6 ? 'affluent' : p >= 8e6 ? 'average' : null;
}

// "18.5m", "₦18,500,000", "18.5 million", "45M" -> 18500000
function parseNaira(s) {
  const m = String(s || '').toLowerCase().replace(/[₦,\s]/g, '').match(/(\d+(?:\.\d+)?)(m|million|k)?/);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  return Math.round(m[2] === 'k' ? n * 1e3 : (m[2] || n < 1000) ? n * 1e6 : n);
}

// ---- Telegram ----
async function tg(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env('TELEGRAM_BOT_TOKEN')}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const d = await r.json();
  if (!d.ok) throw new Error(`telegram ${method}: ${d.description}`);
  return d.result;
}
const say = (text, extra = {}) => tg('sendMessage', { chat_id: env('OWNER_CHAT_ID'), text, parse_mode: 'HTML', ...extra });

async function tgFileDataUri(fileId) {
  const f = await tg('getFile', { file_id: fileId });
  const r = await fetch(`https://api.telegram.org/file/bot${env('TELEGRAM_BOT_TOKEN')}/${f.file_path}`);
  if (!r.ok) throw new Error('telegram file ' + r.status);
  return 'data:image/jpeg;base64,' + Buffer.from(await r.arrayBuffer()).toString('base64');
}

// ---- Google Sheet (via the Apps Script web app in sheet/apps-script.gs) ----
async function sheet(action, data = {}) {
  const r = await fetch(env('SHEET_SCRIPT_URL'), {
    method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ secret: env('CRON_SECRET'), action, ...data }),
  });
  const d = await r.json();
  if (d.error) throw new Error('sheet ' + action + ': ' + d.error);
  return d;
}

// ---- Gemini ----
// Busy or failing models are retried briefly, then the lighter fallback model is tried.
const RETRY = new Set([429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// imageB64: optional JPEG (base64) the model looks at alongside the text.
async function gemini(system, user, imageB64) {
  const models = [env('GEMINI_MODEL') || 'gemini-flash-latest', env('GEMINI_FALLBACK_MODEL') || 'gemini-3.5-flash-lite'];
  let last = '';
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await sleep(3000);
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env('GEMINI_API_KEY') },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }, ...(imageB64 ? [{ inline_data: { mime_type: 'image/jpeg', data: imageB64 } }] : [])] }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
      });
      const d = await r.json().catch(() => ({}));
      const text = d.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      if (text) return JSON.parse(text.replace(/```json|```/g, ''));
      last = JSON.stringify(d.error || d).slice(0, 200);
      if (!RETRY.has(r.status)) break; // a bad key or request won't fix itself; try the next model
    }
  }
  throw new Error('gemini: ' + last);
}

// ---- Cloudinary ----
function cloudSign(params) {
  const s = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&');
  return crypto.createHash('sha1').update(s + env('CLOUDINARY_API_SECRET')).digest('hex');
}

async function cloudUpload(dataUri, folder) {
  const params = { folder, timestamp: Math.floor(Date.now() / 1000) };
  const form = new URLSearchParams({ ...params, file: dataUri, api_key: env('CLOUDINARY_API_KEY'), signature: cloudSign(params) });
  const r = await fetch(`https://api.cloudinary.com/v1_1/${env('CLOUDINARY_CLOUD_NAME')}/image/upload`, { method: 'POST', body: form });
  const d = await r.json();
  if (!d.public_id) throw new Error('cloudinary upload: ' + JSON.stringify(d.error || d).slice(0, 200));
  return `https://res.cloudinary.com/${env('CLOUDINARY_CLOUD_NAME')}/image/upload/${XFORM}/${d.public_id}`;
}

// Pulls "carsbyyouni/12/abc" out of a delivery URL; ignores anything not on our cloud/folder.
function publicIdFromUrl(url) {
  const m = String(url).match(/res\.cloudinary\.com\/([^/]+)\/image\/upload\/(?:.*?\/)?(carsbyyouni\/[^.?\s]+?)(?:\.\w+)?$/);
  return m && m[1] === env('CLOUDINARY_CLOUD_NAME') ? m[2] : null;
}

async function cloudDelete(publicIds) {
  if (!publicIds.length) return 0;
  const auth = Buffer.from(`${env('CLOUDINARY_API_KEY')}:${env('CLOUDINARY_API_SECRET')}`).toString('base64');
  const qs = publicIds.map((id) => 'public_ids[]=' + encodeURIComponent(id)).join('&');
  const r = await fetch(`https://api.cloudinary.com/v1_1/${env('CLOUDINARY_CLOUD_NAME')}/resources/image/upload?${qs}`, {
    method: 'DELETE', headers: { Authorization: 'Basic ' + auth },
  });
  const d = await r.json();
  return Object.values(d.deleted || {}).filter((v) => v === 'deleted').length;
}

// ---- ready-to-post images (Cloudinary draws the text on the fly) ----
// Text in a layer must have commas and slashes double-escaped.
const layerText = (t) => encodeURIComponent(String(t)).replace(/%2C/g, '%252C').replace(/%2F/g, '%252F');

// Carousel cover: photo with one big headline (the 9pm roundup's first slide).
function coverImage(src, { headline }) {
  const pid = publicIdFromUrl(src);
  const layer = `l_text:Anton@google_120:${layerText(headline)},co_white,b_rgb:0d0d0f,w_1000,c_fit/fl_layer_apply,g_center`;
  return `https://res.cloudinary.com/${env('CLOUDINARY_CLOUD_NAME')}/${pid ? 'image/upload' : 'image/fetch'}/c_fill,g_auto,w_1080,h_1350/${XFORM}/${layer}/${pid || encodeURIComponent(src)}`;
}

// ---- the bookmark post (approved Dec 2026): 1080x1350, ribbon = tag, backdrop tint = car paint ----
// Brand pieces live in Cloudinary under carsbyyouni/brand (uploaded from the site by /brandsetup).
const BRAND = 'carsbyyouni:brand:';
const TAGS = {
  great: { label: 'Great value', color: 'f5a623', text: '0d0d0f' },
  affluent: { label: 'Affluent pick', color: 'd9b26f', text: '0d0d0f' },
  sold: { label: 'Sold', color: 'd63b3b', text: 'ffffff' },
};
// Professional pairings, not the car's own colour: light paint on graphite, red/gold on navy, and so on.
const PAINT_PALETTE = { white: 'graphite', silver: 'graphite', grey: 'graphite', gray: 'graphite', black: 'slate', red: 'midnight', orange: 'midnight', yellow: 'midnight', gold: 'midnight', blue: 'espresso', green: 'forest', brown: 'forest', beige: 'forest' };
const FUEL_COLOR = { Fuel: 'f0d9b5', Electric: '7fd6c4', Hybrid: 'a8d58a' };
const BRAND_FILES = ['logo', 'px', 'ribbon-great', 'ribbon-affluent', 'ribbon-sold', 'glow-great', 'glow-affluent', 'glow-sold',
  'tint-graphite', 'tint-slate', 'tint-midnight', 'tint-espresso', 'tint-forest'];

const tagFor = (naira, isNew, sold) => (sold ? 'sold' : segment(naira, isNew) === 'affluent' ? 'affluent' : 'great');
// NGN, not ₦: DM Sans (the strip font) has no naira sign.
const bandLabel = (n) => (n < 20e6 ? 'Under NGN 20m' : n < 35e6 ? 'NGN 20m – 35m' : n < 47e6 ? 'NGN 35m – 47m' : 'NGN 47m and above');
// "2019 Toyota Camry SE" -> "Camry SE"; short names stay whole.
function shortName(name) {
  const w = String(name || '').replace(/^\s*(19|20)\d{2}\s+/, '').trim().split(/\s+/);
  return (w.length > 2 ? w.slice(1) : w).join(' ');
}

const font = (family, size, weight) => `${encodeURIComponent(family)}@google_${size}${weight ? '_' + weight : ''}`;
const rect = (w, h, color, x, y, g = 'south_west') => `l_${BRAND}px,w_${w},h_${h},c_scale,e_colorize:100,co_rgb:${color}/fl_layer_apply,g_${g},x_${x},y_${y}`;
const text = (f, t, color, x, y, g = 'south_west', extra = '') => `l_text:${f}:${layerText(t)},co_rgb:${color}${extra}/fl_layer_apply,g_${g},x_${x},y_${y}`;

function postImage(src, o) {
  const pid = publicIdFromUrl(src);
  const tag = TAGS[o.tag] || TAGS.great;
  const palette = ['graphite', 'slate', 'midnight', 'espresso', 'forest'].includes(o.palette) ? o.palette : 'graphite';
  const tagKey = TAGS[o.tag] ? o.tag : 'great';
  const short = shortName(o.name).toUpperCase();
  // the name must end above the tag word (which starts near y 775)
  const size = Math.max(60, Math.min(112, Math.floor(680 / (short.length * 0.47))));
  const tagLen = tag.label.length * 13;
  const segs = [['Condition', o.condition, 'f6f5f2', '0d0d0f'], ['Fuel', o.fuel, FUEL_COLOR[o.fuel] || 'f0d9b5', '0d0d0f'],
    ['Body', o.body, 'c9d3e0', '0d0d0f'], ['Price', o.tag === 'sold' ? 'Sold' : o.band, tag.color, tag.text]];
  const layers = [
    // photo: subject-aware crop, sharp band on a blurred copy of itself, cinematic grade
    'c_fill,ar_1.4,g_auto', 'c_pad,w_1080,h_1350,b_blurred:400:15', 'e_auto_color', 'e_contrast:20', 'e_vibrance:30',
    `l_${BRAND}tint-${palette}/fl_layer_apply,g_north_west`,
    `l_${BRAND}glow-${tagKey}/fl_layer_apply,g_north_west`,
    `l_${BRAND}logo,w_56,r_12/fl_layer_apply,g_north_west,x_48,y_48`,
    text(font('DM Sans', 17, 800), 'CARS BY YOUNI', 'ffffff', 118, 66, 'north_west'),
    // bookmark ribbon (its PNG has a 30px shadow margin) with the model name running down it
    `l_${BRAND}ribbon-${tagKey}/fl_layer_apply,g_north_east,x_6,y_0`,
    text(font('Anton', size), short, tag.text, Math.round(36 + (150 - size * 1.2) / 2), 70, 'north_east', ',a_90'),
    text(font('DM Sans', 15, 800), tag.label.toUpperCase(), tag.text, 101, Math.max(700, 944 - tagLen), 'north_east', ',a_90'),
    // big price, full name, footer
    text(font('Anton', 150), o.tag === 'sold' ? 'SOLD' : o.price, 'ffffff', 52, 180),
    text(font('DM Sans', 30, 800), String(o.name || '').toUpperCase(), 'ffffff', 52, 134),
    rect(40, 3, tag.color, 52, 108),
    text(font('DM Sans', 15, 500), 'Checked before listing · autoprimecars.vercel.app', 'e9e6df', 104, 100),
    // filter strip along the bottom edge
    ...segs.flatMap(([label, value, bg, fg], i) => [
      rect(270, 64, bg, i * 270, 0),
      text(font('DM Sans', 11, 800), label.toUpperCase(), fg, i * 270 + 20, 38),
      text(font('DM Sans', 18, 800), value || '—', fg, i * 270 + 20, 10),
    ]),
    'q_auto,f_jpg',
  ].join('/');
  return `https://res.cloudinary.com/${env('CLOUDINARY_CLOUD_NAME')}/${pid ? 'image/upload' : 'image/fetch'}/${layers}/${pid || encodeURIComponent(src)}`;
}

// Upload (or refresh) the brand pieces from the website into Cloudinary. Run once via /brandsetup.
async function uploadBrand(site) {
  const done = [];
  for (const n of BRAND_FILES) {
    const params = { overwrite: 'true', public_id: `carsbyyouni/brand/${n}`, timestamp: Math.floor(Date.now() / 1000) };
    const form = new URLSearchParams({ ...params, file: `${site}/brand/${n}.png`, api_key: env('CLOUDINARY_API_KEY'), signature: cloudSign(params) });
    const r = await fetch(`https://api.cloudinary.com/v1_1/${env('CLOUDINARY_CLOUD_NAME')}/image/upload`, { method: 'POST', body: form });
    const d = await r.json();
    if (!d.public_id) throw new Error(`brand ${n}: ` + JSON.stringify(d.error || d).slice(0, 150));
    done.push(n);
  }
  return done;
}

// Send a photo by URL; if Telegram can't fetch it (e.g. an overlay error), send the fallback photo instead.
async function sendPhotoSafe(photo, fallback, extra) {
  try { return await tg('sendPhoto', { chat_id: env('OWNER_CHAT_ID'), photo, ...extra }); }
  catch (e) { return tg('sendPhoto', { chat_id: env('OWNER_CHAT_ID'), photo: fallback, ...extra }); }
}

const rebuild = () => env('VERCEL_DEPLOY_HOOK') ? fetch(env('VERCEL_DEPLOY_HOOK'), { method: 'POST' }) : null;

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const fmtN = (n) => '₦' + (n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'm' : Math.round(n).toLocaleString('en-NG'));

// Constant-time secret check.
function okSecret(given) {
  const a = Buffer.from(String(given || '')), b = Buffer.from(env('CRON_SECRET'));
  return b.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { layerText, postImage, coverImage, uploadBrand, tagFor, bandLabel, shortName, PAINT_PALETTE, BRAND_FILES, sendPhotoSafe, env, XFORM, FOLDER, segment, parseNaira, tg, say, tgFileDataUri, sheet, gemini, cloudSign, cloudUpload, publicIdFromUrl, cloudDelete, rebuild, esc, fmtN, okSecret };
