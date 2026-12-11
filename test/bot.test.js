const test = require('node:test');
const assert = require('node:assert');
process.env.CLOUDINARY_CLOUD_NAME = 'demo';
process.env.CLOUDINARY_API_SECRET = 'abcd';
process.env.CRON_SECRET = 's3cret';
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

test('bookmark post: layers, tags, palettes', () => {
  assert.equal(L.layerText('₦21.5m, A/C'), '%E2%82%A621.5m%252C%20A%252FC');
  const u = L.postImage(`https://res.cloudinary.com/demo/image/upload/${L.XFORM}/carsbyyouni/1/a`, {
    name: '2019 Toyota Camry, SE', price: '₦21.5m', tag: 'great', palette: 'midnight', condition: 'Foreign Used', fuel: 'Fuel', body: 'Sedan', band: 'NGN 20m – 35m' });
  assert.ok(u.startsWith('https://res.cloudinary.com/demo/image/upload/c_fill,ar_1.4,g_auto/'));
  assert.ok(u.endsWith('/carsbyyouni/1/a'));
  for (const piece of ['tint-midnight', 'glow-great', 'ribbon-great', 'Anton@google', 'CAMRY%252C%20SE', 'Foreign%20Used', 'e_colorize:100,co_rgb:f0d9b5']) assert.ok(u.includes(piece), piece);
  assert.ok(!/\/\//.test(u.replace('https://', '')), 'no empty transformation step');
  assert.equal(L.tagFor(50e6, false), 'affluent');
  assert.equal(L.tagFor(21.5e6, false), 'great');
  assert.equal(L.tagFor(21.5e6, false, true), 'sold');
  assert.equal(L.bandLabel(21.5e6), 'NGN 20m – 35m');
  assert.equal(L.shortName('2019 Toyota Camry SE'), 'Camry SE');
  assert.equal(L.shortName('BMW M4'), 'BMW M4');
  for (const n of L.BRAND_FILES) assert.ok(require('fs').existsSync(`brand/${n}.png`), n);
});

test('sheet dates in either format', () => {
  const { dateKey } = require('../build');
  assert.equal(dateKey('2026-12-07'), '2026-12-07');
  assert.equal(dateKey('12/7/2026'), '2026-12-07');
  assert.equal(dateKey('12/7/2026 14:00:00'), '2026-12-07');
  assert.equal(dateKey(''), '');
});
