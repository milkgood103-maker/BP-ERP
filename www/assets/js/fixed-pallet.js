// 파레트 업체의 입고 파일·출고 파일·최종 정산서 맞춰 보기 (12-31 사용자). 화면 없이 계산만, tests/fixed-pallet.test.mjs 로 시험
// 정산서(KPP 거래명세서): 날짜마다 입고·출고·반납·재고·수송용·구내용·운반비·센터이용료·합계
import { addressOf } from './fixed-places.js';
const COLS = ['in', 'out', 'ret', 'stock', 'trans', 'yard', 'freight', 'center', 'total'];
const FEES = ['trans', 'yard', 'freight', 'center'];
/** 우리가 쓰는 분류명 (12-31 사용자). 계산과 저장은 열쇠(yard…)로 하고 이름은 보여 줄 때만 */
export const FEE_NAME = { yard: '보관료', trans: '출고비', freight: '입고/반품비', center: '센터 이용료', etc: '소급·기타 금액' };
/** 업체 정산서에 적힌 이름 */
export const FEE_RAW = { yard: '구내용', trans: '수송용', freight: '운반비', center: '센터이용료' };
const num = s => { const t = String(s ?? '').replace(/[,\s원매]/g, ''); return /^-?\d+(\.0+)?$/.test(t) ? Number(t) : null; };
const flat = s => String(s ?? '').replace(/\s+/g, '');
const won = v => Math.round(v).toLocaleString('ko-KR');

/** PDF 글자 조각 [{x, y, s}] (y 는 아래로 커짐) → 줄마다 글자 배열. 같은 줄인데 높이가 조금씩 어긋난 칸도 한 줄로 */
export function toLines(items) {
  const list = items.filter(i => i.s.trim()).sort((a, b) => a.y - b.y), lines = [];
  for (const i of list) { const l = lines.at(-1); if (l && i.y - l.y <= 4.5) { l.cells.push(i); l.y = i.y; } else lines.push({ y: i.y, cells: [i] }); }
  return lines.map(l => l.cells.sort((a, b) => a.x - b.x).map(c => c.s.trim()));
}
export const textLines = text => String(text).split(/\r?\n/).map(l => l.replace(/(\d),\s+(?=\d{3}\b)/g, '$1,').split(/\t|\s+/).filter(Boolean));

/** 정산서 줄들 → {ok: {month, year, open, days: {일: {...}}, totals, supply}} 또는 {error} */
export function parseStatement(lines) {
  const days = {}, bad = [];
  let month = null, open = null, totals = null, supply = null, last = null, year = null;
  lines.forEach(raw => {
    const line = raw.map(c => String(c ?? '').trim()).filter(Boolean), text = line.join(''), ym = flat(text).match(/(20\d\d)년(\d{1,2})월\d{1,2}일[~～-]/);
    if (ym) year = Number(ym[1]);
    const nums = line.map(num).filter(v => v !== null), d = line[0]?.match(/^(?:20\d\d[/.-])?(\d{1,2})[/.-](\d{1,2})$/);
    if (d && +d[1] >= 1 && +d[1] <= 12 && +d[2] >= 1 && +d[2] <= 31 && line.length > 2) {
      const v = line.slice(1).map(num);
      if (v.length !== COLS.length || v.includes(null)) { bad.push(line[0]); return; }
      month ??= Number(d[1]);
      if (Number(d[1]) !== month || days[+d[2]]) { bad.push(line[0]); return; }
      days[+d[2]] = Object.fromEntries(COLS.map((k, i) => [k, v[i]]));
      last = true;
    } else if (!last && (/^전월/.test(text) || nums.length === 1 && line.length === 1)) { if (nums.length) open = nums.at(-1); }
    else if (last && !totals && /^합계/.test(flat(text)) && nums.length >= 8) { const [i, o, r, ...fee] = nums; totals = { in: i, out: o, ret: r, ...Object.fromEntries(['trans', 'yard', 'freight', 'center', 'total'].map((k, n) => [k, fee.slice(-5)[n]])) }; }
    const s = flat(text).match(/공급가액(-?[\d,]+?)(?=부가세|세액|$|[^\d,])/);
    if (s && num(s[1]) !== null) supply = num(s[1]);
  });
  if (bad.length) return { error: `정산서의 ${bad.slice(0, 5).join(', ')} 줄을 읽지 못했습니다.` };
  if (!month) return { error: '정산서에서 날짜별 표를 찾지 못했습니다.' };
  return { ok: { year, month, open, days, totals, supply } };
}

