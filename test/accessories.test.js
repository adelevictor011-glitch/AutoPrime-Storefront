const test = require('node:test');
const assert = require('node:assert');
process.env.WHATSAPP_NUMBER = '2349122503132';
const { renderAccessoriesPage } = require('../build.js');
const items = require('../accessories.json');

test('accessories page lists every product with a WhatsApp order link', () => {
  const html = renderAccessoriesPage(items);
  assert.equal(new Set(items.map((p) => p.id)).size, items.length);
  for (const p of items) assert.ok(html.includes(`id="${p.id}"`) && html.includes(encodeURIComponent(p.name)), p.id);
  assert.equal(html.match(/<svg viewBox="0 0 24 24" aria-hidden="true"><\/svg>/), null); // every icon name exists
  assert.ok(!html.includes('undefined'));
  for (const p of items) if (/wikimedia/.test(p.image)) assert.ok(p.credit && html.includes(p.credit.by) && html.includes('creativecommons.org/licenses/by'), p.id); // licence needs credit
  assert.ok(html.includes('jump-cables') && html.includes('jump-starter')); // cables and the battery kit are separate products
});

test('accessory price shows when set, and text is escaped', () => {
  const html = renderAccessoriesPage([{ id: 'x', group: 'G', icon: 'key', name: '<b>Cover</b>', text: 't', price: 25000 }]);
  assert.ok(html.includes('₦25,000') && html.includes('&lt;b&gt;Cover') && !html.includes('<b>Cover'));
});

test('the public product file never carries cost or supplier data', () => {
  const allowed = ['id', 'group', 'icon', 'name', 'text', 'price', 'image', 'credit'];
  for (const p of items) assert.deepEqual(Object.keys(p).filter((k) => !allowed.includes(k)), []);
});
