// 식대 정산서의 날짜별 식수 ↔ 센터 출근 인원 (12-31 사용자). 화면 없이 계산만, tests/fixed-meals.test.mjs 로 시험
export const MEAL = { breakfast: '조식', lunch: '중식', dinner: '석식', night: '야식' };
const KEYS = Object.keys(MEAL);
const flat = s => String(s ?? '').replace(/\s+/g, '');
const num = s => { const t = String(s ?? '').replace(/[,\s원명식]/g, ''); return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null; };
export const blankRule = () => ({ center: '', extra: 0 });
/** 직원 구분 (12-31 사용자). 외국인·야간 임시직은 식수 대상이 아님. FixedMeals::KINDS 와 같게 */
export const KIND = { regular: '정규직', outsource: '도급사', temp: '내국인 임시직', foreign: '외국인 임시직', night: '야간 임시직', unknown: '구분 확인 필요' };
export const NO_MEAL = ['foreign', 'night'];

/** 날짜 칸 → {ym(연도를 모르면 월만), d}. 엑셀 날짜 숫자, 2026-12-01, 12/1, 12월 1일, 1일 */
function dateOf(c) {
  const t = String(c ?? '').trim(), n = Number(t);
  if (/^\d{5}(\.\d+)?$/.test(t) && n > 30000 && n < 80000) { const x = new Date((Math.floor(n) - 25569) * 864e5).toISOString(); return { ym: x.slice(0, 7), d: Number(x.slice(8, 10)) }; }
  let m = t.match(/^(20\d\d)[-./년\s]+(\d{1,2})[-./월\s]+(\d{1,2})/);
  if (m) return { ym: `${m[1]}-${m[2].padStart(2, '0')}`, d: +m[3] };
  m = t.match(/^(\d{1,2})[-./월\s]+(\d{1,2})일?(\s*\(.\))?$/);
  if (m) return { mon: +m[1], d: +m[2] };
  m = t.match(/^(\d{1,2})일(\s*\(.\))?$/);
  return m ? { d: +m[1] } : null;
}

/** 시트 한 장 → {days: {일: {lunch, dinner, price}}, supply, vat, total} / {months: [다른 달]} / null (식대 정산서가 아님) */
function parseSheet(rows, ym) {
  const h = rows.findIndex((r, i) => i < 20 && r && r.some(c => /^(일자|날짜|일시)$/.test(flat(c))) && r.some(c => /중식|석식|조식|식수|인원/.test(flat(c))));
  if (h < 0) return null;
  const head = rows[h].map(flat), at = re => head.findIndex(c => re.test(c)), day = at(/^(일자|날짜|일시)$/), price = at(/단가/), col = {};
  for (const k of KEYS) { const i = at(new RegExp(MEAL[k])); if (i >= 0) col[k] = i; }
  if (!Object.keys(col).length) { const i = at(/식수|인원/); if (i >= 0) col.lunch = i; }
  const days = {}, months = new Set(), foot = {};
  for (const r of rows.slice(h + 1)) {
    if (!r) continue;
    const x = dateOf(r[day]);
    if (x) {
      if ((x.ym && x.ym !== ym) || (x.mon && x.mon !== Number(ym.slice(5)))) { months.add(x.ym || `${x.mon}월`); continue; }
      const now = days[x.d] ||= { price: 0 };
      for (const [k, i] of Object.entries(col)) { const n = num(r[i]); if (n) now[k] = (now[k] || 0) + n; }
      now.price = (price >= 0 && num(r[price])) || now.price;
    } else r.forEach((c, i) => { const k = { 공급가액: 'supply', 공급가: 'supply', 부가세: 'vat', 부가가치세: 'vat', 총액: 'total', 총합계: 'total', 총금액: 'total', 합계금액: 'total' }[flat(c).replace(/\(.*?\)/g, '')], v = k && r.slice(i + 1).map(num).find(n => n !== null); if (k && v != null) foot[k] = Math.round(v); });
  }
  return Object.keys(days).length ? { days, supply: foot.supply ?? null, vat: foot.vat ?? null, total: foot.total ?? null } : months.size ? { months: [...months] } : null;
}
/** 엑셀의 시트들에서 이 달의 식대 정산서를 찾음. 숨긴 시트는 예전에 쓰던 다른 자료일 수 있어 보지 않음 */
export function parseMeals(sheets, ym) {
  const got = sheets.filter(s => !s.hidden).map(s => parseSheet(s.rows, ym)).filter(Boolean), ok = got.filter(x => x.days);
  if (ok.length > 1) return { error: '이 달의 표가 있는 시트가 여러 장입니다. 정산서 시트만 남겨 다시 올려 주세요.' };
  return ok.length ? { ok: ok[0] } : got.length ? { error: `${got.flatMap(x => x.months).join(', ')} 정산서입니다.` } : null;
}