/** 엑셀 줄들 → {type: 'out', rows: [{date, type, qty, from, to, note}]} / {type: 'in', rows: [{date, type, kind, qty}]} / null (입고·출고 파일이 아님) */
export function parseMoves(rows) {
  for (let h = 0; h < Math.min(rows.length, 15); h++) {
    const head = (rows[h] || []).map(flat), at = n => head.indexOf(n), date = c => { const m = String(c ?? '').match(/^(20\d\d)[-./]?(\d\d)[-./]?(\d\d)/); return m ? `${m[1]}-${m[2]}-${m[3]}` : ''; };
    if (at('유형') < 0) continue;
    const status = head.flatMap((n, i) => n === '상태' ? [i] : []), dead = r => status.some(i => /취소|삭제|반려/.test(r[i] ?? '')), type = r => flat(r[at('유형')]).toUpperCase(), cell = (r, n) => at(n) < 0 ? '' : String(r[at(n)] ?? '').trim().slice(0, 100);
    if (at('출하일자') >= 0 && at('수량') >= 0) return { type: 'out', rows: rows.slice(h + 1).filter(r => date(r[at('출하일자')]) && type(r) && !dead(r)).map(r => ({ date: date(r[at('출하일자')]), type: type(r), qty: num(r[at('수량')]) ?? 0, from: cell(r, '상차지명'), fromCode: cell(r, '상차지').slice(0, 40), to: cell(r, '하차지명'), toCode: cell(r, '하차지').slice(0, 40), toAddr: addressOf(cell(r, '하차지') && r.find(c => String(c ?? '').startsWith(`${cell(r, '하차지')}:`))), note: cell(r, '비고') })) };
    if (at('하차요청일자') >= 0) { // 머리글이 병합돼 뒤쪽 칸은 밀려 있음. 앞의 요청구분·날짜·유형만 믿음
      const q = at('수량');
      return { type: 'in', rows: rows.slice(h + 1).filter(r => date(r[at('하차요청일자')]) && type(r) && !dead(r)).map(r => ({ date: date(r[at('하차요청일자')]), type: type(r), kind: /반납/.test(r[at('요청구분')] ?? '') ? 'ret' : 'in', qty: q >= 0 ? num(r[q]) : null, from: 'KPP', to: at('실도착지') < 0 ? '' : r.slice(at('실도착지')).map(c => String(c ?? '').trim()).find(c => /^[가-힣]+\s/.test(c)) || '', note: '' })) };
    }
  }
  return null;
}
/** 그 달 것만 날짜·유형별로 모아 저장할 모양으로. 출고 {일: {유형: 수량}}, 입고 {일: {in: {유형: 수량|null}, ret: {...}}} */
export function pack(moves, ym) {
  const out = {};
  for (const r of moves.rows) {
    if (!r.date.startsWith(`${ym}-`)) continue;
    const d = Number(r.date.slice(8)), at = moves.type === 'out' ? out[d] ||= {} : (out[d] ||= {})[r.kind] ||= {};
    at[r.type] = r.qty == null ? at[r.type] ?? null : (at[r.type] || 0) + r.qty;
  }
  return out;
}

