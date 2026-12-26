const test = require('node:test');
const assert = require('node:assert');
process.env.CLOUDINARY_CLOUD_NAME = 'demo';
process.env.CLOUDINARY_API_SECRET = 'abcd';
process.env.CRON_SECRET = 's3cret';
process.env.SHEET_SCRIPT_URL = 'https://sheet.test';
process.env.OWNER_CHAT_ID = '1';
process.env.TELEGRAM_BOT_TOKEN = 't';
process.env.CLOUDINARY_API_KEY = 'k';
const L = require('../api/_lib');

test('price bands', () => {
  assert.equal(L.segment(8e6, false), 'average');
  assert.equal(L.segment(33e6, false), 'average');   // 30–35m used counts as average
  assert.equal(L.segment(35e6, false), 'average');
  assert.equal(L.segment(35.5e6, false), 'affluent');
  assert.equal(L.segment(7e6, false), null);
  assert.equal(L.segment(19e6, true), null);
  assert.equal(L.segment(20e6, true), 'average');
  assert.equal(L.segment(46999999, true), 'average');
  assert.equal(L.segment(47e6, true), 'affluent');
});

test('naira parsing', () => {
  assert.equal(L.parseNaira('18.5m'), 18500000);
  assert.equal(L.parseNaira('₦18,500,000'), 18500000);
  assert.equal(L.parseNaira('45 million'), 45000000);
  assert.equal(L.parseNaira('21.5'), 21500000);
  assert.equal(L.parseNaira('500k'), 500000);
  assert.equal(L.parseNaira(''), 0);
});

