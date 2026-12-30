// 배차 창 지도 (12-24 사용자 "여기 밑에 지도를 표시"): 네이버 지도(Dynamic Map)에 상차·경유·하차 점과 길을 그림.
// 지도를 못 불러와도(키 미등록·사용 신청 전·인터넷 문제) 지도 칸만 숨기고 배차 등록은 그대로
let loading = null;
let failed = false;

const FAIL_TEXT = '지도를 불러오지 못했습니다. 잠시 뒤 다시 열어 보세요. 배차 등록은 그대로 됩니다.';
const SPOT_FAIL = '지도를 불러오지 못했습니다. 잠시 뒤 다시 열어 보세요.';

// 회색 빈 상자로 남지 않게 지도 칸 안에 짧은 안내를 보여 줌 (지도가 그려지면 지워짐)
function note(el, text) {
  if (!el) return;
  let n = el.querySelector(':scope > .dmap-note');
  if (!text) { n?.remove(); return; }
  if (!n) { n = document.createElement('div'); n.className = 'dmap-note'; el.appendChild(n); }
  n.textContent = text;
}

function hideAll() {
  failed = true;
  document.querySelectorAll('[data-map]').forEach(el => { if (!el.hidden) note(el, el.dataset.map === 'spot' ? SPOT_FAIL : FAIL_TEXT); });
}

// 네이버 지도는 인증에 실패하면 이 이름의 함수를 부름 (Client ID 오류, 웹 서비스 URL 미등록, Dynamic Map 사용 신청 전)
window.navermap_authFailure = () => { hideAll(); console.warn('네이버 지도 인증 실패: 콘솔에서 Dynamic Map 사용과 웹 서비스 URL을 확인하세요.'); };

function load(key) {
  if (window.naver?.maps) return Promise.resolve(window.naver.maps);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const cb = '__bpMapReady';
    let over = false; // 10초가 지나면 기다리기를 멈춤
    const timer = setTimeout(() => { over = true; reject(new Error('timeout')); }, 10000);
    // 네이버 스크립트가 window.naver 를 만들기 전에 이 함수를 부르는 때가 있어(12-24 실서버), 준비될 때까지 잠깐 기다림
    const ready = () => {
      if (window.naver?.maps?.Map) { clearTimeout(timer); resolve(window.naver.maps); }
      else if (!over) setTimeout(ready, 50);
    };
    window[cb] = () => setTimeout(ready, 0);
    const s = document.createElement('script');
    s.src = `https://oapi.map.naver.com/openapi/v3/maps.js?ncpKeyId=${encodeURIComponent(key)}&callback=${cb}`;
    s.async = true;
    s.onerror = () => { clearTimeout(timer); reject(new Error('load')); };
    document.head.appendChild(s);
  });
  loading.catch(() => { loading = null; });
  return loading;
}

const COLOR = { o: '#0B2F6B', v: '#6B7280', d: '#C2410C' };
const LABEL = { o: '상', v: '경', d: '하' };

function pin(kind, name, text = LABEL[kind] || '') {
  const wrap = document.createElement('div');
  wrap.className = 'map-pin';
  const dot = document.createElement('b');
  dot.style.background = COLOR[kind] || COLOR.v;
  dot.textContent = text;
  const label = document.createElement('span');
  label.textContent = name || '';
  wrap.append(dot, label);
  return wrap.outerHTML; // 이름은 textContent 로 넣어 HTML 이 섞이지 않음
}

