// 수송 단가: 규칙 계산과 목록 순서 (12-31 사용자). 화면 없이 시험할 수 있게 따로 둠
export const DEFAULTS = { target_add: 20000, sale: 'target', sale_add: 20000, first_pct: 98.5, first_unit: 500, first_round: 'up' };

/** 1차 협력사 단가 = 계약단가(비었으면 목표단가) × 비율. 소수 오차가 없게 비율은 100배 정수로 */
export function firstOf(base, r = DEFAULTS) {
  if (!base) return 0;
  const n = base * Math.round(r.first_pct * 100), d = 10000 * r.first_unit;
  return (r.first_round === 'down' ? Math.floor(n / d) : r.first_round === 'near' ? Math.floor((n * 2 + d) / (d * 2)) : Math.ceil(n / d)) * r.first_unit;
}
/** top = 그 톤수의 수송협력사 단가 가운데 가장 큰 금액. 0 = 채울 값 없음 */
export const targetOf = (top, r = DEFAULTS) => top ? top + r.target_add : 0;
export const saleOf = (top, r = DEFAULTS) => !top || r.sale === 'none' ? 0 : r.sale === 'add' ? top + r.sale_add : targetOf(top, r);

/** 사용자가 정한 순서: 서울 경기 강원 충북 충남 경북 경남 전북 전남. 말씀에 없던 광역시·세종·제주는 가까운 도 바로 뒤 */
export const SIDO_ORDER = ['서울', '경기', '인천', '강원', '충북', '충남', '대전', '세종', '경북', '대구', '경남', '부산', '울산', '전북', '전남', '광주', '제주'];
const MAIN_ORIGIN = '원삼'; // 상차지는 원삼센터가 맨 먼저
const ko = (a, b) => String(a || '').localeCompare(String(b || ''), 'ko', { numeric: true });
const sidoNo = s => { const i = SIDO_ORDER.indexOf(s); return i < 0 ? 99 : i; };
/** "용인시 처인구" → "용인시" */
export const cityOf = r => String(r.dest_sigungu || '').split(' ')[0];
const isCity = r => !r.dest_center_id && !r.dest_dong && String(r.dest_sigungu || '') === cityOf(r);

/**
 * 목록 줄: 상차지 → 시도(head) → 시·군(city) → 그 아래 구·읍면동·센터(child).
 * 시·군 전체 단가가 있으면 그 줄이 제목 노릇을 하고, 없으면 이름만 있는 제목 줄(head2)을 넣음
 */
export function arrange(rows) {
  const originKey = r => r.origin || '';
  const sorted = [...rows].sort((a, b) =>
    (originKey(b).includes(MAIN_ORIGIN) - originKey(a).includes(MAIN_ORIGIN)) || ko(originKey(a), originKey(b))
    || sidoNo(a.dest_sido) - sidoNo(b.dest_sido) || ko(a.dest_sido, b.dest_sido) || ko(cityOf(a), cityOf(b))
    || isCity(b) - isCity(a) || ko(a.dest_sigungu, b.dest_sigungu) || (!b.dest_dong) - (!a.dest_dong) || ko(a.dest_dong, b.dest_dong)
    || ko(a.destination, b.destination) || (a.waypoints || []).length - (b.waypoints || []).length || ko((a.waypoints || []).join('|'), (b.waypoints || []).join('|'))
    || !!a.customer_id - !!b.customer_id || ko(a.customer_name, b.customer_name) || ko(b.valid_from, a.valid_from) || a.id - b.id);
  const out = [];
  let head = null, city = null;
  for (const r of sorted) {
    const h = JSON.stringify([originKey(r), r.dest_sido || '']), c = JSON.stringify([h, cityOf(r)]);
    if (h !== head) { out.push({ type: 'head', origin: originKey(r), sido: r.dest_sido || '', count: sorted.filter(x => originKey(x) === originKey(r) && (x.dest_sido || '') === (r.dest_sido || '')).length }); head = h; }
    if (c !== city) { if (cityOf(r) && !isCity(r)) out.push({ type: 'head2', city: cityOf(r) }); city = c; }
    out.push({ type: cityOf(r) && !isCity(r) ? 'child' : 'city', row: r });
  }
  return out;
}
