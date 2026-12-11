/* รัศมีส่งฟรี เค.ซี.โฮมมาร์ท — static app (Leaflet + OSRM + Nominatim) */
(() => {
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = n => Math.round(n).toLocaleString('th-TH');
const km1 = n => (Math.round(n * 10) / 10).toLocaleString('th-TH', {minimumFractionDigits: 1, maximumFractionDigits: 1});

const INPUT_KEYS = ['dieselPrice','kmPerLitre','capacityTon','truckPrice','salvage','deprYears','truckAge','tripFee',
  'maintenancePerMonth','salary1','salary2','tripsPerMonth','profitPerTrip','daysPerMonth','hoursPerDay','loadHours',
  'speedKmh','wearPerKm','roadFactor','avgBill','gp','freeKm'];

let CFG, I, D, map, villages = [], tambons = [], dots = [], freeCircle, ringLayer, customer = null, routeLine = null, custMarker = null;
let xx = 30;

/* ---------- cost model: same formulas as the สมมติฐาน tab ---------- */
function derive(i) {
  const depr = (i.truckPrice - i.salvage) / i.deprYears / 12;
  const fixed = i.maintenancePerMonth + i.salary1 + i.salary2 + depr;
  const perHour = fixed / (i.daysPerMonth * i.hoursPerDay);
  const fuelPerKm = i.dieselPrice / i.kmPerLitre;
  return {
    depr, fixed, perHour, fuelPerKm,
    base: perHour * i.loadHours + i.tripFee,               // สมมติฐาน!B33
    fullPerKm: 2 * (perHour / i.speedKmh + fuelPerKm),     // B34 (one-way km)
    incPerKm: 2 * (fuelPerKm + i.wearPerKm),               // B35
    gpBill: i.avgBill * i.gp,                              // B36
    extraPerKm: Math.ceil(2 * (perHour / i.speedKmh + fuelPerKm)) // B43
  };
}
const fullCost = d => D.base + D.fullPerKm * d;
const incCost = d => D.incPerKm * d + I.tripFee;
const extraCharge = d => d <= xx ? 0 : Math.ceil((d - xx) * D.extraPerKm / 10) * 10;

/* ---------- config + optional live sync from Google Sheet ---------- */
function parseNum(s) {
  if (s == null) return NaN;
  s = String(s).trim().replace(/"/g, '').replace(/,/g, '');
  if (s.endsWith('%')) return parseFloat(s) / 100;
  return parseFloat(s);
}
async function loadConfig() {
  CFG = await (await fetch('config.json', {cache: 'no-store'})).json();
  I = {...CFG.inputs};
  const s = CFG.sheetSync;
  let msg = 'ใช้ค่าจาก config.json';
  if (s && s.enabled) {
    try {
      const url = `https://docs.google.com/spreadsheets/d/${s.spreadsheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(s.sheet)}&range=${s.range}`;
      const r = await fetch(url);
      if (!r.ok) throw new Error(r.status);
      const txt = await r.text();
      const vals = txt.trim().split(/\r?\n/).map(l => parseNum(l));
      const sane = vals.length >= INPUT_KEYS.length && vals.every(v => Number.isFinite(v)) && vals[3] > 10000 && vals[19] > 100 && vals[20] > 0 && vals[20] < 1;
      if (sane) {
        INPUT_KEYS.forEach((k, n) => { I[k] = vals[n]; });
        msg = 'ค่าตั้งต้นดึงจาก Google Sheet ล่าสุด';
      } else msg = 'อ่านชีตไม่ครบ ใช้ค่าจาก config.json';
    } catch (e) { msg = 'เข้าถึงชีตไม่ได้ ใช้ค่าจาก config.json'; }
  }
  $('#sync').textContent = msg;
  D = derive(I);
  xx = Math.round(I.freeKm);
  $('#xx').value = xx;
}

/* ---------- map ---------- */
function initMap() {
  const st = CFG.store;
  map = L.map('map', {preferCanvas: true, zoomControl: true}).setView([st.lat, st.lon], 10);
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'});
  const esriStreet = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, attribution: 'Tiles &copy; Esri'});
  const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, attribution: 'Imagery &copy; Esri'});
  const satLabels = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {maxZoom: 19});
  osm.addTo(map);
  L.control.layers({'แผนที่ถนน (OSM)': osm, 'แผนที่ถนน (Esri)': esriStreet, 'ภาพดาวเทียม': L.layerGroup([sat, satLabels])}, null, {position: 'topright'}).addTo(map);
  L.control.scale({imperial: false}).addTo(map);

  ringLayer = L.layerGroup().addTo(map);
  freeCircle = L.circle([st.lat, st.lon], {radius: 1, color: '#161616', weight: 2.5, fillColor: '#ffd400', fillOpacity: .16, interactive: false}).addTo(map);
  L.marker([st.lat, st.lon], {icon: L.divIcon({className: '', html: '<div class="store-pin"></div>', iconSize: [18, 18], iconAnchor: [9, 9]}), zIndexOffset: 1000})
    .addTo(map).bindTooltip(`ร้าน ${esc(st.name)}`, {permanent: true, direction: 'right', offset: [10, 0]});

  map.on('click', e => setCustomer(e.latlng.lat, e.latlng.lng, 'ตำแหน่งที่คลิกบนแผนที่'));
}

