// Called by the sheet's nightly job when sold cars pass 45 days: delete their Cloudinary photos, rebuild the site.
const { publicIdFromUrl, cloudDelete, rebuild, say, esc, okSecret } = require('./_lib');

module.exports = async (req, res) => {
  const b = req.body || {};
  if (req.method !== 'POST' || !okSecret(b.secret)) return res.status(401).end();
  try {
    const ids = (b.images || []).map(publicIdFromUrl).filter(Boolean); // only our own Cloudinary photos
    let deleted = 0;
    for (let i = 0; i < ids.length; i += 100) deleted += await cloudDelete(ids.slice(i, i + 100)); // API limit: 100 per call
    await rebuild();
    await say(`🧹 Archived ${(b.names || []).length} sold car(s) after 45 days: ${esc((b.names || []).join(', '))}. Removed ${deleted + (Number(b.driveFiles) || 0)} photos.`).catch(() => {});
    res.json({ deleted });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
};
