// 파레트 업체 파일의 상차지·하차지 ↔ 등록 센터 (12-31 사용자). 화면 없이 계산만, tests/fixed-places.test.mjs 로 시험
const flat = s => String(s ?? '').replace(/\s+/g, '');
const bare = s => flat(s).toLowerCase().replace(/\(주\)|㈜|주식회사/g, '').replace(/[^0-9a-z가-힣]/g, '');
export const placeKey = (code, name) => code ? `c:${code}` : `n:${flat(name)}`;

/**
 * 이어 둔 것 찾기. 코드가 먼저이고, 코드가 없는 줄(전에 저장한 것)은 이름으로. 한 이름이 여러 센터로 이어져 있으면 짐작하지 않음
 * @param places [{code, name, center_id, center}]
 * @returns {(code, name) => {id, name}|null}
 */
export function placeBook(places) {
  const code = new Map(), name = new Map();
  for (const p of places) { if (p.code) code.set(p.code, p); const k = flat(p.name); name.set(k, [...(name.get(k) || []), p]); }
  return (c, n) => {
    const list = (name.get(flat(n)) || []).filter(p => !c || !p.code), hit = (c && code.get(c)) || (list.length && list.every(p => p.center_id === list[0].center_id) ? list[0] : null);
    return hit ? { id: hit.center_id, name: hit.center } : null;
  };
}
const SIDO = { 서울특별시: '서울', 부산광역시: '부산', 대구광역시: '대구', 인천광역시: '인천', 광주광역시: '광주', 대전광역시: '대전', 울산광역시: '울산', 세종특별자치시: '세종', 경기도: '경기', 강원도: '강원', 강원특별자치도: '강원', 충청북도: '충북', 충청남도: '충남', 전라북도: '전북', 전북특별자치도: '전북', 전라남도: '전남', 경상북도: '경북', 경상남도: '경남', 제주특별자치도: '제주', 제주도: '제주' };
const START = new RegExp(`(?:${[...Object.keys(SIDO), ...new Set(Object.values(SIDO))].join('|')})\\s+\\S+(?:시|군|구|읍|면|동)(?:\\s|$)`);
/** "코드:이름-담당자(전화)주소" 에서 주소만. 담당자와 전화번호는 버림 */
export function addressOf(cell) {
  const t = String(cell ?? '').replace(/^.*\([\d\s-]*\)/, ''), at = t.search(START);
  return at < 0 ? '' : t.slice(at).replace(/\d{2,4}-\d{3,4}-\d{4}|01\d{8,9}/g, '').replace(/\s+/g, ' ').trim().slice(0, 150);
}
const parts = a => String(a || '').replace(/\([^)]*\)/g, ' ').replace(/,/g, ' ').trim().split(/\s+/).map(t => SIDO[t] || t).filter(Boolean);
/** 주소가 얼마나 같은지: 2 = 동·리(도로)와 번지까지, 1 = 같은 동·리(도로) */
export function sameAddress(a, b) {
  const x = parts(a), y = parts(b), town = p => p.filter(t => /[가-힣\d](?:동|리|가|로|길)$/.test(t)).at(-1), lot = p => p.find(t => /^\d+(?:-\d+)?$/.test(t)), city = p => p.find((t, i) => i && /[시군구]$/.test(t));
  if (!x.length || !y.length || x[0] !== y[0] || !town(x) || town(x) !== town(y) || (city(x) && city(y) && city(x) !== city(y))) return 0;
  return lot(x) && lot(x) === lot(y) ? 2 : 1;
}
/** 비슷한 센터 추천 (고르는 것은 사람). 주소와 이름, XHB2 같은 센터 코드를 봄 */
export function suggest(item, centers, max = 3) {
  const n = bare(item.name), codes = String(item.name).toUpperCase().match(/[A-Z]{2,}\d+/g) || [], head = bare(String(item.name).replace(/\(.*$/, ''));
  return centers.filter(c => c.active !== 0).map(c => {
    const m = bare(c.name), addr = Math.max(sameAddress(item.addr, c.address), sameAddress(item.addr, c.alt)), text = `${c.name} ${c.memo || ''}`.toUpperCase();
    const code = codes.some(k => new RegExp(`(^|[^A-Z0-9])${k}([^A-Z0-9]|$)`).test(text)), name = m.length > 1 && (m === n || (n.length > 2 && m.includes(n)) || (m.length > 2 && n.includes(m)) || (head.length > 2 && m.includes(head)));
    return { id: c.id, name: c.name, score: addr * 2 + (code ? 3 : 0) + (m === n ? 4 : name ? 2 : 0), why: [addr === 2 ? '주소 같음' : addr ? '같은 동네' : '', code ? '센터 코드 같음' : '', m === n ? '이름 같음' : name ? '이름 비슷' : ''].filter(Boolean).join(', ') };
  }).filter(x => x.score >= 2).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'ko')).slice(0, max);
}
/** 파일에 나온 곳마다 한 줄: {code, name, addr, side: ['상차지'|'하차지'], rows, qty}. moves = parseMoves 의 rows 또는 저장된 줄(qty 가 {유형: 수량}) */
export function placeList(moves) {
  const by = new Map();
  for (const r of moves) for (const [side, code, name, addr] of [['상차지', r.fromCode, r.from, r.fromAddr], ['하차지', r.toCode, r.to, r.toAddr]]) {
    if (!name || name === 'KPP') continue;
    const k = placeKey(code, name), x = by.get(k) || by.set(k, { key: k, code: code || '', name, addr: '', side: [], rows: 0, qty: 0 }).get(k), n = r.qty && typeof r.qty === 'object' ? Object.values(r.qty).reduce((a, v) => a + (v || 0), 0) : r.qty || 0;
    x.addr ||= addr || addressOf(name); // 입고 파일은 이름 대신 주소가 적혀 있음
    x.rows++; x.qty += n;
    if (!x.side.includes(side)) x.side.push(side);
  }
  const all = [...by.values()], named = new Set(all.filter(x => x.code).map(x => flat(x.name)));
  return all.filter(x => x.code || !named.has(flat(x.name))).sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'ko'));
}
