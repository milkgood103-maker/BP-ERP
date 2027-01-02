// 전월재고 + 입고 − 출고로 계산한 재고와 창고 시스템의 일별재고현황을 맞춰 보는 계산 (2027-01-02 사용자). 화면은 pages/storage-moves.js
import { squash } from './settle-import.js';

export const num = v => { const t = String(v ?? '').replace(/[,\s]/g, ''); return t === '' || !Number.isFinite(Number(t)) ? null : Number(t); };
export const dec = v => v == null ? '—' : Number(v).toLocaleString('ko-KR', { maximumFractionDigits: 2 });

/** 그 날의 [전일재고, 입고, 출고, 당일재고] */
export function dayOf(x, ym, day) {
  let stock = num(x.open) ?? 0, was = stock, a = 0, b = 0;
  for (let i = 1; i <= day; i++) { [a, b] = x.by?.[`${ym}-${String(i).padStart(2, '0')}`] || [0, 0]; was = stock; stock = Math.round((stock + a - b) * 100) / 100; }
  return [was, a, b, stock];
}
const near = (a, b) => Math.abs(a - b) < .005;
/**
 * 계산한 재고와 창고 시스템의 일별재고현황을 품목마다 맞춰 봄 (2027-01-02 사용자 "이 파일의 재고와 일치 여부를 표로"). 보여 주기만 하고 재고와 금액은 바꾸지 않음
 * → [{ item_code, item, calc 계산한 재고(모르면 null), file 파일 재고(없으면 null), ok, why: [확인할 것] }] 다른 품목이 먼저
 */
export function compareStock(rows, list, ym, day) {
  const same = (a, b) => squash(a) !== '' && squash(a) === squash(b), got = new Map(), extra = [];
  for (const f of list) { // 한 품목이 여러 줄이면 더함
    const x = rows.find(y => same(y.item_code, f.item_code)) || rows.find(y => (!squash(y.item_code) || !squash(f.item_code)) && same(y.item, f.item)), old = x ? got.get(x) : extra.find(y => same(y.item_code, f.item_code) || (!f.item_code && same(y.item, f.item)));
    if (old) for (const k of ['prev', 'in', 'back', 'out', 'adjust', 'move', 'bad', 'stock']) old[k] = (old[k] || 0) + (f[k] || 0);
    else if (x) got.set(x, { ...f }); else extra.push({ ...f });
  }
  const sign = n => `${n > 0 ? '+' : ''}${dec(n)}`;
  const out = rows.map(x => {
    const f = got.get(x), known = num(x.open) != null, [was, a, b, calc] = dayOf(x, ym, day), why = [], ok = known && near(calc, f?.stock ?? 0);
    if (!known) why.push('전월재고를 적지 않아 계산하지 못함');
    else if (!ok && !f) why.push('파일에 없는 품목');
    else if (!ok) {
      if (f.prev != null) why.push(near(was, f.prev) ? '전일재고까지는 같고 이 날 달라짐' : `이 날 앞에서 이미 다름 (전일재고 계산 ${dec(was)}, 파일 ${dec(f.prev)})`);
      if (!near(a, f.in)) why.push(`이 날 입고: 계산 ${dec(a)}, 파일 ${dec(f.in)}`);
      if (!near(b, f.out)) why.push(`이 날 출고: 계산 ${dec(b)}, 파일 ${dec(f.out)}`);
      for (const [k, l] of [['back', '반품'], ['adjust', '조정'], ['move', '이동']]) if (f[k]) why.push(`이 날 ${l} ${sign(f[k])}`);
      if (f.bad) why.push(`파일 재고에 불량 ${dec(f.bad)}개 포함`);
    }
    return { item_code: x.item_code, item: x.item || f?.item || '', calc: known ? calc : null, file: f ? f.stock : null, ok, why };
  });
  for (const f of extra) out.push({ item_code: f.item_code, item: f.item, calc: 0, file: f.stock, ok: near(f.stock, 0), why: near(f.stock, 0) ? [] : ['전월재고와 입출고 자료에 없는 품목'] });
  return out.filter(x => x.calc || x.file != null).sort((a, b) => a.ok - b.ok);
}
