// 입고 인쇄물: 명세서, 확인서, 지시서, 제품 라벨(5인치), 파레트 라벨(A4)
import { esc, num, printPages } from './core.js';
import { code128 } from './barcode.js';

const rows = (head, list) => `<table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${list.map(r => `<tr>${r.map((v, i) => `<td${head[i].includes('수량') ? ' style="text-align:right"' : ''}>${v}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const meta = (...x) => `<div class="meta">${x.map(v => `<span>${v}</span>`).join('')}</div>`;

export function slipSheet(b) {
  const n = b.lines.reduce((a, x) => a + Number(String(x.qty).replace(/,/g, '') || 0), 0);
  printPages([`<h1>입고 명세서</h1>${meta(`전표 ${esc(b.slip_no)}`, `고객사 ${esc(b.company)}`, `입고 센터 ${esc(b.center)}`, `예정일 ${esc(b.due_date)}`)}
    ${rows(['순번', '품목코드', '품목명', '재고 구분', '수량', '유통기한'], [...b.lines.map((x, i) => [i + 1, esc(x.code), esc(x.name), esc(x.stock_kind), num(String(x.qty).replace(/,/g, '')), esc(x.expires_on)]), ['', '', '<b>합계</b>', '', `<b>${num(n)}</b>`, '']])}
    ${meta(`입고 방법 ${esc(b.method || '없음')}`, `입고 단위 ${esc(b.unit || '없음')}`, `파레트 ${b.pallets.map(p => `${esc(p.type)} ${num(p.qty)}장`).join(', ') || '없음'}`)}${b.note_customer ? `<p>비고: ${esc(b.note_customer)}</p>` : ''}`]);
}

const slips = lines => [...Map.groupBy ? Map.groupBy(lines, l => l.inbound_id).values() : Object.values(lines.reduce((o, l) => ((o[l.inbound_id] ||= []).push(l), o), {}))];

/** 고객사에 주는 확인서. 양품과 불량을 줄을 나눠 적음 */
export const confirmSheets = lines => printPages(slips(lines).map(g => {
  const list = g.flatMap(l => [[l, l.stock_kind, l.good_qty], [l, l.stock_kind + ' (불량)', l.bad_qty]].filter(x => Number(x[2]) > 0));
  const days = [...new Set(g.map(l => l.confirmed_at.slice(0, 10)))].sort();
  return `<h1>입고 확인서</h1><p>${esc(g[0].center_name)}에 아래의 항목이 입고 진행되었습니다.</p>${meta(`고객사 ${esc(g[0].company_name)}`, `전표 ${esc(g[0].slip_no)}`, `일자 ${esc(days.join(', '))}`)}
    ${rows(['순번', '품목코드', '품목명', '재고 구분', '수량'], [...list.map(([l, k, q], i) => [i + 1, esc(l.code), esc(l.name), esc(k), num(q)]), ['', '', '<b>합계</b>', '', `<b>${num(list.reduce((a, x) => a + Number(x[2]), 0))}</b>`]])}
    ${g[0].note_customer ? `<p style="margin-top:4mm">비고: ${esc(g[0].note_customer)}</p>` : ''}<p style="margin-top:16mm;text-align:right;font-size:13pt">${esc(g[0].operator_name || '')} 대표이사 ________________ (인)</p>`;
}));

export const orderSheets = lines => printPages(slips(lines).map(g => `<h1>입고 지시서</h1>${meta(`고객사 ${esc(g[0].company_name)}`, `센터 ${esc(g[0].center_name)}`, `전표 ${esc(g[0].slip_no)}`, `입고일 ${esc(g[0].due_date)}`)}
  ${rows(['순번', '품목코드', '품목명', '재고 구분', '입고 수량', '파레트 수량', '적치 위치'], g.map((l, i) => [i + 1, esc(l.code), esc(l.name), esc(l.stock_kind), num(l.good_qty), l.pallet_qty ? num(l.good_qty / l.pallet_qty, 1) : '', '']))}${g[0].note_internal ? `<p style="margin-top:4mm">비고: ${esc(g[0].note_internal)}</p>` : ''}`));

const day = l => esc(l.confirmed_at.slice(0, 10));
/** list: [줄, 장수] */
export const productLabels = list => printPages(list.flatMap(([l, n]) => {
  const code = code128(l.barcode) ? l.barcode : l.code, svg = code128(code);
  return Array(n).fill(`<div class="label"><table><tr><th>고객사명</th><td>${esc(l.company_name)}</td></tr><tr><th>상품코드</th><td>${esc(l.code)}</td></tr><tr><th>상품명</th><td>${esc(l.name)}</td></tr><tr><th>입고일</th><td>${day(l)}</td></tr><tr><th>유통기한</th><td>${esc(l.expires_on || '없음')}</td></tr></table>${svg}<div class="code">${svg ? esc(code) : ''}</div></div>`);
}), '127mm 80mm', '3mm');

/** 파레트마다 실린 수량: 입수만큼 채우고 마지막 장에 나머지 */
export const palletLabels = list => printPages(list.flatMap(([l, n]) => Array.from({ length: n }, (_, i) => {
  const per = Number(l.pallet_qty) || 0, left = Number(l.good_qty) - per * i, q = per ? (left > 0 ? Math.min(per, left) : '') : n === 1 ? l.good_qty : '';
  return `<table class="pallet"><tr><th>고객사명</th><td>${esc(l.company_name)}</td></tr><tr><th>상품명</th><td>${esc(l.name)}</td></tr><tr><th>상품코드</th><td>${esc(l.code)}</td></tr><tr><th>입고일</th><td>${day(l)}</td></tr><tr><th>유통기한</th><td>${esc(l.expires_on || '없음')}</td></tr><tr><th>수량</th><td>${num(q)}</td></tr><tr><th>파레트</th><td>${i + 1} / ${n}</td></tr></table>`;
})));