/** el 에 지도를 그림. data = { points: [[위도, 경도, 'o'|'v'|'d', 이름]], path: [[위도, 경도]] }. 그리지 못하면 el 을 숨김 */
export async function drawRouteMap(el, key, data) {
  if (!el) return;
  if (failed || !key || !data?.points?.length) { el.hidden = true; return; }
  el.hidden = false;
  if (!el._map) note(el, '지도를 불러오는 중…');
  let maps;
  try { maps = await load(key); } catch { note(el, FAIL_TEXT); return; }
  if (!el.isConnected) return;
  if (failed) { note(el, FAIL_TEXT); return; }
  const ll = p => new maps.LatLng(p[0], p[1]);
  if (!el._map) {
    el._map = new maps.Map(el, { zoomControl: true, zoomControlOptions: { position: maps.Position.TOP_RIGHT, style: maps.ZoomControlStyle.SMALL }, mapDataControl: false, scaleControl: false, logoControlOptions: { position: maps.Position.BOTTOM_LEFT } });
    el._layers = [];
    // 창이 열리는 중이거나 칸 크기가 바뀌면 다시 맞춤 (크기 0일 때 만들면 그림이 비는 것 막기)
    if (window.ResizeObserver) {
      el._ro = new ResizeObserver(() => { if (el._map && el.offsetWidth && el._bounds) { el._map.refresh?.(); el._map.fitBounds(el._bounds, PAD); } });
      el._ro.observe(el);
    }
  }
  const map = el._map;
  el._layers.forEach(x => x.setMap(null));
  el._layers = [];
  const path = (data.path?.length ? data.path : data.points).map(ll);
  el._layers.push(new maps.Polyline({ map, path, strokeColor: '#0B2F6B', strokeOpacity: 0.8, strokeWeight: 4 }));
  data.points.forEach(p => el._layers.push(new maps.Marker({ map, position: ll(p), title: p[3] || '', icon: { content: pin(p[2], p[3]), anchor: new maps.Point(11, 11) } })));
  const bounds = new maps.LatLngBounds(ll(data.points[0]), ll(data.points[0]));
  [...data.points, ...(data.path || [])].forEach(p => bounds.extend(ll(p)));
  el._bounds = bounds;
  map.refresh?.();
  map.fitBounds(bounds, PAD);
  note(el, '');
  // 그림 조각이 하나도 안 오면 안내 (사용 신청 직후, 인터넷 문제 등)
  clearTimeout(el._check);
  el._check = setTimeout(() => {
    if (el.isConnected && !el.hidden && ![...el.querySelectorAll('img')].some(i => i.complete && i.naturalWidth)) note(el, FAIL_TEXT);
  }, 8000);
}
const PAD = { top: 36, right: 36, bottom: 36, left: 36 };

/** 장소가 바뀌어 지금 지도가 맞지 않을 때 */
export function hideRouteMap(el) {
  if (el) el.hidden = true;
}

/** 출퇴근을 찍은 곳 (12-31 사용자). spot = { lat, lng, accuracy, name }, site = { lat, lng, radius, name } 가까운 근무지. 근무지는 반경, 찍은 곳은 휴대폰 오차를 원으로 그림 */
export async function drawSpotMap(el, key, spot, site) {
  if (failed || !key) { note(el, SPOT_FAIL); return; }
  note(el, '지도를 불러오는 중…');
  let maps;
  try { maps = await load(key); } catch { note(el, SPOT_FAIL); return; }
  if (failed || !el.isConnected) { if (failed) note(el, SPOT_FAIL); return; }
  const at = new maps.LatLng(spot.lat, spot.lng), bounds = new maps.LatLngBounds(at, at);
  const map = new maps.Map(el, { center: at, zoom: 16, scrollWheel: false, zoomControl: true, zoomControlOptions: { position: maps.Position.TOP_RIGHT, style: maps.ZoomControlStyle.SMALL }, mapDataControl: false, logoControlOptions: { position: maps.Position.BOTTOM_LEFT } });
  const put = (p, kind, text, name, z) => new maps.Marker({ map, position: p, title: name, zIndex: z, icon: { content: pin(kind, name, text), anchor: new maps.Point(11, 11) } });
  const ring = (center, radius, color) => {
    if (!radius) return;
    const c = new maps.Circle({ map, center, radius, strokeColor: color, strokeOpacity: 0.7, strokeWeight: 1.5, fillColor: color, fillOpacity: 0.1 }).getBounds();
    bounds.extend(c.getMin()); bounds.extend(c.getMax());
  };
  if (site) {
    const p = new maps.LatLng(site.lat, site.lng);
    bounds.extend(p); ring(p, site.radius, COLOR.o); put(p, 'o', '센', site.name, 1);
  }
  ring(at, spot.accuracy, COLOR.d); put(at, 'd', '', spot.name, 2);
  map.fitBounds(bounds, PAD);
  note(el, '');
}