const count = x => KEYS.reduce((a, k) => a + (x?.[k] || 0), 0);
/** 정산서 금액: 식수 × 단가 합계와 부가세 방식(add 별도 / in 포함) */
export function amounts(stmt) {
  const won = Object.values(stmt.days).reduce((a, x) => a + count(x) * x.price, 0), near = v => v != null && Math.abs(v - won) <= 1;
  return { won, tax: !near(stmt.supply) && near(stmt.total) ? 'in' : 'add', ok: stmt.supply == null && stmt.total == null ? null : near(stmt.supply) || near(stmt.total) };
}
/**
 * 날짜마다 정산서 중식과 있어야 할 인원.
 * @param data {stmt, rule: {center, extra}, adj: {일: 근태에 없는 인원}}
 * 토·일·공휴일(off)은 식수를 신청하지 않아 출근한 사람이 있어도 0 (12-31 사용자)
 * @param att {off: [일], today, people: [{d, kind, eat}]}
 * state 의 over = 정산서가 많음(더 냄, diff −), under = 정산서가 적음(덜 냄, diff +), blank = 근태 기록 없음(비교하지 않고 합계에서 뺌)
 * @returns {{days: {d, off, meal: {lunch..}, price, eat, add, want, diff, state: ok|over|under|wait|none, people}[], sum: {stmt, want, over, under, won, overWon, underWon, bad}, seen}}
 */
export function compareMeals(data, att, ym) {
  const last = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0).getDate(), off = new Set(att.off), out = [], sum = { stmt: 0, want: 0, over: 0, under: 0, overWon: 0, underWon: 0, bad: 0, blank: 0, blankMeals: 0 };
  const prices = Object.values(data.stmt.days).map(x => x.price).filter(Boolean), usual = prices.at(-1) || 0;
  for (let d = 1; d <= last; d++) {
    const people = att.people.filter(p => p.d === d), meal = data.stmt.days[d] || {}, lunch = meal.lunch || 0;
    const rest = off.has(d), eat = rest ? 0 : people.filter(p => p.eat).length, auto = eat ? data.rule.extra : 0, add = rest ? 0 : data.adj[d] ?? auto, want = eat + add, diff = want - lunch; // 우리 쪽에서 본 부호 (12-31 사용자): 정산서가 많으면 더 낸 것이라 −
    const later = `${ym}-${String(d).padStart(2, '0')}` > att.today, state = later ? 'wait' : lunch && !rest && !people.length && data.adj[d] == null ? 'blank' : !lunch && !want ? 'none' : diff < 0 ? 'over' : diff > 0 ? 'under' : 'ok', price = meal.price || usual;
    out.push({ d, off: rest, meal, price, eat, auto, add, want, diff, state, people });
    if (state === 'wait') continue;
    // 출근 기록이 한 건도 없는 평일은 근태가 빠진 것이라 차이로 세지 않음. 인원을 직접 적으면 비교함
    if (state === 'blank') { sum.blank++; sum.blankMeals += lunch; continue; }
    sum.stmt += lunch; sum.want += want;
    if (diff) { sum.bad++; sum[state] += Math.abs(diff); sum[`${state}Won`] += Math.abs(diff) * price; }
  }
  return { days: out, sum, seen: att.people.length > 0 };
}
/** 정산서 → 고정비 품목. 식사 종류와 단가마다 한 줄 */
export function mealLines(stmt, center = '') {
  const by = new Map(), { tax } = amounts(stmt);
  for (const d of Object.keys(stmt.days).map(Number).sort((a, b) => a - b)) for (const k of KEYS) { const n = stmt.days[d][k]; if (n) { const id = `${k}|${stmt.days[d].price}`; by.set(id, (by.get(id) || 0) + n); } }
  return [...by].map(([id, qty]) => { const [k, price] = id.split('|'); return { category: '식대', item: MEAL[k], center, qty, unit: '식', price: Number(price), tax, extra: {} }; });
}
export const isMealLine = l => /식대/.test(l.category || '') && Object.values(MEAL).includes(l.item);