function drawRings() {
  ringLayer.clearLayers();
  const st = CFG.store;
  for (let k = 10; k <= 60; k += 10) {
    const r = k / I.roadFactor * 1000;
    L.circle([st.lat, st.lon], {radius: r, color: '#555', weight: 1, dashArray: '4 6', fill: false, interactive: false}).addTo(ringLayer);
    const p = L.latLng(st.lat + (r / 1000) / 110.57 * 0.707, st.lon + (r / 1000) / (111.32 * Math.cos(st.lat * Math.PI / 180)) * 0.707);
    L.marker(p, {icon: L.divIcon({className: '', html: `<span style="font-size:11px;color:#444;background:rgba(255,255,255,.8);padding:0 3px;border-radius:3px;white-space:nowrap">${k} กม.</span>`, iconSize: null}), interactive: false}).addTo(ringLayer);
  }
}

function drawVillages() {
  dots = villages.map(v => {
    const m = L.circleMarker([v.lat, v.lon], {radius: 4, weight: 1, color: '#161616', fillColor: '#ffd400', fillOpacity: .95});
    m.bindPopup(() => `<b>${v.moo ? 'ม.' + esc(v.moo) + ' ' : ''}บ้าน${esc(v.name)}</b><br>ต.${esc(v.tam)} อ.${esc(v.amp)} จ.${esc(v.prov)}<br>ระยะถนนประมาณ ${km1(v.d * I.roadFactor)} กม.${v.approx ? '<br><small>ไม่มีพิกัดหมู่บ้าน ใช้จุดกลางตำบลแทน</small>' : ''}<br><a href="#" data-lat="${v.lat}" data-lon="${v.lon}" data-name="บ้าน${esc(v.name)} ต.${esc(v.tam)}" class="pick">เช็กส่งฟรีจุดนี้</a>`);
    m.addTo(map);
    return m;
  });
  map.on('popupopen', e => {
    const a = e.popup.getElement().querySelector('.pick');
    if (a) a.addEventListener('click', ev => { ev.preventDefault(); map.closePopup(); setCustomer(+a.dataset.lat, +a.dataset.lon, a.dataset.name); });
  });
}

