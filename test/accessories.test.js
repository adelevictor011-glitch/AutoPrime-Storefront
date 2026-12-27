const test = require('node:test');
const assert = require('node:assert');
process.env.WHATSAPP_NUMBER = '2349122503132';
const { renderAccessoriesPage, parseAccessories } = require('../build.js');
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


test('the Accessories tab becomes products: prices, hidden rows, new rows, commas and line breaks', () => {
  const credited = items.find((p) => p.credit);
  const csv = 'ID,NAME,PRICE (NAIRA),STATUS,GROUP,DESCRIPTION,IMAGE\r\n'
    + `${credited.id},Screens,"₦250,000",Available,Interior and comfort,"Says ""hi"", twice\nand again",${credited.image}\r\n`
    + 'key-cover,Key cover,,Hidden,Phone and tech,x,\r\n,USB fan,6000,,,Small fan,https://a.test/f.jpg\r\n,,,Available,,,';
  const out = parseAccessories(csv, items);
  assert.deepEqual(out.map((p) => [p.id, p.price, p.group]), [[credited.id, 250000, 'Interior and comfort'], ['usb-fan', 6000, 'More accessories']]);
  assert.equal(out[0].text, 'Says "hi", twice\nand again');
  assert.ok(out[0].credit && !out[1].credit);
  assert.throws(() => parseAccessories('ID,NAME,PRICE\n1,Camry,9', items)); // the cars tab by mistake
});