test('cloudinary signature matches the docs example', () => {
  assert.equal(L.cloudSign({ eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop', public_id: 'sample_image', timestamp: 1315060510 }),
    'bfd09f95f331f558cbd1320e67aa8d488770583e');
});

test('only our own cloudinary photos get deleted', () => {
  assert.equal(L.publicIdFromUrl(`https://res.cloudinary.com/demo/image/upload/${L.XFORM}/carsbyyouni/12/abc`), 'carsbyyouni/12/abc');
  assert.equal(L.publicIdFromUrl('https://res.cloudinary.com/demo/image/upload/v1/carsbyyouni/12/abc.jpg'), 'carsbyyouni/12/abc');
  assert.equal(L.publicIdFromUrl('https://res.cloudinary.com/other/image/upload/carsbyyouni/1/x'), null);
  assert.equal(L.publicIdFromUrl('https://lh3.googleusercontent.com/u/0/d/xyz'), null);
});

test('photo URLs survive the comma-separated IMAGE cell', () => {
  const url = `https://res.cloudinary.com/demo/image/upload/${L.XFORM}/carsbyyouni/1/a`;
  assert.ok(!url.includes(','));
});

test('secret check', () => {
  assert.ok(L.okSecret('s3cret'));
  assert.ok(!L.okSecret('nope'));
  assert.ok(!L.okSecret(''));
});

test('bookmark post: signed render link, tags, and the Python renderer draws it', () => {
  const crypto = require('crypto');
  const u = new URL(L.renderUrl('https://res.cloudinary.com/demo/image/upload/carsbyyouni/1/a', { name: 'Toyota Land Cruiser Prado', tag: 'affluent' }));
  const d = u.searchParams.get('d');
  assert.equal(u.pathname, '/api/render');
  assert.equal(u.searchParams.get('s'), crypto.createHmac('sha256', process.env.CRON_SECRET).update(d).digest('hex').slice(0, 24));
  assert.deepEqual(JSON.parse(Buffer.from(d, 'base64url')), { src: 'https://res.cloudinary.com/demo/image/upload/carsbyyouni/1/a', name: 'Toyota Land Cruiser Prado', tag: 'affluent' });
  assert.equal(L.tagFor(50e6, false), 'affluent');
  assert.equal(L.tagFor(21.5e6, false), 'great');
  assert.equal(L.tagFor(21.5e6, false, true), 'sold');
  assert.equal(L.bandLabel(21.5e6), 'NGN 20m – 35m');
  // the renderer itself, on a plain grey photo: a 1080x1350 JPEG comes back
  const { execFileSync } = require('child_process');
  const os = require('os'), path = require('path'), fs = require('fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-'));
  execFileSync('python3', ['-c', `from PIL import Image; Image.new('RGB', (800, 600), (90, 90, 90)).save('${dir}/in.jpg')`]);
  execFileSync('python3', ['api/render.py', `${dir}/in.jpg`, `${dir}/out.jpg`, JSON.stringify({ name: '2019 Toyota Camry SE', price: '₦21.5M', tag: 'great', band: L.bandLabel(21.5e6), condition: 'Used', fuel: 'Fuel', body: 'Sedan' })]);
  const size = execFileSync('python3', ['-c', `from PIL import Image; print(Image.open('${dir}/out.jpg').size)`]).toString().trim();
  assert.equal(size, '(1080, 1350)');
});

test('sheet dates in either format', () => {
  const { dateKey } = require('../build');
  assert.equal(dateKey('2026-12-07'), '2026-12-07');
  assert.equal(dateKey('12/7/2026'), '2026-12-07');
  assert.equal(dateKey('12/7/2026 14:00:00'), '2026-12-07');
  assert.equal(dateKey(''), '');
});

test('car box: Gemini 0-1000 [ymin,xmin,ymax,xmax] in, sane fractions out; nonsense falls back', () => {
  const { execFileSync } = require('child_process');
  const py = (b) => execFileSync('python3', ['-c', `import sys; sys.path.insert(0, 'api'); import render; print(render.car_box(${typeof b === 'string' ? b : JSON.stringify(b)}))`]).toString().trim();
  assert.equal(py([0.1, 0.2, 0.9, 0.8]), '[0.1, 0.2, 0.9, 0.8]');
  assert.equal(py([120, 300, 900, 700]), '[0.08, 0.12, 0.92, 0.92]'); // pixels: the Camry bug
  assert.equal(py([0.5, 0.2, 0.55, 0.8]), '[0.08, 0.12, 0.92, 0.92]'); // too thin
  assert.equal(py('None'), '[0.08, 0.12, 0.92, 0.92]');
});

test('List it writes every Sheet1 column (a stray comment once dropped DESCRIPTION) and sends the share pack', async () => {
  const saved = global.fetch;
  let row;
  const tgSent = [];
  const item = { id: 15, status: 'review', rate: 1460, data: { name: '2025 Toyota Camry SE', category: 'Foreign Used', power: 'Hybrid', body: 'Sedan', naira: 69e6, sell: 75e6, urls: ['https://res.cloudinary.com/c/image/upload/q_auto/carsbyyouni/15/a'], copy: { description: 'Deep blue hybrid.' }, paint: 'blue', mileage_km: 45000, location: 'Kaduna' } };
  global.fetch = async (url, o) => {
    if (url === process.env.SHEET_SCRIPT_URL) { const b = JSON.parse(o.body); if (b.action === 'list') row = b.row; return { ok: true, json: async () => (b.action === 'get' ? { item } : { ok: true }) }; }
    if (String(url).includes('api.cloudinary.com')) return { ok: true, json: async () => ({ public_id: 'carsbyyouni/15/post' }) };
    if (String(url).includes('api.telegram.org')) tgSent.push({ url: String(url), ...JSON.parse(o?.body || '{}') });
    return { ok: true, json: async () => ({ ok: true, result: {} }) };
  };
  try {
    const h = require('../api/telegram.js');
    await h({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': process.env.CRON_SECRET }, body: { callback_query: { id: 'q', from: { id: Number(process.env.OWNER_CHAT_ID) }, data: 'l:15', message: { chat: { id: 1 }, message_id: 2 } } } }, { status() { return this; }, json() {}, send() {}, end() {} });
  } finally { global.fetch = saved; }
  for (const k of ['ID', 'NAME', 'PRICE', 'CATEGORY', 'POWER', 'BODY TYPE', 'STATUS', 'IMAGE', 'DESCRIPTION', 'DATE IN', 'MILEAGE', 'LOCATION']) assert.ok(row && row[k], `missing ${k}`);
  assert.match(row.IMAGE, /carsbyyouni\/15\/post,/); // branded post first
  const pack = tgSent.find((m) => m.url.endsWith('/sendPhoto') && m.reply_markup);
  assert.ok(pack, 'no share pack');
  assert.match(pack.photo, /\/f_jpg\//); // Instagram wants a JPG
  const [[wa], [copy, ig]] = pack.reply_markup.inline_keyboard;
  assert.match(wa.url, /^https:\/\/wa\.me\/\?text=/);
  assert.ok(copy.copy_text.text.length <= 256);
  assert.equal(ig.url, 'https://www.instagram.com/');
});

test('car text from adverts cannot close the page script tags', () => {
  const B = require('../build');
  const evil = { name: 'Camry</script><script>alert(1)</script>', description: '</script><img src=x onerror=alert(1)>', category: 'Used', power: 'Fuel', body: 'Sedan', basePrice: 10000, images: ['https://res.cloudinary.com/demo/image/upload/a.jpg'], status: 'Available' };
  const seed = B.renderSeed([evil], 1500);
  assert.equal(seed.match(/<\/script>/g).length, 1); // only the real closing tag
  assert.deepEqual(JSON.parse(seed.slice(seed.indexOf('=') + 1, seed.indexOf(';window.__INITIAL_RATE__')))[0].name, evil.name);
  const page = B.renderCarPage(evil, 'camry', 1500);
  assert.ok(!/<\/script><script>alert/.test(page) && !/<\/script><img/.test(page));
});

test('phone flow: forwarding a car gets a numbered receipt with Approve; Approve reads an unread car on the spot', async () => {
  const saved = global.fetch;
  const sent = [], sets = [];
  const item = { id: 21, text: 'Toyota Corolla 2015, 9.5m, Lagos', photos: ['F1'], status: 'collecting', data: null };
  global.fetch = async (url, o) => {
    const b = JSON.parse(o?.body || '{}');
    if (url === process.env.SHEET_SCRIPT_URL) {
      if (b.action === 'set') sets.push(...b.items);
      return { ok: true, json: async () => (b.action === 'collect' ? { id: 21, created: true } : b.action === 'get' ? { item } : { ok: true }) };
    }
    if (String(url).includes('generativelanguage')) return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify([{ id: 21, name: '2015 Toyota Corolla', price: '9.5m', is_new: false, category: 'Foreign Used', power: 'Fuel', body: 'Sedan', location: 'Lagos', score: 70 }]) }] } }] }) };
    sent.push(b); return { ok: true, json: async () => ({ ok: true, result: {} }) };
  };
  const res = { status() { return this; }, json() {}, send() {}, end() {} };
  const hdr = { 'x-telegram-bot-api-secret-token': process.env.CRON_SECRET };
  const owner = { id: Number(process.env.OWNER_CHAT_ID), type: 'private' };
  try {
    const h = require('../api/telegram.js');
    await h({ method: 'POST', headers: hdr, body: { message: { chat: owner, from: owner, message_id: 5, photo: [{ file_id: 'F1' }], caption: 'Toyota Corolla 2015, 9.5m' } } }, res);
    const receipt = sent.find((m) => /Got it, this is car #21/.test(m.text || ''));
    assert.ok(receipt, 'no receipt');
    assert.equal(receipt.reply_markup.inline_keyboard[0][0].callback_data, 'a:21');
    sent.length = 0;
    await h({ method: 'POST', headers: hdr, body: { callback_query: { id: 'q', from: owner, data: 'a:21', message: { chat: owner, message_id: 6 } } } }, res);
  } finally { global.fetch = saved; }
  assert.equal(sets[0]?.data?.name, '2015 Toyota Corolla'); // read and saved
  assert.equal(sets[0]?.data?.naira, 9.5e6);
  assert.ok(sent.some((m) => /condition|Condition/.test(m.text || m.caption || '')), 'steps did not start');
});