function refresh() {
  $('#xxv').textContent = xx;
  freeCircle.setRadius(xx / I.roadFactor * 1000);
  const lim = xx / I.roadFactor;
  let nv = 0; const amps = new Set();
  villages.forEach((v, n) => {
    const inside = v.d <= lim;
    if (inside) { nv++; amps.add(v.amp); }
    dots[n].setStyle(inside ? {fillColor: '#ffd400', color: '#161616', radius: 4} : {fillColor: '#9a9a94', color: '#6d6d68', radius: 3});
  });
  const nt = tambons.filter(t => t.d <= lim).length;
  const f = fullCost(xx), inc = incCost(xx);
  $('#kv').innerHTML = `
    <dt>ต้นทุนเต็มต่อเที่ยว ที่ขอบรัศมี</dt><dd>${fmt(f)} บาท</dd>
    <dt>ต้นทุนส่วนเพิ่ม (น้ำมัน+สึกหรอ)</dt><dd>${fmt(inc)} บาท</dd>
    <dt>บิลขั้นต่ำที่ไม่ขาดทุน (ต้นทุนเต็ม)</dt><dd>${fmt(f / I.gp)} บาท</dd>
    <dt>ค่าส่งกิน GP บิลเฉลี่ย ${fmt(I.avgBill)}</dt><dd>${(f / D.gpBill * 100).toFixed(0)}%</dd>
    <dt>หมู่บ้าน / ตำบลในระยะ</dt><dd>${fmt(nv)} / ${fmt(nt)}</dd>
    <dt class="full">อำเภอที่ครอบคลุม</dt><dd class="full">${[...amps].map(esc).join(', ') || '-'}</dd>
    <dt>เกินระยะ เก็บเพิ่ม</dt><dd>${D.extraPerKm} บาท/กม.</dd>`;
  if (customer) showResult();
}

