/**
 * Cars by Youni — deploy-time pre-render.
 * Fetches the live Google Sheet and bakes the inventory into the site:
 *   - index.html: visible cards + schema.org ItemList + a data seed (instant hydration)
 *   - showroom/<slug>.html: one crawlable, shareable page per car (own OG image + Car schema)
 * Degrades gracefully: if the fetch fails, it still emits a valid runtime-only site.
 *
 * Local test:  YC_LOCAL_CSV=sample.csv node build.js
 * Prod (Vercel): node build.js   (buildCommand in vercel.json)
 */
const fs = require('fs');
const path = require('path');

const SITE = "https://autoprimecars.vercel.app";
const SHEET_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vT0qeDSTiJkeT9UkU0XvKaoSRpjT6wxCDNeRaiXonPBvpUUo176DlEIxk_qYBDF_2v5Qu4XLim5w3ia/pub?gid=0&single=true&output=csv";
const WHATSAPP = "2349122503132";
const OUT_DIR = path.join(__dirname, 'dist');
const STATIC_FILES = ['agent.html', 'privacy.html', 'robots.txt', 'og-image.png', 'favicon.svg', 'favicon.ico', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest'];

// ---- helpers (mirror the client parser exactly) ----
const cleanImg = (url) => {
  if (!url) return '';
  let t = String(url).trim().replace(/^"|"$/g, '');
  if (t.includes('drive.google.com')) {
    const id = t.match(/[-\w]{25,}/);
    if (id) return `https://lh3.googleusercontent.com/u/0/d/${id[0]}`;
  }
  return t;
};

function parseSheet(text) {
  const rows = text.split(/\r?\n/).filter(r => r.trim() !== '');
  const data = rows.slice(1).map((row, idx) => {
    const cols = row.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/).map(c => c.replace(/^"|"$/g, '').trim());
    return {
      id: cols[0] || idx,
      name: cols[1] || '',
      basePrice: parseFloat((cols[2] || "0").replace(/[^0-9.]/g, '')) || 0,
      category: cols[3] || 'Used',
      power: cols[4] || 'Fuel',
      status: cols[5] || 'Available',
      images: (cols[6] || '').split(',').map(cleanImg).filter(i => i !== ''),
      description: cols[7] || '',
      video: cols[8] || '',
      dateIn: cols[9] || '',
      body: cols[11] || '',  // L = BODY TYPE (J, K are DATE IN, DATE SOLD)
      mileage: cols[12] || '', location: cols[13] || '',  // M, N
    };
  });
  const rateRow = data.find(i => i.id.toString().toUpperCase() === 'RATE');
  const rate = (rateRow && rateRow.basePrice > 0) ? rateRow.basePrice : 1550;
  const cars = data.filter(i => i.id.toString().toUpperCase() !== 'RATE' && i.name.length > 2);
  return { cars, rate };
}

// ---- URL slugs (MUST match the client slugify in template.html) ----
const slugify = (s) => String(s).toLowerCase().normalize('NFKD')
  .replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s-]/g, '')
  .trim().replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'vehicle';

function assignSlugs(cars) {
  const seen = Object.create(null);
  return cars.map(c => {
    let base = slugify(c.name), s = base, n = 1;
    while (seen[s]) { n++; s = base + '-' + n; }
    seen[s] = 1; return s;
  });
}

