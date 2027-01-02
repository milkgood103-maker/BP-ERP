// 고객사마다 다른 메뉴에 적힌 청구 건과 귀책 (12-31 사용자): 비품 구매, 수송 정산, 청구데이터의 택배비·운송비, 귀책, 추가 정산. 정산 진행과 정산 검증이 함께 씀
// 정산서에 이미 들어간 것과 아직인 것이 섞여 있어 서로 더하거나 매출에 더하지 않음
import { esc, won } from './core.js';

/** 출처 → [이름, 여는 메뉴] */
const SRC = { supply: ['비품 구매', 'supplies'], trip: ['수송 정산', 'settlement'], bill: ['청구데이터', 'carrier-bills'], fault: ['귀책', 'settlement-extras/faults'], extra: ['추가 정산', 'settlement-extras'] };
const TONE = { in: 'green', draft: 'navy', out: 'orange', check: 'orange', own: '' };
const CAT = { parcel: '택배비', return: '반품비', transport: '운송비' };
/** 아직 정산서에 안 들어갔거나 정해야 하는 것 */
const isOpen = x => x.state in TONE && !['in', 'own'].includes(x.state);

/** 청구데이터 한 묶음(BillSource::pending)을 같은 모양으로 */
export const billItem = w => ({ src: 'bill', on: null, text: `${CAT[w.section]} ${w.carrier || '매출 청구데이터'} ${won(w.cnt)}건`, sub: w.side === 'sell' ? '고객사에 청구한 파일' : '협력사가 청구한 금액', cnt: w.cnt, amount: w.supply, cat: w.section,
  state: { new: 'out', draft: 'draft', done: 'in' }[w.state], say: { new: '정산에 아직 안 넣음', draft: '정산에 넣고 확정 전', done: '정산에 넣고 확정함' }[w.state] });

/** 출처마다 하나씩. 금액은 이름 아래 표에서 보고, 여기서는 몇 건이 남았는지 */
export function chargePills(items) {
  const by = new Map();
  for (const x of items) {
    const name = x.src === 'bill' ? CAT[x.cat] : SRC[x.src][0], g = by.get(name) || { cnt: 0, open: 0 };
    g.cnt += x.cnt; if (isOpen(x)) g.open += x.cnt;
    by.set(name, g);
  }
  return [...by].map(([name, g]) => `<span class="pill ${g.open ? 'orange' : 'green'}" style="margin:2px 4px 2px 0" title="${g.open ? `정산서에 안 들어간 것 ${won(g.open)}건` : '확인할 것 없음'}">${name} ${won(g.cnt)}건</span>`).join('') || '<span class="sub">—</span>';
}

export function chargeTable(items) {
  const amount = x => (x.parts && Object.keys(x.parts).length ? Object.entries(x.parts).map(([k, v]) => `<div><span class="sub">${esc(k)}</span> ${won(v)}</div>`).join('') : x.amount == null ? '<span class="sub">금액 없음</span>' : won(x.amount));
  let last = '';
  return `<div class="scroll-x"><table class="t"><thead><tr><th>출처</th><th>날짜</th><th>내용</th><th class="r">금액</th><th>정산 반영</th></tr></thead><tbody>${items.map(x => {
    const [name, to] = SRC[x.src], first = last !== x.src; last = x.src;
    return `<tr><td>${first ? `<a href="#/${to}">${name}</a>` : ''}</td><td>${x.on ? `${Number(x.on.slice(5, 7))}/${Number(x.on.slice(8, 10))}` : ''}</td><td class="wrap" style="min-width:180px">${esc(x.text)}${x.sub ? `<div class="sub">${esc(x.sub)}</div>` : ''}</td><td class="r">${amount(x)}</td><td class="wrap"><span class="pill ${TONE[x.state]}">${esc(x.say)}</span></td></tr>`;
  }).join('')}</tbody></table></div><div class="sub" style="padding:8px 0 0">각 메뉴에 적힌 금액을 그대로 보여 줍니다. 비품은 구매금액과 배송비의 합, 나머지는 공급가입니다. 같은 운행이 수송 정산과 청구데이터에 함께 나올 수 있어 서로 더하지 않습니다.</div>`;
}