/* ---------- customer location ---------- */
function hav(a, b, c, d) {
  const R = 6371, p = Math.PI / 180;
  const x = Math.sin((c - a) * p / 2) ** 2 + Math.cos(a * p) * Math.cos(c * p) * Math.sin((d - b) * p / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
async function setCustomer(lat, lon, label) {
  const st = CFG.store;
  const straight = hav(st.lat, st.lon, lat, lon);
  customer = {lat, lon, label, straight, road: straight * I.roadFactor, src: 'est'};
  if (custMarker) custMarker.remove();
  if (routeLine) { routeLine.remove(); routeLine = null; }
  custMarker = L.marker([lat, lon], {icon: L.divIcon({className: '', html: '<div class="cust-pin"></div>', iconSize: [22, 22], iconAnchor: [11, 22]}), zIndexOffset: 2000}).addTo(map);
  showResult(true);
  map.fitBounds(L.latLngBounds([[st.lat, st.lon], [lat, lon]]).pad(0.25), {maxZoom: 14});
  try {
    const url = `${CFG.routing.osrm}${st.lon},${st.lat};${lon},${lat}?overview=full&geometries=geojson`;
    const r = await fetch(url);
    const j = await r.json();
    if (j.code !== 'Ok' || !j.routes || !j.routes[0]) throw new Error('no route');
    if (customer.lat !== lat || customer.lon !== lon) return; // a newer search replaced this one
    customer.road = j.routes[0].distance / 1000;
    customer.src = 'osrm';
    routeLine = L.geoJSON(j.routes[0].geometry, {style: {color: '#d12f2f', weight: 4, opacity: .8}}).addTo(map);
    showResult();
  } catch (e) {
    if (customer && customer.lat === lat) { customer.src = 'est-fail'; showResult(); }
  }
}

function showResult(loading) {
  const c = customer, box = $('#result');
  box.hidden = false;
  const d = c.road, inside = d <= xx, extra = extraCharge(d), f = fullCost(d);
  const v = $('#verdict');
  v.className = 'verdict ' + (inside ? 'ok' : 'bad');
  v.innerHTML = inside
    ? `ส่งฟรี อยู่ในรัศมี ${xx} กม.<small>${esc(c.label)}</small>`
    : `เกินรัศมี ${km1(d - xx)} กม. เก็บเพิ่ม ${fmt(extra)} บาท<small>${esc(c.label)}</small>`;
  const srcTxt = loading ? 'กำลังคำนวณเส้นทาง…' : c.src === 'osrm' ? 'ระยะถนนจริง (OSRM)' : 'ประมาณจากเส้นตรง × ' + I.roadFactor;
  $('#rkv').innerHTML = `
    <dt>ระยะทางถนน ขาเดียว</dt><dd>${km1(d)} กม.</dd>
    <dt>ที่มาของระยะ</dt><dd class="src">${srcTxt}</dd>
    <dt>ระยะเส้นตรง</dt><dd>${km1(c.straight)} กม.</dd>
    <dt>ต้นทุนเต็มเที่ยวนี้</dt><dd>${fmt(f)} บาท</dd>
    <dt>ร้านรับภาระ (หลังเก็บส่วนเกิน)</dt><dd>${fmt(f - extra)} บาท</dd>
    <dt>บิลขั้นต่ำที่ไม่ขาดทุน</dt><dd>${fmt((f - extra) / I.gp)} บาท</dd>
    <dt>พิกัด</dt><dd><a href="https://www.google.com/maps/dir/${CFG.store.lat},${CFG.store.lon}/${c.lat},${c.lon}" target="_blank" rel="noopener">${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}</a></dd>`;
  billVerdict();
}
function billVerdict() {
  const el = $('#billv'), b = parseFloat($('#bill').value);
  if (!customer || !Number.isFinite(b) || b <= 0) { el.textContent = ''; return; }
  const d = customer.road, burden = fullCost(d) - extraCharge(d), gp = b * I.gp, m = gp - burden;
  const inc = Math.max(0, incCost(d) - extraCharge(d));
  el.style.color = m >= 0 ? 'var(--okink)' : 'var(--badink)';
  el.textContent = m >= 0
    ? `ไม่ขาดทุน: GP ${fmt(gp)} − ค่าส่งที่ร้านรับ ${fmt(burden)} = เหลือ ${fmt(m)} บาท`
    : gp >= inc ? `ขาดทุนตามต้นทุนเต็ม ${fmt(-m)} บาท แต่ยังคุ้มค่าน้ำมัน (${fmt(inc)} บาท)`
                : `ขาดทุน: GP ${fmt(gp)} บาท ไม่พอแม้ค่าน้ำมัน ${fmt(inc)} บาท`;
}

/* ---------- search ---------- */
function parseCoords(s) {
  const pats = [/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/, /@(-?\d+\.\d+),\s*(-?\d+\.\d+)/, /[?&](?:q|query|ll|destination)=(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)/i, /(-?\d{1,2}\.\d+)\s*[, ]\s*(-?\d{2,3}\.\d+)/];
  for (const p of pats) { const m = s.match(p); if (m) { const a = +m[1], b = +m[2]; if (Math.abs(a) <= 90 && Math.abs(b) <= 180) return [a, b]; } }
  return null;
}
let suggItems = [], suggSel = -1;
function renderSugg() {
  const ul = $('#sugg');
  if (!suggItems.length) { ul.hidden = true; ul.innerHTML = ''; return; }
  ul.hidden = false;
  ul.innerHTML = suggItems.map((s, n) => `<li role="option" data-n="${n}" aria-selected="${n === suggSel}">${esc(s.title)}<small>${esc(s.sub)}</small></li>`).join('');
}
function localMatches(q) {
  const out = [];
  for (const t of tambons) if (t.tam.includes(q) || t.amp.includes(q)) out.push({title: `ต.${t.tam} อ.${t.amp}`, sub: `จุดกลางตำบล · จ.${t.prov} · ~${km1(t.d * I.roadFactor)} กม.`, lat: t.lat, lon: t.lon, d: t.d});
  for (const v of villages) if (v.name.includes(q)) out.push({title: `${v.moo ? 'ม.' + v.moo + ' ' : ''}บ้าน${v.name}`, sub: `ต.${v.tam} อ.${v.amp} จ.${v.prov} · ~${km1(v.d * I.roadFactor)} กม.${v.approx ? ' (พิกัดตำบล)' : ''}`, lat: v.lat, lon: v.lon, d: v.d});
  return out.sort((a, b) => a.d - b.d).slice(0, 10);
}
function onType() {
  const q = $('#q').value.trim();
  suggSel = -1;
  if (q.length < 2 || parseCoords(q) || /https?:\/\//.test(q)) { suggItems = []; renderSugg(); return; }
  suggItems = localMatches(q);
  suggItems.push({title: `ค้นหา "${q}" จากแผนที่ออนไลน์`, sub: 'ที่อยู่ วัด โรงเรียน ถนน (ชื่อร้าน/บริษัทอาจไม่มี ใช้ลิงก์ Google Maps แม่นกว่า)', osm: q});
  renderSugg();
}
const cleanQ = q => q.replace(/ห้างหุ้นส่วนจำกัด|หจก\.?|บริษัท|บจก\.?|จำกัด|\(มหาชน\)|มหาชน|ร้าน/g, ' ').replace(/\s+/g, ' ').trim();
async function nominatim(q) {
  const st = CFG.store, d = 0.6;
  const url = `${CFG.routing.nominatim}?format=jsonv2&limit=6&countrycodes=th&accept-language=th&viewbox=${st.lon - d},${st.lat + d},${st.lon + d},${st.lat - d}&q=${encodeURIComponent(q)}`;
  const j = await (await fetch(url, {headers: {'Accept': 'application/json'}})).json();
  return j.map(x => ({title: x.name || x.display_name.split(',')[0], sub: x.display_name, lat: +x.lat, lon: +x.lon}));
}
async function photon(q) {
  const st = CFG.store;
  const url = `${CFG.routing.photon || 'https://photon.komoot.io/api/'}?limit=6&lat=${st.lat}&lon=${st.lon}&q=${encodeURIComponent(q)}`;
  const j = await (await fetch(url)).json();
  return (j.features || []).filter(f => (f.properties.countrycode || 'TH').toUpperCase() === 'TH').map(f => {
    const p = f.properties, c = f.geometry.coordinates;
    return {title: p.name || p.street || q, sub: [p.street, p.district, p.city, p.county, p.state].filter(Boolean).join(', '), lat: c[1], lon: c[0]};
  });
}
async function osmSearch(q) {
  suggItems = [{title: 'กำลังค้นหา…', sub: '', noop: true}]; renderSugg();
  const tries = [q]; const c = cleanQ(q); if (c && c !== q) tries.push(c);
  let found = [];
  for (const t of tries) {
    for (const fn of [nominatim, photon]) {
      try { found = found.concat(await fn(t)); } catch (e) { /* try next source */ }
    }
    if (found.length) break;
  }
  const seen = new Set();
  suggItems = found.filter(x => { const k = x.lat.toFixed(4) + ',' + x.lon.toFixed(4); if (seen.has(k)) return false; seen.add(k); return true; })
    .map(x => ({...x, sub: `${x.sub ? x.sub + ' · ' : ''}~${km1(hav(CFG.store.lat, CFG.store.lon, x.lat, x.lon) * I.roadFactor)} กม.`}))
    .sort((a, b) => hav(CFG.store.lat, CFG.store.lon, a.lat, a.lon) - hav(CFG.store.lat, CFG.store.lon, b.lat, b.lon)).slice(0, 8);
  if (!suggItems.length) suggItems = [{title: 'ไม่พบตำแหน่งนี้ในข้อมูลแผนที่เปิด', sub: 'วิธีที่แม่นที่สุด: ขอลิงก์ Google Maps จากลูกค้า (แชร์ตำแหน่งทาง LINE) แล้ววางในช่องนี้', noop: true}];
  renderSugg();
}
async function resolveLink(link) {
  suggItems = [{title: 'กำลังอ่านลิงก์ Google Maps…', sub: '', noop: true}]; renderSugg();
  try {
    const r = await fetch('/api/resolve?url=' + encodeURIComponent(link));
    const j = await r.json();
    if (r.ok && Number.isFinite(j.lat)) { suggItems = []; renderSugg(); setCustomer(j.lat, j.lon, j.name ? j.name + ' (จากลิงก์ Google Maps)' : 'ตำแหน่งจากลิงก์ Google Maps'); return; }
    suggItems = [{title: 'ลิงก์นี้ไม่มีพิกัด', sub: j.name ? `เป็นลิงก์ชื่อสถานที่ "${j.name}" ลองให้ลูกค้าแชร์ตำแหน่งแบบหมุด หรือกดค้างที่หมุดเพื่อคัดลอกพิกัด` : 'เปิดลิงก์ กดค้างที่หมุดเพื่อคัดลอกพิกัด แล้ววางที่นี่', noop: true}];
  } catch (e) {
    suggItems = [{title: 'อ่านลิงก์ไม่สำเร็จ', sub: 'เปิดลิงก์ กดค้างที่หมุดเพื่อคัดลอกพิกัด แล้ววางที่นี่', noop: true}];
  }
  renderSugg();
}
function choose(s) {
  if (!s || s.noop) return;
  if (s.osm) { osmSearch(s.osm); return; }
  suggItems = []; renderSugg();
  setCustomer(s.lat, s.lon, s.title + (s.sub ? ' · ' + s.sub.split(' · ')[0] : ''));
}
function submit() {
  clearTimeout(tq);
  const q = $('#q').value.trim();
  if (!q) return;
  const c = parseCoords(q);
  if (c) { suggItems = []; renderSugg(); setCustomer(c[0], c[1], 'พิกัดที่ป้อน'); return; }
  const link = (q.match(/https?:\/\/[^\s]+/) || [])[0];
  if (link && /goo\.gl|g\.co\/|google\.[a-z.]+\/maps|maps\.google/i.test(link)) { resolveLink(link); return; }
  if (suggSel >= 0) { choose(suggItems[suggSel]); return; }
  const loc = localMatches(q);
  if (loc.length === 1) { choose(loc[0]); return; }
  osmSearch(q);
}

/* ---------- wire up ---------- */
let tq;
$('#q').addEventListener('input', () => { clearTimeout(tq); tq = setTimeout(onType, 120); });
$('#q').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); submit(); }
  else if (e.key === 'ArrowDown' && suggItems.length) { e.preventDefault(); suggSel = (suggSel + 1) % suggItems.length; renderSugg(); }
  else if (e.key === 'ArrowUp' && suggItems.length) { e.preventDefault(); suggSel = (suggSel - 1 + suggItems.length) % suggItems.length; renderSugg(); }
  else if (e.key === 'Escape') { suggItems = []; renderSugg(); }
});
$('#go').addEventListener('click', submit);
$('#sugg').addEventListener('click', e => { const li = e.target.closest('li'); if (li) choose(suggItems[+li.dataset.n]); });
$('#xx').addEventListener('input', e => { xx = +e.target.value; refresh(); });
$('#bill').addEventListener('input', billVerdict);
$('#clear').addEventListener('click', () => {
  customer = null; $('#result').hidden = true;
  if (custMarker) custMarker.remove(); if (routeLine) routeLine.remove(); custMarker = routeLine = null;
  map.setView([CFG.store.lat, CFG.store.lon], 10);
});

(async () => {
  try {
    await loadConfig();
    initMap();
    drawRings();
    const data = await (await fetch('data.json')).json();
    villages = data.v.map(r => ({prov: r[0], amp: r[1], tam: r[2], moo: r[3], name: r[4], lat: r[5], lon: r[6], d: r[7], approx: !!r[8]}));
    tambons = data.t.map(r => ({prov: r[0], amp: r[1], tam: r[2], lat: r[3], lon: r[4], d: r[5]}));
    drawVillages();
    refresh();
  } catch (e) {
    console.error(e);
    $('#sync').textContent = 'โหลดข้อมูลไม่สำเร็จ ลองรีเฟรชหน้า';
  }
})();
})();