// The page slug a car will have after the next build: its own row if the sheet already has it, else a new last row.
function slugOf(cars, id, name) {
  const i = cars.findIndex(c => String(c.id) === String(id));
  const slugs = assignSlugs(i < 0 ? [...cars, { name }] : cars);
  return slugs[i < 0 ? slugs.length - 1 : i];
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// JSON inside <script>: escape "<" so a car name or description containing "</script>" can't end the tag (adverts are untrusted).
// Agent links (?ref=TUNDE47): the first agent's code is kept 30 days on the buyer's phone and added to their WhatsApp/email enquiry.
const REF_SCRIPT = "(function(){try{var k='yc_ref',d=2592e6,n=Date.now(),m=location.search.match(/[?&]ref=([A-Za-z]{1,6}\\d{2})(?:&|$)/),s=JSON.parse(localStorage.getItem(k)||'null');if(m&&!(s&&s.t>n-d)){s={c:m[1].toUpperCase(),t:n};localStorage.setItem(k,JSON.stringify(s))}window.__REF__=s&&s.t>n-d?s.c:''}catch(e){window.__REF__=''}})();";
const scriptJson = (v, ...a) => JSON.stringify(v, ...a).replace(/</g, '\\u003c');
const FALLBACK_IMG = `${SITE}/og-image.png`;
// "Price on request" when there is no real price (fixes ₦0 listings)
// The sheet's published CSV keeps PRICE to 2 decimals, so dollars × rate lands a few naira off (₦74,999,996); round to the nearest ₦1,000.
const naira = (base, rate) => Math.round(base * rate / 1000) * 1000;
const priceLabel = (base, rate) => (base > 0) ? ('₦' + naira(base, rate).toLocaleString('en-NG')) : 'Price on request';
const CONTACT_EMAIL = "carsbyyouni@gmail.com";
// Enquiries go to WhatsApp when WHATSAPP_NUMBER is set in Vercel (digits with country code, e.g. 2348012345678), else to email.
const WA = String(process.env.WHATSAPP_NUMBER || '').replace(/\D/g, '');
const contactLink = (subject, body) => WA ? `https://wa.me/${WA}?text=${encodeURIComponent(body)}`
  : `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
const emailLink = (c, rate) => contactLink('Enquiry: ' + c.name,
  `Hi Cars by Youni — I'm interested in the ${c.name} (${priceLabel(c.basePrice, rate)}). Please confirm availability and delivery timelines.`);

// ---- static (crawlable) cards on the home page; each links to its detail page ----
// Same phone-sized copies as the page's sized() in template.html.
const sized = (src, w) => /res\.cloudinary\.com\/[^/]+\/image\/upload\//.test(src) ? src.replace('/image/upload/', `/image/upload/w_${w},c_limit/`)
  : src.startsWith('https://images.unsplash.com/') ? `${src}?w=${w}&q=70&auto=format`
  : src.includes('/api/render?') ? `${src}&w=${w}` : src;

function renderCards(cars, rate, slugs) {
  if (!cars.length) return '';
  const items = cars.map((c, i) => {
    const img = c.images[0] ? sized(c.images[0], 600) : FALLBACK_IMG;
    const sold = String(c.status).toLowerCase() === 'sold';
    const href = `/showroom/${slugs[i]}`;
    return `      <article style="background:rgb(var(--surface));border:1px solid rgb(var(--n100));border-radius:24px;overflow:hidden;box-shadow:0 10px 30px rgb(var(--ink) / .06)">
        <a href="${href}" style="text-decoration:none;color:inherit;display:block">
          <div style="height:220px;background:rgb(var(--surface));display:flex;align-items:center;justify-content:center;padding:20px">
            <img src="${esc(img)}" alt="${esc(c.name)}" ${i === 0 ? 'fetchpriority="high"' : 'loading="lazy"'} style="max-width:100%;max-height:100%;object-fit:contain">
          </div>
          <div style="padding:24px 24px 0">
            <div style="font:700 10px/1.4 'DM Sans',sans-serif;letter-spacing:.15em;text-transform:uppercase;color:rgb(var(--n400))">${esc(c.category)} &middot; ${esc(c.power)}${sold ? ' &middot; Sold' : ''}</div>
            <h3 style="font-family:'Fraunces',serif;font-style:italic;font-weight:900;font-size:22px;color:rgb(var(--ink));margin:8px 0 0">${esc(c.name)}</h3>
            <div style="font-family:'Fraunces',serif;font-style:italic;font-weight:900;font-size:24px;color:rgb(var(--ink));margin-top:10px">${esc(priceLabel(c.basePrice, rate))}</div>
          </div>
        </a>
        <div style="padding:16px 24px 24px">
          <a href="${href}" style="display:inline-block;background:rgb(var(--ink));color:rgb(var(--surface));padding:12px 22px;border-radius:16px;font:900 11px/1 'DM Sans',sans-serif;letter-spacing:.15em;text-transform:uppercase;text-decoration:none">${sold ? 'View (Sold)' : 'View details'}</a>
        </div>
      </article>`;
  }).join('\n');
  return `<section aria-label="Available vehicles" style="max-width:1120px;margin:0 auto;padding:48px 24px;font-family:'DM Sans',sans-serif">
    <h2 style="font-family:'Fraunces',serif;font-style:italic;font-weight:900;font-size:32px;color:rgb(var(--ink));text-align:center;margin:0 0 8px">Available Vehicles</h2>
    <p style="text-align:center;color:rgb(var(--n500));margin:0 0 32px">${cars.length} vehicle${cars.length === 1 ? '' : 's'} in stock &middot; sourced, inspected and delivered nationwide across Nigeria.</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:28px">
${items}
    </div>
  </section>`;
}

// ---- schema.org ItemList for the home page ----
function renderItemList(cars, rate, slugs) {
  if (!cars.length) return '';
  const ld = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    "name": "Cars by Youni — Available Vehicles",
    "numberOfItems": cars.length,
    "itemListElement": cars.map((c, i) => {
      const offer = {
        "@type": "Offer",
        "availability": String(c.status).toLowerCase() === 'sold' ? "https://schema.org/SoldOut" : "https://schema.org/InStock",
        "seller": { "@type": "AutoDealer", "name": "Cars by Youni" }
      };
      if (c.basePrice > 0) { offer.priceCurrency = "NGN"; offer.price = naira(c.basePrice, rate); }
      return {
        "@type": "ListItem",
        "position": i + 1,
        "url": `${SITE}/showroom/${slugs[i]}`,
        "item": {
          "@type": "Car",
          "name": c.name,
          "url": `${SITE}/showroom/${slugs[i]}`,
          "image": c.images[0] || undefined,
          "fuelType": c.power,
          "itemCondition": /new/i.test(c.category) ? "https://schema.org/NewCondition" : "https://schema.org/UsedCondition",
          "offers": offer
        }
      };
    })
  };
  return `<script type="application/ld+json">\n${scriptJson(ld, null, 2)}\n</script>`;
}

