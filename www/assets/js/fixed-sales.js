// 고정비의 매출(고객사 청구) 계산 (1-2 사용자). 금액은 모두 공급가(부가세 별도). 시험 tests/fixed-sales.test.mjs
import { line } from './fixed-calc.js';

const num = v => Number(String(v ?? '').replace(/[,\s원]/g, '')) || 0;
const text = v => String(v ?? '').trim();
/** 서버(FixedSales)와 같게: 빈 수량은 1 */
export const amountOf = r => line(num(r.price), text(r.qty) === '' ? 1 : num(r.qty), 'add')[0];
export const isBlank = r => !text(r.customer) && !text(r.item) && !text(r.price);
export const sumSales = rows => rows.reduce((a, r) => a + amountOf(r), 0);

/** 매입 품목을 매출 줄로. 같은 품목·단가(지게차 여러 대)는 수량을 모으고, 부가세 포함가는 공급가로 바꿈.
 *  skipOut: 파레트 출고비는 출고 내역의 전표비로 이미 청구하므로 뺌 */
export function fromCosts(costs, skipOut = false) {
  const out = new Map();
  for (const l of costs) {
    if (text(l.price) === '' || (skipOut && l.fee === 'trans')) continue;
    const item = (text(l.item) || text(l.category)).slice(0, 50), price = line(num(l.price), 1, l.tax || 'add')[0], k = `${item}|${price}`, qty = text(l.qty) === '' ? 1 : num(l.qty);
    if (!item) continue;
    if (out.has(k)) out.get(k).qty = Math.round((out.get(k).qty + qty) * 100) / 100; else out.set(k, { customer: '', party: '', item, qty, price, note: '' });
  }
  return [...out.values()];
}
/** 넘긴 금액이 지금과 같은지: '' 청구할 것 없음 / wait 넘기기 전 / stale 넘긴 뒤 바뀜 / sent 정산 검증에서 처리 전 / done 모두 정산에 넣음 */
export function sendState(won, sent) {
  if (!sent.n) return won ? 'wait' : '';
  return won !== sent.won ? 'stale' : sent.live === sent.n ? 'done' : 'sent';
}
