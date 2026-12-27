# Car-scout bot: setup and running guide

## What it does

1. You forward car posts (photos + details) to your Telegram bot. It reacts 👀 and keeps them in the **Inbox** tab.
2. Every day at 8pm Lagos time (or when you send `/digest`), it scores them for average and affluent buyers and sends you the top 5 with **Approve / Skip** buttons.
3. Tap Approve, reply with your selling price (e.g. `21.5m`, or `same`). The bot polishes the photos on Cloudinary, writes the description, adds the car to **Sheet1** and its cost and profit to **Costs**, rebuilds the site, and sends you a WhatsApp caption.
4. Right after listing, the bot sends you a **ready-to-post image**: the polished photo with CARS BY YOUNI, a GREAT VALUE or AFFLUENT PICK badge, the name and the price, with the caption underneath. Long-press to save, then post.
5. At **9pm** every day (or `/roundup`), it sends the day's **"Fresh on the lot" carousel**: a cover slide plus one slide per car listed today (up to 9), with a numbered caption. If nothing was listed, it tells you so.
6. The website keeps a **[Best cars this week](https://autoprimecars.vercel.app/best-cars-this-week)** page: available cars added in the last 7 days (topped up with the newest), grouped by price. It rebuilds every night after the carousel. Share it once a week as your blog list.
7. Set a car's STATUS to `Sold`: **DATE SOLD** fills in by itself. The Sold badge stays for 45 days, then the car moves to **Archive** and its photos are deleted.

Price bands: average = used ₦8m–₦35m, new ₦20m–₦46.99m · affluent = used above ₦35m, new ₦47m and above.

## Tabs in the sheet

| Tab | Who sees it | What's in it |
|---|---|---|
| Sheet1 | **Public** (the website reads it) | Cars, prices, photos, status |
| Accessories | **Public** (the /accessories page reads it) | Items, naira selling prices, status, pictures. Never cost prices |
| Costs | Private | Cost price, selling price, profit in $ and ₦ (filled by the bot) |
| Inbox | Private | Forwarded posts waiting for the daily pick |
| Archive | Private | Cars sold 45+ days ago |

⚠️ Only **Sheet1** and **Accessories** may be published, each on its own. File → Share → **Publish to web** → under Link, choose **Sheet1** (not "Entire document") → make sure "Automatically republish" is on. If the whole document is published, anyone can read Costs and Inbox.

## Setup (once)

### 1. Vercel → autoprimecars → Settings → Environment Variables (Production)

| Name | Value |
|---|---|
| `TELEGRAM_BOT_TOKEN` | from @BotFather ✅ done |
| `VERCEL_DEPLOY_HOOK` | deploy hook URL ✅ done |
| `CRON_SECRET` | the shared secret ✅ done (see "Changing the secret") |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Cloudinary → Settings → API Keys |
| `GEMINI_API_KEY` | your Gemini key (the Wokbook one is fine) |
| `SHEET_SCRIPT_URL` | from step 2 |
| `OWNER_CHAT_ID` | from step 4 |
| `SOURCE_CHAT_IDS` | optional: your car groups/channels, see "Using the bot in Telegram groups" |

### 2. Sheet script

1. Sheet → **Extensions → Apps Script**. Replace `Code.gs` with all of `apps-script.gs`, save.
2. Gear icon (**Project Settings**) → **Script properties** → add:
   - `SECRET` = same value as `CRON_SECRET` in Vercel
   - `CLEANUP_URL` = `https://autoprimecars.vercel.app/api/cleanup`
   - `PHOTOS` = `drive` *(optional: only if you want photos in Google Drive instead of Cloudinary)*
3. Pick `setup` in the function dropdown → **Run** → allow permissions. This adds DATE SOLD and the Inbox, Costs and Archive tabs, plus the nightly clean-up.
4. **Deploy → New deployment → Web app**. Execute as *Me*, access *Anyone*. Copy the URL into Vercel as `SHEET_SCRIPT_URL`.

When you change the script later: **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**. The URL stays the same.

### 3. Put the real rate in Sheet1 C2

Prices in the sheet are in dollars; the site and the bot multiply by this rate. Empty = ₦1,550.

### 4. Connect the bot

1. Vercel → Deployments → **Redeploy** production (new env vars only apply after a redeploy).
2. Open `https://autoprimecars.vercel.app/api/telegram?setup=YOUR_SECRET` in a browser. You should see "Bot connected".
3. Send `/start` to the bot. It replies with your chat ID. Add it as `OWNER_CHAT_ID` in Vercel and redeploy once more. From then on the bot only answers you.

## Using the bot in Telegram groups

The bot can read your car groups and channels directly, so you don't have to forward.

1. Add the bot to the group (or channel) and **make it admin**. Admins receive every message.
2. In the group, send `/groupid`. The bot sends the group's ID to your private chat (it never posts in the group).
3. Vercel → add `SOURCE_CHAT_IDS` = that ID. For several groups, separate with commas: `-1001234,-1005678`.
4. Redeploy, then open the setup link once more (`/api/telegram?setup=YOUR_SECRET`) so Telegram also sends channel posts.

Every photo and text posted there goes to the Inbox, whoever posted it. The daily pick, Approve buttons and messages always come to your private chat, never the group.
Posts from groups that aren't in `SOURCE_CHAT_IDS` are ignored.

## Sheet1 columns the website reads

A ID · B NAME · C PRICE ($) · D CATEGORY (New / Foreign Used / Used) · E POWER (Fuel / Electric / Hybrid) · F STATUS · G IMAGE · H DESCRIPTION · I ENGINE START URL · J DATE IN · K DATE SOLD · **L BODY TYPE** (Sedan / SUV / Pickup / Hatchback / Bus / Coupe)

Keep this order: the site reads columns by position. Add new columns after L.

## Changing the secret

One secret guards three doors: Telegram → bot, Vercel's 8pm job → bot, and bot ↔ sheet. Vercel's cron requires the name `CRON_SECRET`, so that name stays; only the value changes.

Rules: **at least 32 characters, only letters, numbers, `-` and `_`** (Telegram rejects anything else).

Change it in this order (the bot is offline for the few minutes in between):

1. Vercel → Environment Variables → `CRON_SECRET` → Edit → new value (Production and Preview).
2. Apps Script → Project Settings → Script properties → `SECRET` → same new value. (No redeploy of the script needed.)
3. Vercel → **Redeploy** production.
4. Open `https://autoprimecars.vercel.app/api/telegram?setup=NEW_SECRET` so Telegram uses the new value.
5. Send `/start` to the bot to check it answers.

If the bot goes quiet after a change, one of the four places still has the old value.

## Photos: Cloudinary or Drive

Default is **Cloudinary**: links in IMAGE point to Cloudinary, which resizes and compresses for phones. The bot deletes them 45 days after a sale, so it stays on the free plan.

With `PHOTOS = drive`, the sheet copies each polished photo into *Drive → Cars by Youni photos → car name*, IMAGE gets the Drive links, and the Cloudinary copies are deleted. Drive photos load slower and Google can throttle them under heavy traffic.

## Daily use

- Forward posts any time. Forward one car at a time and let its photos finish before the next.
- `/digest` = run the pick now. `/roundup` = send today's carousel now. `/start` = help.
- After Approve, **reply to the bot's question** with the price. A normal message won't be read as a price.
- To sell: set STATUS to `Sold`. Setting it back to `Available` clears DATE SOLD.

## Sales agents (/agent)

People apply at `autoprimecars.vercel.app/agent` (there's also a link in the site footer). You get a Telegram message with **Approve / Reject**.
Approving creates their agent code (e.g. `TUNDE34`) and a 6-digit PIN, and gives you a WhatsApp link to send them their login.
Only a hash of the PIN is stored; you see the PIN once.

What agents can do after signing in:
- **Cars:** every car for sale (selling price only, never cost) with Share, Copy link and the branded post. Their links carry `?ref=CODE`;
  a buyer who arrives that way has `(Ref: CODE)` added to their WhatsApp enquiry for 30 days (the first agent's code is kept).
- **Buyers:** add a buyer (only with the buyer's consent), and move them New → Contacted → Inspection booked, or Lost. Only you mark Sold.
- **Add car:** photos (shrunk on the phone, uploaded to their own Cloudinary folder) and details. It lands in your Telegram with an Approve button.
- **Earnings:** commissions owed and paid.
Limits: 30 buyers and 20 cars per agent per day. 5 wrong PINs lock the account for an hour.

Your commands in the bot:
- `/agents` lists agents, status and what you owe them. `/pause CODE` signs one out at once, `/resume CODE` lets them back, `/resetpin CODE` issues a new PIN.
- `/sold 15 TUNDE34 250k` marks car #15 Sold, and records commission: 15% of net margin to the buyer agent (the code you give),
  10% to the agent who sent the car in (found automatically), 25% if one agent did both, at least ₦100k each on deals netting ₦1m+.
  Net margin = PROFIT (NAIRA) in Costs minus the extra costs you type (250k here).
- `/paid TUNDE34` marks everything owed to that agent as paid (or `/paid 3` for one commission).

New private tabs, created by the script on first use: **Agents, Leads, Commissions, Activity**. Don't publish them.