/** 견적 묶음(groupQuotes) → {유형: {yard, trans, freight, min}} . 유형은 품목·규격 이름에서, 종류는 단가 카테고리에서 */
export function palletRates(groups, types) {
  const rates = {};
  for (const t of types) for (const g of groups) {
    const name = [g.item, g.base ?? g.spec].filter(Boolean).join(' ').toUpperCase(), kind = `${g.price_kind || ''} ${g.price_kind ? '' : name}`;
    if (!name.split(/[^A-Z0-9가-힣]+/).includes(t)) continue;
    const k = /운반|입고|반납|반품|회수/.test(kind) ? 'freight' : /수송|출고/.test(kind) ? 'trans' : /구내|보관|임대|사용/.test(kind) ? 'yard' : null;
    if (!k || rates[t]?.[k] != null) continue;
    (rates[t] ||= {})[k] = Math.min(...g.rows.map(x => x.price));
    const m = k === 'freight' && g.rows.map(x => String(x.note || '').match(/(\d+)\s*매\s*기준/)).find(Boolean);
    if (m) rates[t].min = Number(m[1]);
  }
  return rates;
}
export const typesOf = p => [...new Set([...Object.values(p.out || {}).flatMap(Object.keys), ...Object.values(p.ins || {}).flatMap(x => [...Object.keys(x.in || {}), ...Object.keys(x.ret || {})])])].sort();

/**
 * 맞춰 보기. p = {stmt, out, ins, prev}, prev = {stock, yard}|null (지난달 정산서의 월말 재고·마지막 날 보관료(구내용))
 * @returns {{checks: {name, state: 'ok'|'bad'|'skip', text, won?}[], notes: string[], days: {d, ..., issues: {text, won}[], norate: {k, types, billed}[], byStmt: {k, types}[], unread: [k]}[], bad: number, used: {k: {유형: 단가}}}}
 *   norate = 견적에 단가가 없어 비교하지 못한 금액, byStmt = 견적에는 없고 정산서에서 구한 단가로만 맞춰 본 것, unread = 파일이나 지난달 자료가 없어 비교하지 못한 것
 */