function renderSeed(cars, rate, posts = {}) {
  return `<script>window.__INITIAL_CARS__=${scriptJson(cars)};window.__INITIAL_RATE__=${scriptJson(rate)};window.__WA__=${scriptJson(WA)};window.__POSTS__=${scriptJson(posts)};</script>`;
}

// ---- one standalone, crawlable, shareable page per car ----
const YMARK = `<svg viewBox="0 0 120 120" width="34" height="34" fill="none" aria-hidden="true"><rect x="4" y="4" width="112" height="112" rx="24" fill="#0d0d0f"/><path d="M40 20 L46 42 A14 14 0 0 0 74 42 L80 20" stroke="#fff" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/><path d="M47 69 C47 62,54 62,60 69 C66 76,73 76,73 69 C73 62,66 62,60 69 C54 76,47 76,47 69 Z" stroke="#f5a623" stroke-width="7" stroke-linejoin="round"/><path d="M60 82 V99" stroke="#fff" stroke-width="10" stroke-linecap="round"/></svg>`;

// Condition · fuel · body · year · mileage · location, same as carFacts() in template.html.
const carFacts = (c) => [c.category, c.power, c.body, (String(c.name).match(/\b(19|20)\d{2}\b/) || [])[0], c.mileage, c.location].filter(Boolean).join(' · ');

function renderCarPage(c, slug, rate) {
  const imgs = c.images.length ? c.images : [FALLBACK_IMG];
  const main = imgs[0];
  const sold = String(c.status).toLowerCase() === 'sold';
  const price = priceLabel(c.basePrice, rate);
  const url = `${SITE}/showroom/${slug}`;
  const desc = c.description ? c.description.replace(/\s+/g, ' ').trim()
    : `${c.category} ${c.name} — sourced, inspected and delivered nationwide across Nigeria by Cars by Youni.`;
  const metaDesc = `${c.name} — ${price}. ${c.category} · ${c.power}. Nationwide delivery across Nigeria from Cars by Youni.`;

  const offer = { "@type": "Offer", "availability": sold ? "https://schema.org/SoldOut" : "https://schema.org/InStock", "url": url, "seller": { "@type": "AutoDealer", "name": "Cars by Youni" } };
  if (c.basePrice > 0) { offer.priceCurrency = "NGN"; offer.price = naira(c.basePrice, rate); }
  const ld = {
    "@context": "https://schema.org", "@type": "Car", "name": c.name, "url": url,
    "image": imgs, "description": desc, "fuelType": c.power,
    "itemCondition": /new/i.test(c.category) ? "https://schema.org/NewCondition" : "https://schema.org/UsedCondition",
    "brand": { "@type": "Brand", "name": (c.name.split(' ').find(w => /^[A-Za-z]{3,}$/.test(w)) || "Cars by Youni") },
    "offers": offer
  };
  const crumbs = {
    "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
      { "@type": "ListItem", "position": 1, "name": "Cars by Youni", "item": SITE + "/" },
      { "@type": "ListItem", "position": 2, "name": c.name, "item": url }
    ]
  };
  const thumbs = imgs.length > 1 ? `<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px">${imgs.map((im, i) =>
    `<img src="${esc(sized(im, 200))}" data-full="${esc(sized(im, 1080))}" alt="${esc(c.name)} photo ${i + 1}" loading="lazy" onclick="document.getElementById('yc-main').src=this.dataset.full" style="width:84px;height:64px;object-fit:cover;border-radius:12px;cursor:pointer;border:1px solid #e2e8f0;background:#fff">`).join('')}</div>` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(c.name)} | Cars by Youni</title>