test('questions: "...?" from you is answered from the Sheet snapshot, not saved as a car', async () => {
  const saved = global.fetch;
  const sent = [], actions = [];
  let prompt = '';
  global.fetch = async (url, o) => {
    const b = JSON.parse(o?.body || '{}');
    if (url === process.env.SHEET_SCRIPT_URL) { actions.push(b.action); return { ok: true, json: async () => (b.action === 'snapshot' ? { listings: [['ID', 'NAME'], ['CBY-15', '2025 Toyota Camry SE']], costs: [], archive: [], inbox: [] } : { ok: true }) }; }
    if (String(url).includes('generativelanguage')) { prompt = b.contents[0].parts[0].text; return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"answer":"1 car is listed: 2025 Toyota Camry SE."}' }] } }] }) }; }
    sent.push(b); return { ok: true, json: async () => ({ ok: true, result: {} }) };
  };
  const owner = { id: Number(process.env.OWNER_CHAT_ID), type: 'private' };
  try {
    const h = require('../api/telegram.js');
    await h({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': process.env.CRON_SECRET }, body: { message: { chat: owner, from: owner, message_id: 9, text: 'How many cars are listed?' } } }, { status() { return this; }, json() {}, send() {}, end() {} });
  } finally { global.fetch = saved; }
  assert.deepEqual(actions, ['snapshot']); // never 'collect'
  assert.match(prompt, /How many cars are listed\?/);
  assert.match(prompt, /CBY-15/);
  assert.ok(sent.some((m) => /1 car is listed/.test(m.text || '')));
});

test('/help fills the "/" menu in your chat with every command, and lists them', async () => {
  const saved = global.fetch;
  const calls = [];
  global.fetch = async (url, o) => { calls.push({ url: String(url), body: JSON.parse(o?.body || '{}') }); return { ok: true, json: async () => ({ ok: true, result: {} }) }; };
  const owner = { id: Number(process.env.OWNER_CHAT_ID), type: 'private' };
  try {
    const h = require('../api/telegram.js');
    await h({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': process.env.CRON_SECRET }, body: { message: { chat: owner, from: owner, message_id: 1, text: '/help' } } }, { status() { return this; }, json() {}, send() {}, end() {} });
  } finally { global.fetch = saved; }
  const menu = calls.find((c) => c.url.endsWith('/setMyCommands'));
  assert.ok(menu, 'menu not set');
  assert.deepEqual(menu.body.scope, { type: 'chat', chat_id: owner.id }); // your chat only, never groups
  const names = menu.body.commands.map((c) => c.command);
  for (const n of ['approve', 'digest', 'roundup', 'ask', 'sold', 'paid', 'agents', 'pause', 'resume', 'resetpin']) assert.ok(names.includes(n), n);
  assert.ok(menu.body.commands.every((c) => /^[a-z0-9_]{1,32}$/.test(c.command) && c.description.length <= 256));
  const help = calls.find((c) => c.url.endsWith('/sendMessage') && /Commands/.test(c.body.text));
  assert.match(help.body.text, /\/sold: Mark a car sold/);
});

test('a re-sent button tap (query too old) is skipped quietly instead of "Something failed"', async () => {
  const saved = global.fetch;
  const sent = [];
  global.fetch = async (url, o) => {
    const b = JSON.parse(o?.body || '{}');
    if (String(url).endsWith('/answerCallbackQuery')) return { ok: false, status: 400, json: async () => ({ ok: false, description: 'Bad Request: query is too old and response timeout expired or query ID is invalid' }) };
    sent.push({ url: String(url), ...b });
    return { ok: true, json: async () => ({ ok: true, result: {} }) };
  };
  const owner = { id: Number(process.env.OWNER_CHAT_ID), type: 'private' };
  try {
    const h = require('../api/telegram.js');
    await h({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': process.env.CRON_SECRET }, body: { callback_query: { id: 'old', from: owner, data: 'a:30', message: { chat: owner, message_id: 2 } } } }, { status() { return this; }, json() {}, send() {}, end() {} });
  } finally { global.fetch = saved; }
  assert.equal(sent.filter((m) => /Something failed/.test(m.text || '')).length, 0);
  assert.equal(sent.filter((m) => m.url === process.env.SHEET_SCRIPT_URL).length, 0); // nothing re-done
});

test('/api/cars: good CSV is cached for everyone; a Google error page is refused and never cached', async () => {
  const real = global.fetch;
  const call = async (reply) => {
    global.fetch = async () => reply;
    const out = { headers: {} };
    const res = { setHeader: (k, v) => { out.headers[k] = v; }, status(c) { out.code = c; return res; }, send(b) { out.body = b; } };
    await require('../api/cars')({}, res);
    return out;
  };
  try {
    const good = await call({ ok: true, text: async () => 'ID,NAME\n1,GAC GS3' });
    assert.equal(good.code, 200);
    assert.match(good.headers['Cache-Control'], /s-maxage=60/);
    assert.match(good.body, /GAC GS3/);
    for (const bad of [{ ok: false, status: 429, text: async () => '' }, { ok: true, text: async () => '<!DOCTYPE html><html>' }, { ok: true, text: async () => '' }]) {
      const r = await call(bad);
      assert.equal(r.code, 502);
      assert.equal(r.headers['Cache-Control'], 'no-store');
    }
  } finally { global.fetch = real; }
});

test('share link slug: same as the build gives, whether or not the sheet already has the new car', () => {
  const { slugOf } = require('../build');
  const cars = [{ id: 'CBY-1', name: 'Toyota Camry 2015' }];
  assert.equal(slugOf(cars, 'CBY-2', 'Toyota Camry 2015'), 'toyota-camry-2015-2'); // not in the CSV yet
  assert.equal(slugOf([...cars, { id: 'CBY-2', name: 'Toyota Camry 2015' }], 'CBY-2', 'Toyota Camry 2015'), 'toyota-camry-2015-2'); // already in it
  assert.equal(slugOf([{ id: 'CBY-2', name: 'Lexus RX 350' }], 'CBY-2', 'Lexus RX 350'), 'lexus-rx-350'); // was "lexus-rx-350-2", a dead link
});
