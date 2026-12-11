// Resolve a Google Maps share link (maps.app.goo.gl / goo.gl/maps) to coordinates.
// Only Google Maps hosts are followed, so this cannot be used as an open proxy.
const ALLOWED = /^(maps\.app\.goo\.gl|goo\.gl|g\.co|maps\.google\.[a-z.]+|(www\.)?google\.[a-z.]+)$/i;

function coordsFrom(text) {
  if (!text) return null;
  const s = decodeURIComponent(String(text));
  const pats = [
    /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,                      // place pin
    /@(-?\d+\.\d+),(-?\d+\.\d+)/,                           // map centre
    /[?&](?:q|query|ll|destination|center)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/i,
    /\/search\/(-?\d+\.\d+),\+?(-?\d+\.\d+)/,
    /\[null,null,(-?\d+\.\d+),(-?\d+\.\d+)\]/              // embedded in page data
  ];
  for (const p of pats) {
    const m = s.match(p);
    if (m) {
      const lat = +m[1], lon = +m[2];
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon };
    }
  }
  return null;
}

function placeName(url) {
  const m = decodeURIComponent(url).match(/\/maps\/place\/([^/@]+)/);
  return m ? m[1].replace(/\+/g, ' ') : null;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 's-maxage=86400');
  let url;
  try { url = new URL(String(req.query.url || '')); } catch { return res.status(400).json({ error: 'bad url' }); }
  if (url.protocol !== 'https:' || !ALLOWED.test(url.hostname)) return res.status(400).json({ error: 'not a Google Maps link' });

  let current = url.toString();
  try {
    for (let hop = 0; hop < 6; hop++) {
      const c = coordsFrom(current);
      if (c) return res.json({ ...c, name: placeName(current), url: current });
      const r = await fetch(current, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'th,en' } });
      const loc = r.headers.get('location');
      if (r.status >= 300 && r.status < 400 && loc) {
        const next = new URL(loc, current);
        if (!ALLOWED.test(next.hostname)) break;
        current = next.toString();
        continue;
      }
      const body = r.status === 200 ? (await r.text()).slice(0, 400000) : '';
      const c2 = coordsFrom(body);
      if (c2) return res.json({ ...c2, name: placeName(current), url: current });
      break;
    }
  } catch (e) {
    return res.status(502).json({ error: 'fetch failed' });
  }
  return res.status(404).json({ error: 'no coordinates', url: current, name: placeName(current) });
};