<meta name="description" content="${esc(metaDesc)}">
<meta name="robots" content="index, follow, max-image-preview:large">
<meta name="theme-color" content="#0d0d0f">
<link rel="canonical" href="${url}">
<meta property="og:type" content="product">
<meta property="og:site_name" content="Cars by Youni">
<meta property="og:title" content="${esc(c.name)} — Cars by Youni">
<meta property="og:description" content="${esc(metaDesc)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${esc(main)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(c.name)} — Cars by Youni">
<meta name="twitter:description" content="${esc(metaDesc)}">
<meta name="twitter:image" content="${esc(main)}">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<script type="application/ld+json">${scriptJson(ld)}</script>
<script type="application/ld+json">${scriptJson(crumbs)}</script>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,700;0,9..144,900;1,9..144,900&family=DM+Sans:wght@400;500;700&display=swap">
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f5f2;color:#0d0d0f;font-family:'DM Sans',sans-serif;line-height:1.6}
a{color:inherit}.wrap{max-width:900px;margin:0 auto;padding:24px}
.nav{display:flex;align-items:center;gap:12px;padding:18px 24px;position:sticky;top:0;background:rgba(246,245,242,.9);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);border-bottom:1px solid #eceae5}
.brand{font-family:'Fraunces',serif;font-style:italic;font-weight:900;font-size:20px}
.amber{color:#f5a623}.kicker{font-weight:700;font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:#64748b}
h1{font-family:'Fraunces',serif;font-style:italic;font-weight:900;font-size:30px;line-height:1.1;margin:8px 0 10px}
.price{font-family:'Fraunces',serif;font-style:italic;font-weight:900;font-size:30px;margin:0 0 18px}
.stage{background:#fcfcfc;border:1px solid #eceae5;border-radius:24px;padding:20px;text-align:center}
.stage img.main{max-width:100%;max-height:420px;object-fit:contain}
.btn{display:inline-block;background:#0d0d0f;color:#fff;padding:15px 26px;border-radius:16px;font-weight:900;font-size:12px;letter-spacing:.15em;text-transform:uppercase;text-decoration:none}
.btn.ghost{background:transparent;color:#0d0d0f;border:1px solid #cbd5e1}
.sold{display:inline-block;background:#dc2626;color:#fff;padding:6px 14px;border-radius:999px;font-weight:900;font-size:11px;letter-spacing:.1em;text-transform:uppercase;margin-bottom:10px}
.desc{white-space:pre-line;color:#334155;margin:18px 0 26px}
.foot{color:#94a3b8;font-size:12px;text-align:center;padding:40px 24px}
</style>
</head>
<body>
<header class="nav"><a href="/" style="display:flex;align-items:center;gap:10px;text-decoration:none">${YMARK}<span class="brand">Cars by <span class="amber">Youni</span></span></a></header>
<main class="wrap">
  <a href="/" style="text-decoration:none;color:#94a3b8;font-weight:700;font-size:12px;letter-spacing:.1em;text-transform:uppercase">&larr; All vehicles</a>
  <div class="stage" style="margin-top:14px"><img id="yc-main" class="main" src="${esc(sized(main, 1080))}" alt="${esc(c.name)}"></div>
  ${thumbs}
  <div style="margin-top:26px">
    ${sold ? '<span class="sold">Sold</span><br>' : ''}
    <div class="kicker">${esc(carFacts(c))}</div>
    <h1>${esc(c.name)}</h1>
    <div class="price">${esc(price)}</div>
    <p class="desc">${esc(desc)}</p>
    <div style="display:flex;flex-wrap:wrap;gap:10px">
    ${sold ? '' : `<a class="btn" href="${emailLink(c, rate)}" rel="nofollow">${WA ? 'Chat on WhatsApp' : 'Check availability'}</a>`}
    <a class="btn ghost" href="/#request">Can't find it? We'll source it</a>
    </div>
    <p style="color:#64748b;font-size:13px;margin-top:18px">Nationwide delivery across Nigeria &middot; financing available (ask for terms).</p>
  </div>
</main>
<div class="foot">Cars by Youni &middot; a division of Made by Youni Ltd &middot; RC 9411546</div>
<script>${REF_SCRIPT}
if (window.__REF__) document.querySelectorAll('a[href^="https://wa.me/"],a[href^="mailto:"]').forEach(function (a) {
  a.href = a.href.replace(/([?&](?:text|body)=)([^&]*)/, function (m, k, v) { return k + v + encodeURIComponent('\\n(Ref: ' + window.__REF__ + ')'); });
});</script>
</body>
</html>`;
}

// "2026-12-07", "12/7/2026" or "12/7/2026 14:00:00" -> "2026-12-07" ('' if unreadable)
function dateKey(s) {
  const t = String(s || '').trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : '';
}

// Same naira breakpoints as the showroom's Price filter.
const BANDS = [['Under ₦20m', 0, 20e6], ['₦20m – ₦35m', 20e6, 35e6], ['₦35m – ₦47m', 35e6, 47e6], ['₦47m and above', 47e6, Infinity]];

// /best-cars-this-week: available cars added in the last 7 days (topped up with the newest), grouped by price.
function renderWeekPage(cars, rate, slugs, today = new Date()) {
  const weekAgo = new Date(today.getTime() - 7 * 864e5).toISOString().slice(0, 10);
  const list = cars.map((c, i) => ({ c, slug: slugs[i], d: dateKey(c.dateIn) }))
    .filter((x) => String(x.c.status).toLowerCase() !== 'sold' && x.c.basePrice > 0)
    .sort((a, b) => b.d.localeCompare(a.d));
  const fresh = list.filter((x) => x.d >= weekAgo);
  const picks = fresh.length >= 6 ? fresh : list.slice(0, Math.max(6, fresh.length));
  const day = today.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' });
  const card = (x) => `<a class="car" href="/showroom/${x.slug}"><img src="${esc(x.c.images[0] ? sized(x.c.images[0], 600) : FALLBACK_IMG)}" alt="${esc(x.c.name)}" loading="lazy"><div><div class="kicker">${esc(x.c.category)} &middot; ${esc(x.c.power)}${x.c.body ? ' &middot; ' + esc(x.c.body) : ''}</div><b>${esc(x.c.name)}</b><div class="p">${esc(priceLabel(x.c.basePrice, rate))}</div></div></a>`;
  const sections = BANDS.map(([label, lo, hi]) => {
    const inBand = picks.filter((x) => { const n = x.c.basePrice * rate; return n >= lo && n < hi; });
    return inBand.length ? `<h2>${label}</h2>${inBand.map(card).join('')}` : '';
  }).join('');
  const title = 'Best cars for sale in Lagos this week';
  const desc = `${picks.length} vetted cars for sale in Lagos this week, grouped by price: new, foreign used (tokunbo) and Nigerian used. Updated ${day}.`;
  const ld = { "@context": "https://schema.org", "@type": "ItemList", "name": title,
    "itemListElement": picks.map((x, i) => ({ "@type": "ListItem", "position": i + 1, "url": `${SITE}/showroom/${x.slug}`, "name": x.c.name })) };
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title} | Cars by Youni</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${SITE}/best-cars-this-week">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(picks[0] ? picks[0].c.images[0] || FALLBACK_IMG : FALLBACK_IMG)}">
<meta name="theme-color" content="#0d0d0f">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<script type="application/ld+json">${scriptJson(ld)}</script>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@1,9..144,900&family=DM+Sans:wght@400;700&display=swap">
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f5f2;color:#0d0d0f;font-family:'DM Sans',sans-serif;line-height:1.5}
.wrap{max-width:760px;margin:0 auto;padding:24px}h1,h2{font-family:'Fraunces',serif;font-style:italic;font-weight:900}
h1{font-size:30px;line-height:1.1;margin:10px 0}h2{font-size:22px;margin:30px 0 10px}.amber{color:#f5a623}
.kicker{font-weight:700;font-size:11px;letter-spacing:.15em;text-transform:uppercase;color:#94a3b8}
.car{display:flex;gap:14px;align-items:center;background:#fff;border:1px solid #eceae5;border-radius:18px;padding:10px;margin:10px 0;text-decoration:none;color:inherit}
.car img{width:120px;height:90px;object-fit:cover;border-radius:12px;flex:none}.p{font-family:'Fraunces',serif;font-style:italic;font-weight:900;font-size:18px}
.foot{color:#94a3b8;font-size:12px;text-align:center;padding:40px 24px}
</style>
</head>
<body>
<main class="wrap">
<a href="/" style="text-decoration:none;display:flex;align-items:center;gap:10px">${YMARK}<span style="font-family:Fraunces,serif;font-style:italic;font-weight:900;font-size:20px">Cars by <span class="amber">Youni</span></span></a>
<h1>${title}</h1>
<p class="kicker">Updated ${day}</p>
<p>Every car here is sourced and checked by Cars by Youni before it is listed. Tap a car for photos, price and availability.</p>
${sections || '<p>New cars are on the way. Check back soon.</p>'}
<p style="margin-top:30px"><a href="/" style="color:#0d0d0f;font-weight:700">See the full showroom &rarr;</a></p>
</main>
<div class="foot">Cars by Youni &middot; a division of Made by Youni Ltd &middot; RC 9411546</div>
</body>
</html>`;
}

// ---- /accessories: products live in accessories.json (add "price": 25000 to show a price, "image": "https://..." for a photo) ----
const MODEL_BLANK = '[add your model and year]'; // the page swaps this for the car the buyer types
const ACC_ICONS = {
  key: '<circle cx="8" cy="12" r="4"/><path d="M12 12h9M18 12v4M15 12v3"/>',
  mat: '<rect x="4" y="3" width="16" height="18" rx="3"/><path d="M8 8h8M8 12h8M8 16h8"/>',
  seat: '<path d="M8 3h5l2 11H8zM8 14l-1 5h11v-3a2 2 0 0 0-2-2"/>',
  gap: '<path d="M4 4v16h5V4zM15 4v16h5V4zM12 5v10M10 13l2 2 2-2"/>',
  phone: '<rect x="7" y="2" width="10" height="16" rx="2"/><path d="M12 18v4M8 22h8M11 5h2"/>',
  gauge: '<path d="M4 18a9 9 0 1 1 16 0M12 14l4-5"/><circle cx="12" cy="14" r="1.5"/>',
  bolt: '<path d="M13 2L4 14h7l-1 8 10-12h-8z"/>',
  cable: '<path d="M4 3v5M8 3v5M3 8h6v3a3 3 0 0 1-6 0zM16 13v5M20 13v5M15 13h6v-2a3 3 0 0 0-6 0zM6 14v4a3 3 0 0 0 6 0V8a3 3 0 0 1 6 0"/>',
  wrench: '<path d="M3 6h12v6H3zM15 7.5h3v3h-3M18 9h3M6 12l-1 8h5l1-8"/>',
  wheel: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><path d="M3.5 10.5l6 .8M20.5 10.5l-6 .8M12 14.5V21"/>',
  mirror: '<path d="M4 7h12a4 4 0 0 1 4 4v2a5 5 0 0 1-5 5H8a4 4 0 0 1-4-4z"/><circle cx="15" cy="13" r="2.5"/>',
  triangle: '<path d="M12 3l10 17H2zM12 10v4M12 17h.01"/>',
  camera: '<rect x="3" y="7" width="18" height="12" rx="3"/><circle cx="12" cy="13" r="3.5"/><path d="M9 7V4h6v3"/>',
  pin: '<path d="M12 22s7-7 7-12a7 7 0 1 0-14 0c0 5 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/>',
  tv: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8M10 8l4 2-4 2z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
  vacuum: '<path d="M3 20l6-6M8 9l7 7 5-5a5 5 0 0 0-7-7zM2 17l5 5"/>',
  drop: '<path d="M12 3s7 7 7 12a7 7 0 0 1-14 0c0-5 7-12 7-12zM9 15a3 3 0 0 0 3 3"/>',
};

function renderAccessoriesPage(items) {
  const title = 'Car accessories in Lagos';
  const desc = 'Seat covers, phone holders, seat gap fillers, floor mats, tyre inflators, jump starters, dash cams and car care for any car. Order on request from Cars by Youni.';
  const card = (p) => {
    const link = contactLink('Accessory: ' + p.name, `Hi Cars by Youni, I want to order: ${p.name}. My car: ${MODEL_BLANK}. Please confirm price, fit and delivery time.`);
    return `<article class="item" id="${esc(p.id)}">${p.image ? `<img src="${esc(sized(p.image, 320))}" alt="${esc(p.name)}" loading="lazy">`
      : `<div class="pic"><svg viewBox="0 0 24 24" aria-hidden="true">${ACC_ICONS[p.icon] || ''}</svg></div>`}
<div class="info"><h3>${esc(p.name)}</h3><p>${esc(p.text)}</p>
<div class="buy"><b>${p.price > 0 ? '₦' + Number(p.price).toLocaleString('en-NG') : 'Price on request'}</b><a class="btn" href="${esc(link)}" rel="nofollow" aria-label="Order ${esc(p.name)}">Order</a></div></div></article>`;
  };
  const groups = [...new Set(items.map((p) => p.group))];
  // Creative Commons photos must name the photographer and licence
  const licUrl = (l) => `https://creativecommons.org/licenses/${l.slice(3).toLowerCase().replace(' ', '/')}/`;
  const credits = items.filter((p) => p.credit).map((p) => `<a href="${esc(p.credit.url)}">${esc(p.name)}</a> by ${esc(p.credit.by)} (<a href="${esc(licUrl(p.credit.license))}">${esc(p.credit.license)}</a>, cropped)`).join(', ');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title} | Cars by Youni</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${SITE}/accessories">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${SITE}/accessories">
<meta property="og:image" content="${FALLBACK_IMG}">
<meta name="theme-color" content="#0d0d0f">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@1,9..144,900&family=DM+Sans:wght@400;500;700;800&display=swap">
<style>
:root{--ink:#0d0d0f;--amber:#f5a623;--paper:#f6f5f2;--line:#e7e4de;--muted:#5f6670}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:76px}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.5 'DM Sans',system-ui,sans-serif}
h1,h2{font-family:'Fraunces',serif;font-style:italic;font-weight:900;line-height:1.1}h1{font-size:30px;margin:0 0 8px}h2{font-size:22px;margin:30px 0 12px}
.top{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:10px;padding:14px 18px;background:rgba(246,245,242,.94);border-bottom:1px solid var(--line)}
.top a{color:inherit}.brand{display:flex;align-items:center;gap:10px;flex:1;text-decoration:none;font-family:'Fraunces',serif;font-style:italic;font-weight:900;font-size:18px}.brand b{color:var(--amber)}
.top .cars{font-weight:700;font-size:13px;padding:10px 0}
main{max-width:960px;margin:0 auto;padding:22px 18px}.muted{color:var(--muted);margin:0 0 16px;max-width:60ch}
label{display:block;font-weight:700;font-size:13px;margin-bottom:6px}
input{width:100%;max-width:360px;font:16px 'DM Sans',system-ui,sans-serif;padding:12px 14px;border:1px solid #cfcac2;border-radius:12px;background:#fff;color:var(--ink)}
input:focus-visible,a:focus-visible{outline:3px solid #b06f00;outline-offset:2px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,290px),1fr));gap:12px}
.item{display:flex;gap:14px;background:#fff;border:1px solid var(--line);border-radius:18px;padding:14px}
.item img,.pic{width:104px;height:104px;border-radius:14px;flex:none;object-fit:cover;background:var(--ink)}
.pic{display:grid;place-items:center}.pic svg{width:42px;height:42px;fill:none;stroke:var(--amber);stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.info{flex:1;min-width:0;display:flex;flex-direction:column}h3{font-size:16px;line-height:1.25;margin:0 0 4px}.item p{margin:0;font-size:14px;color:var(--muted)}
.buy{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:auto;padding-top:12px}.buy b{font-size:14px}
.btn{display:inline-block;background:var(--ink);color:#fff;border-radius:12px;padding:12px 18px;font-weight:800;font-size:13px;text-decoration:none}.btn.amber{background:var(--amber);color:var(--ink)}
.how{background:#fff;border:1px solid var(--line);border-radius:18px;padding:18px;margin-top:30px}.how h2{margin-top:0}.how ol{margin:0 0 16px;padding-left:20px}
.foot{color:var(--muted);font-size:12px;text-align:center;padding:30px 18px}.foot a{color:inherit}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
</style>
</head>
<body>
<header class="top"><a class="brand" href="/">${YMARK}<span>Cars by <b>Youni</b></span></a><a class="cars" href="/">See cars</a></header>
<main>
<h1>Accessories for your car</h1>
<p class="muted">For all car brands. Every item is sourced on request: we confirm the price, fit and delivery time with you before you pay. Pictures are examples, so the exact item may look different.</p>
<label for="model">Your car (optional)</label>
<input id="model" autocomplete="off" maxlength="60" placeholder="e.g. Toyota Corolla 2015">
${groups.map((g) => `<h2>${esc(g)}</h2><div class="grid">${items.filter((p) => p.group === g).map(card).join('')}</div>`).join('\n')}
<section class="how"><h2>How ordering works</h2><ol><li>Tap Order and send us the message.</li><li>We reply with the price, a photo of the exact item and the delivery time.</li><li>You decide. Nothing is ordered until you agree.</li></ol>
<a class="btn amber" href="${esc(contactLink('Accessory request', `Hi Cars by Youni, I'm looking for an accessory that isn't on your page. My car: ${MODEL_BLANK}. I need: `))}" rel="nofollow">Ask for something else</a></section>
</main>
<div class="foot">Cars by Youni &middot; a division of Made by Youni Ltd &middot; RC 9411546 &middot; <a href="/privacy">Privacy</a>${credits ? `<br>Photos: ${credits}. Others from Unsplash or drawn by us.` : ''}</div>
<script>${REF_SCRIPT}
(function () {
  var links = [].slice.call(document.querySelectorAll('a.btn')), blank = ${scriptJson(encodeURIComponent(MODEL_BLANK))}, input = document.getElementById('model');
  var base = links.map(function (a) { return a.getAttribute('href') + (window.__REF__ ? encodeURIComponent('\\n(Ref: ' + window.__REF__ + ')') : ''); });
  function fill() {
    var car = input.value.trim();
    links.forEach(function (a, i) { a.href = car ? base[i].replace(blank, encodeURIComponent(car)) : base[i]; });
  }
  input.oninput = fill; fill();
})();</script>
</body>
</html>`;
}

function renderSitemap(slugs) {
  const today = new Date().toISOString().slice(0, 10);
  const urls = [`  <url><loc>${SITE}/</loc><lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>1.0</priority></url>`]
    .concat([`  <url><loc>${SITE}/best-cars-this-week</loc><lastmod>${today}</lastmod><changefreq>daily</changefreq><priority>0.9</priority></url>`])
    .concat([`  <url><loc>${SITE}/accessories</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>`])
    .concat(slugs.map(s => `  <url><loc>${SITE}/showroom/${s}</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>`));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

async function getCsv() {
  if (process.env.YC_LOCAL_CSV) return fs.readFileSync(process.env.YC_LOCAL_CSV, 'utf8');
  const res = await fetch(`${SHEET_CSV_URL}&t=${Date.now()}`);
  if (!res.ok) throw new Error('sheet fetch ' + res.status);
  const text = await res.text();
  if (/^\s*(<|$)/.test(text)) throw new Error('sheet returned a web page or nothing, not CSV'); // Google's error pages can arrive as 200
  return text;
}

// Compile the page's JSX once at deploy, so phones skip downloading and running Babel in the browser.
// If esbuild is missing or the compile fails, the page keeps in-browser Babel and still works.
function precompile(html) {
  const m = html.match(/<script type="text\/babel">([\s\S]*?)<\/script>/);
  if (!m) return html;
  try {
    const js = require('esbuild').transformSync(m[1], { loader: 'jsx', minify: true, target: 'es2018' }).code;
    console.log(`[build] precompiled JSX (${(m[1].length / 1024).toFixed(0)} KB -> ${(js.length / 1024).toFixed(0)} KB), Babel dropped`);
    // a module script runs after the page has painted, so phones see the pre-rendered cars while React loads
    return html.replace(m[0], () => `<script type="module">${js}</script>`)
      .replace(/\s*<script src="https:\/\/unpkg\.com\/@babel\/standalone\/babel\.min\.js"><\/script>/, '');
  } catch (e) {
    console.warn('[build] JSX precompile failed, keeping in-browser Babel:', e.message);
    return html;
  }
}

// React from our own domain: one same-origin file instead of two unpkg scripts with redirects.
// Falls back to unpkg if react isn't installed or the bundle fails.
function vendorReact(html) {
  try {
    const v = require('react/package.json').version;
    const name = `vendor/react-${v}.js`;
    require('esbuild').buildSync({
      stdin: { contents: "import * as R from 'react'; import * as D from 'react-dom'; import * as C from 'react-dom/client'; window.React = R; window.ReactDOM = { ...D, ...C };", resolveDir: __dirname },
      bundle: true, minify: true, define: { 'process.env.NODE_ENV': '"production"' }, outfile: path.join(OUT_DIR, name),
      nodePaths: (process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean),
    });
    console.log(`[build] bundled React ${v} -> /${name}`);
    return html.replace(/<script src="https:\/\/unpkg\.com\/react@18[^"]*"><\/script>\s*<script src="https:\/\/unpkg\.com\/react-dom@18[^"]*"><\/script>/, `<script src="/${name}" defer></script>`);
  } catch (e) {
    console.warn('[build] React bundle failed, keeping unpkg:', e.message);
    return html;
  }
}

// Branded posts saved as /api/render links (cars listed before Dec 12) are drawn on request, and every deploy wipes
// Vercel's copy, so phones wait for a redraw. Store each one in Cloudinary once and serve that instead.
async function persistPosts(cars) {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME, map = {};
  if (!cloud || !process.env.CLOUDINARY_API_SECRET) return map;
  const { cloudUpload } = require('./api/_lib');
  for (const c of cars) {
    const src = c.images[0];
    if (!src || !src.includes('/api/render?')) continue;
    const id = require('crypto').createHash('sha1').update(src).digest('hex').slice(0, 16);
    try {
      const have = await fetch(`https://res.cloudinary.com/${cloud}/image/upload/carsbyyouni/posts/${id}`, { method: 'HEAD' });
      if (!have.ok) await cloudUpload(src, 'carsbyyouni/posts', 'q_auto/f_auto', id); // Cloudinary fetches the post once
      map[src] = c.images[0] = `https://res.cloudinary.com/${cloud}/image/upload/q_auto/f_auto/carsbyyouni/posts/${id}`;
    } catch (e) {
      console.warn('[build] could not store post for', c.name, e.message); // keeps the /api/render link
    }
  }
  if (Object.keys(map).length) console.log(`[build] serving ${Object.keys(map).length} posts from Cloudinary`);
  return map;
}

async function main() {
  const template = fs.readFileSync(path.join(__dirname, 'template.html'), 'utf8');
  let cars = [], rate = 1550, ok = false, posts = {};
  try {
    ({ cars, rate } = parseSheet(await getCsv()));
    ok = true;
    posts = await persistPosts(cars);
    console.log(`[build] pre-rendered ${cars.length} vehicles (rate ₦${rate}).`);
  } catch (e) {
    console.warn('[build] sheet fetch failed — emitting runtime-only build:', e.message);
  }

  const slugs = ok ? assignSlugs(cars) : [];
  const html = precompile(template)
    .replace('<!--YC:ITEMLIST-->', ok ? renderItemList(cars, rate, slugs) : '')
    .replace('<!--YC:INITIAL-->', ok ? renderSeed(cars, rate, posts) : '')
    .replace('<!--YC:CARDS-->', ok ? renderCards(cars, rate, slugs) : '')
    .replace('<!--YC:REF-->', () => REF_SCRIPT);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'index.html'), vendorReact(html));

  // one page per car
  if (ok && cars.length) {
    const dir = path.join(OUT_DIR, 'showroom');
    fs.mkdirSync(dir, { recursive: true });
    cars.forEach((c, i) => fs.writeFileSync(path.join(dir, slugs[i] + '.html'), renderCarPage(c, slugs[i], rate)));
    console.log(`[build] wrote ${cars.length} car pages to dist/showroom/`);
  }

  if (ok) {
    fs.writeFileSync(path.join(OUT_DIR, 'best-cars-this-week.html'), renderWeekPage(cars, rate, slugs));
    console.log('[build] wrote best-cars-this-week');
  }

  fs.writeFileSync(path.join(OUT_DIR, 'accessories.html'), renderAccessoriesPage(require('./accessories.json')));

  // sitemap: homepage + every car page (fallback to the static file if the build has no data)
  if (ok && cars.length) {
    fs.writeFileSync(path.join(OUT_DIR, 'sitemap.xml'), renderSitemap(slugs));
    console.log(`[build] wrote sitemap with ${cars.length + 1} urls`);
  } else if (fs.existsSync(path.join(__dirname, 'sitemap.xml'))) {
    fs.copyFileSync(path.join(__dirname, 'sitemap.xml'), path.join(OUT_DIR, 'sitemap.xml'));
  }

  // brand pieces for the bot's post design (Cloudinary pulls them from here on /brandsetup)
  fs.mkdirSync(path.join(OUT_DIR, 'brand'), { recursive: true });
  for (const f of fs.readdirSync(path.join(__dirname, 'brand'))) fs.copyFileSync(path.join(__dirname, 'brand', f), path.join(OUT_DIR, 'brand', f));

  for (const f of STATIC_FILES) {
    if (fs.existsSync(path.join(__dirname, f))) fs.copyFileSync(path.join(__dirname, f), path.join(OUT_DIR, f));
  }
  console.log('[build] wrote dist/index.html' + (ok ? '' : ' (runtime fallback)'));
}

module.exports = { SITE, SHEET_CSV_URL, getCsv, dateKey, renderWeekPage, renderAccessoriesPage, parseSheet, cleanImg, slugify, assignSlugs, slugOf, priceLabel, carFacts, sized, renderCards, renderItemList, renderSeed, renderCarPage, renderSitemap };
if (require.main === module) main();
