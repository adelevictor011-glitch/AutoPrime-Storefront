// The showroom's stock list. Vercel's CDN keeps one copy for a minute, so visitors never hit the Google Sheet themselves.
const { getCsv } = require('../build');

module.exports = async (req, res) => {
  try {
    const csv = await getCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
    res.status(200).send(csv);
  } catch (e) {
    console.error('cars', e.message);
    res.setHeader('Cache-Control', 'no-store'); // never cache a failure; the page keeps the cars it already has
    res.status(502).send('Stock list unavailable');
  }
};