export function checkPallet(p, rates, prev) {
  const { stmt, out, ins } = p, nums = Object.keys(stmt.days).map(Number).sort((a, b) => a - b), checks = [], notes = [];
  const issues = Object.fromEntries(nums.map(d => [d, []])), add = (d, k, text, diff = 0) => issues[d].push({ k, text, won: diff });
  const norate = Object.fromEntries(nums.map(d => [d, []])), byStmt = structuredClone(norate), unread = structuredClone(norate), used = {};
  const check = (name, state, text, diff) => checks.push({ name, state, text, ...(diff ? { won: diff } : {}) });
  const sum = k => nums.reduce((a, d) => a + stmt.days[d][k], 0), end = stmt.days[nums.at(-1)].stock;

  // ── 재고 ──
  if (stmt.open == null) check('전월 재고', 'skip', '정산서에서 전월 재고를 읽지 못했습니다.');
  else if (prev?.stock == null) check('전월 재고', 'skip', `이번 달 전월 재고 ${won(stmt.open)}매. 지난달 자료가 없어 비교하지 못했습니다.`);
  else check('전월 재고', prev.stock === stmt.open ? 'ok' : 'bad', `지난달 말 ${won(prev.stock)}매, 이번 달 전월 재고 ${won(stmt.open)}매${prev.stock === stmt.open ? '' : `, ${won(Math.abs(stmt.open - prev.stock))}매 ${stmt.open > prev.stock ? '많음' : '적음'}`}`);
  let was = stmt.open;
  for (const d of nums) { const x = stmt.days[d]; if (was != null && was + x.in - x.out - x.ret !== x.stock) add(d, 'stock', `재고가 ${won(was + x.in - x.out - x.ret)}매여야 하는데 ${won(x.stock)}매`); was = x.stock; }
  if (stmt.open != null) { const calc = stmt.open + sum('in') - sum('out') - sum('ret'); check('월말 재고', calc === end && !nums.some(d => issues[d].some(i => i.k === 'stock')) ? 'ok' : 'bad', `전월 ${won(stmt.open)} + 입고 ${won(sum('in'))} − 출고 ${won(sum('out'))} − 반납 ${won(sum('ret'))} = ${won(calc)}매, 정산서 ${won(end)}매`); }

  // ── 정산서 안의 합계 ──
  const wrong = [];
  for (const d of nums) { const x = stmt.days[d], t = FEES.reduce((a, k) => a + x[k], 0); if (t !== x.total) add(d, 'sum', `그날 합계가 ${won(t)}원이어야 하는데 ${won(x.total)}원`, x.total - t); }
  if (stmt.totals) for (const [k, n] of [['in', '입고'], ['out', '출고'], ['ret', '반납'], ...FEES.map(k => [k, FEE_NAME[k]]), ['total', '합계']]) if (sum(k) !== stmt.totals[k]) wrong.push(`${n} ${won(sum(k))} → ${won(stmt.totals[k])}`);
  if (stmt.supply != null && stmt.supply !== sum('total')) wrong.push(`공급가액 ${won(sum('total'))} → ${won(stmt.supply)} (소급·기타·이적 금액 확인)`);
  check('정산서 합계', !stmt.totals ? 'skip' : wrong.length || nums.some(d => issues[d].some(i => i.k === 'sum')) ? 'bad' : 'ok', !stmt.totals ? '정산서에서 합계 줄을 읽지 못했습니다.' : wrong.length ? `날짜별로 더한 값과 다름: ${wrong.join(', ')}` : `공급가 ${won(stmt.supply ?? sum('total'))}원`);

  // ── 출고: 수량 ──
  const total = o => Object.values(o || {}).reduce((a, v) => a + (v || 0), 0);
  if (!out) check('출고 수량', 'skip', '출고 파일이 없어 비교하지 못했습니다.');
  else {
    for (const d of new Set([...nums, ...Object.keys(out).map(Number)])) { const f = total(out[d]), s = stmt.days[d]?.out ?? 0; if (f !== s) { if (issues[d]) add(d, 'out', `출고 파일 ${won(f)}매, 정산서 ${won(s)}매`); else notes.push(`${d}일 출고 파일 ${won(f)}매가 정산서에 없습니다.`); } }
    const f = Object.values(out).reduce((a, o) => a + total(o), 0);
    check('출고 수량', nums.some(d => issues[d].some(i => i.k === 'out')) || f !== sum('out') ? 'bad' : 'ok', `출고 파일 ${won(f)}매, 정산서 ${won(sum('out'))}매`);
  }
  // ── 입고: 파일에 있는 날짜와 유형. 수량은 파일에 없으면 정산서 수량을 그 유형으로 봄 ──
  // 정산서만 있어도 알 수 있는 것: 입고/반품비 없는 입고, 출고가 없는데 붙은 출고비. 억지로 맞추지 않고 확인하라고만 알림
  const free = d => (stmt.days[d].in || stmt.days[d].ret) && !stmt.days[d].freight, odd = d => !stmt.days[d].out && stmt.days[d].trans;
  const moved = {}; // 일 → {in: {유형: 수량}|null(모름), ret: ...}
  for (const d of nums) { moved[d] = {}; for (const k of ['in', 'ret']) {
    const f = ins?.[d]?.[k] || {}, ts = Object.keys(f), q = stmt.days[d][k], n = k === 'in' ? '입고' : '반납';
    moved[d][k] = !q && !ts.length ? {} : ts.length && ts.every(t => f[t] != null) ? f : ts.length === 1 ? { [ts[0]]: q } : null;
    if (!ins) continue;
    if (q && !ts.length) add(d, k, `${n} ${won(q)}매가 입고 파일에 없음${free(d) ? ', 입고/반품비도 0원' : ''}`);
    else if (!q && ts.length) add(d, k, `입고 파일에는 ${n}(${ts.join(', ')})가 있는데 정산서는 0매`);
    else if (ts.length && ts.every(t => f[t] != null) && total(f) !== q) add(d, k, `${n} 파일 ${won(total(f))}매, 정산서 ${won(q)}매`);
    else if (q && !moved[d][k]) add(d, k, `${n} 유형이 ${ts.join(', ')} 여럿이라 유형별 수량을 알 수 없음`);
  } }
  if (ins) for (const d of Object.keys(ins).map(Number)) if (!issues[d]) notes.push(`${d}일 입고 파일 내용이 정산서에 없습니다.`);
  const inDays = nums.filter(d => stmt.days[d].in || stmt.days[d].ret), lost = nums.filter(d => issues[d].some(i => ['in', 'ret'].includes(i.k)));
  check('입고 내역', !ins ? 'skip' : lost.length ? 'bad' : 'ok', !ins ? '입고 파일이 없어 비교하지 못했습니다.' : `정산서의 입고·반납 ${inDays.length}일 가운데 ${inDays.length - lost.filter(d => inDays.includes(d)).length}일이 입고 파일과 맞음`);

  for (const d of nums) {
    const x = stmt.days[d];
    if (free(d) && !issues[d].some(i => ['in', 'ret'].includes(i.k))) add(d, 'free', `입고/반품비 없는 ${x.in ? '입고' : '반납'} ${won(x.in || x.ret)}매. 확인 필요`);
    if (odd(d)) add(d, 'odd', `출고 0매인데 출고비 ${won(x.trans)}원. 확인 필요${x.in ? ` (그날 입고 ${won(x.in)}매, 1매에 ${won(x.trans / x.in)}원꼴)` : ''}`);
  }
  const asks = nums.filter(d => issues[d].some(i => ['free', 'odd'].includes(i.k)) || free(d)).length;
  if (asks) check('확인할 날', 'part', `입고/반품비 없는 입고나 출고 없는 출고비가 ${asks}일 있습니다.`);

  // ── 금액: 견적 단가로 다시 계산. 견적에 없는 유형은 정산서에서 거꾸로 구해 날마다 같으면 그 단가로 봄 ──
  const jobs = {
    trans: nums.map(d => ({ d, billed: stmt.days[d].trans, q: out && !odd(d) && !issues[d].some(i => i.k === 'out') ? out[d] || {} : null })),
    freight: nums.map(d => ({ d, billed: stmt.days[d].freight, q: ins && !free(d) && moved[d].in && moved[d].ret ? merge(moved[d].in, moved[d].ret) : null })),
    yard: nums.map((d, i) => { const before = i ? stmt.days[nums[i - 1]].yard : prev?.yard ?? null; return { d, before, billed: before == null ? null : stmt.days[d].yard - before, q: before != null && out && ins && moved[d].in && moved[d].ret && !issues[d].some(x => x.k === 'out') ? merge(moved[d].in, neg(out[d]), neg(moved[d].ret)) : null }; }),
  };
  for (const [k, list] of Object.entries(jobs)) {
    const rate = t => rates[t]?.[k], guess = {}, types = [...new Set(list.flatMap(x => Object.keys(x.q || {}).filter(t => x.q[t])))].filter(t => rate(t) == null);
    for (const t of types) {
      const got = list.filter(x => x.q?.[t] && Object.keys(x.q).every(o => o === t || !x.q[o] || rate(o) != null)).map(x => (x.billed - Object.keys(x.q).reduce((a, o) => a + (o === t ? 0 : x.q[o] * (rate(o) || 0)), 0)) / x.q[t]);
      const most = got.sort((a, b) => got.filter(v => v === b).length - got.filter(v => v === a).length)[0];
      if (got.length > 1 && Number.isInteger(most) && most >= 0 && got.filter(v => v === most).length > got.length / 2) { guess[t] = most; notes.push(`${t} ${FEE_NAME[k]} 단가는 견적에 없습니다. 정산서는 ${won(most)}원으로 계산했습니다.`); }
      else notes.push(`${t} ${FEE_NAME[k]} 단가가 견적에 없어 ${t}가 있는 날은 금액을 비교하지 못했습니다.`);
    }
    let done = 0, off = 0, diff = 0;
    used[k] = { ...guess, ...Object.fromEntries(Object.keys(rates).filter(t => rate(t) != null).map(t => [t, rate(t)])) };
    for (const x of list) {
      const ts = x.q && Object.keys(x.q).filter(t => x.q[t]);
      if (!ts || ts.some(t => rate(t) == null && guess[t] == null)) {
        if (x.billed !== null && (x.q || x.billed)) off++;
        if (ts) norate[x.d].push({ k, types: ts.filter(t => rate(t) == null && guess[t] == null), billed: x.billed });
        else if (x.billed !== 0) unread[x.d].push(k);
        continue;
      }
      done++;
      const by = ts.filter(t => rate(t) == null);
      if (by.length) byStmt[x.d].push({ k, types: by });
      const want = ts.reduce((a, t) => a + x.q[t] * (rate(t) ?? guess[t]), 0);
      if (want === x.billed) continue;
      diff += x.billed - want;
      const small = k === 'freight' && ts.length === 1 && rates[ts[0]]?.min > Math.abs(x.q[ts[0]]);
      add(x.d, k, `${FEE_NAME[k]}${k === 'yard' ? ' 하루 증감' : ''} 견적으로 ${won(want)}원, 정산서 ${won(x.billed)}원${small ? ` (${ts[0]} ${won(x.q[ts[0]])}매는 견적 기준 ${rates[ts[0]].min}매보다 적어 실비일 수 있음)` : ''}`, x.billed - want);
    }
    const no = nums.filter(d => issues[d].some(i => i.k === k)).length, any = Object.values(rates).some(r => r[k] != null);
    check(`${FEE_NAME[k]} 금액`, no ? 'bad' : done && any ? off ? 'part' : 'ok' : 'skip', !(k === 'freight' ? ins : k === 'trans' ? out : out && ins) ? `${k === 'freight' ? '입고' : k === 'trans' ? '출고' : '입고·출고'} 파일이 없어 비교하지 못했습니다.` : !any ? `견적에 ${FEE_NAME[k]} 단가가 없어 비교하지 못했습니다.` : !done ? '비교할 수 있는 날이 없습니다.' : `${k === 'yard' ? '재고가 늘고 준 만큼의 증감을 비교. ' : ''}정산서 ${won(sum(k))}원${no ? `, ${no}일이 견적과 다름` : ', 비교한 날은 모두 견적과 같음'}${off ? `, ${off}일은 비교 못 함` : ''}`, no ? diff : 0);
  }
  const days = nums.map(d => ({ d, ...stmt.days[d], issues: issues[d], norate: norate[d], byStmt: byStmt[d], unread: unread[d] }));
  return { checks, notes, days, used, bad: checks.filter(c => c.state === 'bad').length };
}
const neg = o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, -v]));
const merge = (...list) => list.reduce((a, o) => { for (const [k, v] of Object.entries(o || {})) a[k] = (a[k] || 0) + v; return a; }, {});

