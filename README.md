# Youni Cars — Vehicle Sourcing & Nationwide Delivery

**Youni Cars** — the automotive brand of **Made by Youni Ltd (RC 9411546)** — is a digital
showroom that sources, inspects and delivers quality vehicles across Nigeria.

## How it works

The site is one React page (`template.html`) that reads live inventory from a published
Google Sheet CSV every 120 seconds. At **deploy time**, a small build step (`build.js`)
fetches the same sheet and *bakes the current cars into the HTML* — visible cards, a
schema.org `ItemList`, and a data seed — so search engines and AI crawlers (which don't
run JavaScript) can read the inventory. Real visitors still get the live, auto-refreshing app.

- Live view (visitors): always current — refreshes every 120s from the sheet.
- Pre-rendered snapshot (crawlers): reflects the sheet **as of the last deploy**. Redeploy
  to refresh what Google/AI see (see "Keeping the snapshot fresh").

## Files

| File | Purpose |
| --- | --- |
| `template.html` | The site source. Tailwind is precompiled inline (no CDN); React + Babel load from CDN. Opens standalone too — without the build it just falls back to the runtime fetch. |
| `build.js` | Deploy-time pre-render. Fetches the sheet, injects cars + structured data, writes `dist/index.html`. Fails safe: if the fetch errors, it still emits a working runtime-only site. |
| `package.json` | Declares Node ≥18 and the `build` script. |
| `vercel.json` | Sets `buildCommand: node build.js`, `outputDirectory: dist`. |
| `robots.txt` | Allows Google + AI crawlers (GPTBot, ClaudeBot, PerplexityBot, …). Copied into `dist/` by the build. |
| `sitemap.xml` | Single-URL sitemap. Copied into `dist/` by the build. |

## Deploy (Vercel)

1. Push all the files above to a GitHub repo (root level).
2. Import the repo in Vercel. Thanks to `vercel.json`, **no dashboard config is needed** —
   it runs `node build.js` and serves `dist/`.
3. Deploy.

To go back to pure no-build: rename `template.html` to `index.html`, delete the
`buildCommand`/`outputDirectory` lines from `vercel.json`, and deploy. You lose crawlable
inventory but keep the live app.

## Keeping the snapshot fresh

The crawlable cards update on each deploy. To refresh automatically, create a Vercel
**Deploy Hook** (Project → Settings → Git → Deploy Hooks) and ping its URL on a schedule
(e.g. a free cron at cron-job.org nightly, or a Google Apps Script trigger on sheet edit).

## Staff and security

- **Staff.** Anyone who messages the bot privately sends you a *Make staff / Ignore* request. Staff can forward cars, tap Approve or send `/approve 14`, and answer condition, fuel and body. The price question then comes to you; only you set prices, list, and use `/sold /paid /agents /ask /digest /roundup`. `/staff` lists them, `/removestaff ID` removes one. Kept in the private **Staff** tab.
- **Privacy (NDPA).** `/privacy` explains what is kept. `/forget 0803…` deletes a buyer's leads. Each night the Sheet script also deletes Lost/Sold leads untouched for 12 months.
- **Secrets.** `AGENT_SECRET` (optional, letters and numbers) signs agent sessions; change it to sign every agent out without touching `CRON_SECRET`. After changing `CRON_SECRET`, redeploy, then open `/api/telegram?setup=<new secret>` once and update `SECRET` in the Sheet script's properties.
- Agent photos upload through `/api/agent?a=photo` (3 MB each, 60 a day), never straight to Cloudinary. Applications: 3 a day per network (stored hashed). Wrong PINs lock an agent for 15 minutes and tell you.

## Set your domain

Replace `REPLACE_WITH_YOUR_DOMAIN` in `robots.txt`, `sitemap.xml`, and the canonical/OG tags
in `template.html` with your real domain. Optionally add `og-image.png` (1200×630) for link previews.

## Editing notes

- **Inventory:** edit the Google Sheet (columns: A=ID/RATE, B=Name, C=Price, D=Category,
  E=Power, F=Status, G=Image, H=Description, I=Video). Redeploy to refresh the crawlable snapshot.
- **Accessories (`/accessories`):** edit the sheet's **Accessories** tab (publish that tab on its own: File → Share → Publish to web → Accessories → CSV),
  then send the bot `/refresh`. If the tab can't be read, the build uses `accessories.json`. There, add `"price": 25000` (naira) to show a price and
  `"image": "https://…"` for a photo; without them the page shows "Price on request" and a drawn icon. The current
  photos are free Unsplash examples: swap in your own when stock arrives.
  This repo is public, so never put supplier links, cost prices or margins in that file.
- **Currency:** defaults to Naira (₦); USD toggle available.
- **Design/new Tailwind classes:** the CSS is precompiled inline, so any *new* class added to
  `template.html` needs the stylesheet regenerated before it will render.

## Local preview

```
node build.js                     # fetches the live sheet, writes dist/
YC_LOCAL_CSV=sample.csv node build.js   # test against a local CSV, no network
```
