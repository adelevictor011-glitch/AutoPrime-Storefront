# Sheet script setup (about 10 minutes, once)

1. Open the YOUNI_CARS_DMS sheet → **Extensions → Apps Script**.
2. Delete what's in `Code.gs`, paste all of `apps-script.gs`, save.
3. **Project Settings (gear) → Script properties → Add**:
   - `SECRET` = the same value as `CRON_SECRET` in Vercel
   - `CLEANUP_URL` = `https://autoprimecars.vercel.app/api/cleanup`
4. Back in the editor, pick `setup` in the function dropdown → **Run** → allow the permissions.
   This adds the `DATE SOLD` column, the `Inbox` and `Archive` tabs, the sold-date stamp and the 3am daily clean-up.
5. **Deploy → New deployment → Web app**. Execute as: *Me*. Who has access: *Anyone*. Deploy, copy the URL.
6. In Vercel (autoprimecars → Environment Variables) add `SHEET_SCRIPT_URL` = that URL.

If you edit the script later, use **Deploy → Manage deployments → Edit → New version** so the URL stays the same.

The web app is open to anyone with the URL but refuses every request without the secret.