/** 정산서 금액 → 고정비 품목. 수량은 1(금액이 월 합계라서), 매수는 메모에 */
export function palletLines(stmt, center = '') {
  const days = Object.values(stmt.days), sum = k => days.reduce((a, x) => a + x[k], 0), n = days.length;
  const memo = { trans: `출고 ${won(sum('out'))}매`, yard: `하루 평균 재고 ${won(days.reduce((a, x) => a + x.stock, 0) / n)}매 × ${n}일`, freight: `입고 ${won(sum('in'))}매${sum('ret') ? `, 반납 ${won(sum('ret'))}매` : ''}`, center: '' };
  const lines = ['yard', 'trans', 'freight', 'center'].filter(k => k !== 'center' || sum(k)).map(k => ({ category: '파레트', fee: k, item: FEE_NAME[k], center, qty: 1, unit: memo[k], price: sum(k), tax: 'add', extra: {} }));
  const rest = stmt.supply == null ? 0 : stmt.supply - sum('total');
  if (rest) lines.push({ category: '파레트', fee: 'etc', item: FEE_NAME.etc, center, qty: 1, unit: '', price: rest, tax: 'add', extra: {} });
  return lines;
}
export const isPalletLine = l => /파[레렛]트/.test(l.category || '') && (!!l.fee || [...Object.values(FEE_NAME), ...Object.values(FEE_RAW)].includes(l.item));
