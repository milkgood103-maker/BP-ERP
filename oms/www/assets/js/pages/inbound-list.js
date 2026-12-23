// 입고 현황: 확정한 입고와 라벨·지시서 인쇄
import { api, card, day, esc, look, md, num, run, table, toast, values } from '../core.js';
import { orderSheets, palletLabels, productLabels } from '../print-inbound.js';
import { download, makeXlsx } from '../xlsx.js';
import { filterForm } from './inbound-confirm.js';

const pallets = r => r.pallet_qty ? r.good_qty / r.pallet_qty : null;

export async function render({ page, acts }) {
  const l = await look(), f = { from: day(-7), to: day() };
  acts.innerHTML = '<button type="button" class="btn" data-xlsx>엑셀 받기</button><button type="button" class="btn" data-order>입고 지시서</button><button type="button" class="btn" data-pl>파레트 라벨 인쇄</button><button type="button" class="btn go" data-gl>제품 라벨 인쇄</button>';
  page.innerHTML = filterForm(l, f) + '<div data-list></div>';
  const box = page.querySelector('[data-list]');
  let rows = [];
  const load = async () => {
    const res = await api('/inbound-lines', { query: { ...f, status: 'confirmed' } });
    rows = res.rows;
    box.innerHTML = card(`확정한 입고 ${num(rows.length)}줄`, table([['<input type="checkbox" data-all aria-label="모두 고르기">'], ['입고 예정일'], ['확정일'], ['고객사'], ['센터'], ['품목'], ['재고 구분'], ['입고 수량', 'n'], ['파레트 입수', 'n'], ['파레트 수량', 'n'], ['제품 라벨', 'n'], ['파레트 라벨', 'n']], rows.map(r => `<tr><td><input type="checkbox" data-p="${r.id}" aria-label="${esc(r.name)} 고르기"></td><td class="nw">${md(r.due_date)}</td><td class="nw">${md(r.confirmed_at)}</td><td>${esc(r.company_name)}</td><td>${esc(r.center_name)}</td>
      <td class="item">${esc(r.name)}<small>${esc(r.code)}, ${esc(r.slip_no)}</small></td><td>${esc(r.stock_kind)}</td><td class="n">${num(r.good_qty)}</td><td class="n">${num(r.pallet_qty)}</td><td class="n">${pallets(r) == null ? '' : num(pallets(r), 1).replace(/(\.\d)\d+/, '$1')}</td>
      <td class="n"><input class="q" inputmode="numeric" data-g="${r.id}" aria-label="제품 라벨 장수" value="${r.good_qty}"></td><td class="n"><input class="q" inputmode="numeric" data-b="${r.id}" aria-label="파레트 라벨 장수" value="${pallets(r) == null ? (r.good_qty ? 1 : 0) : Math.ceil(pallets(r))}"></td></tr>`), '확정한 입고가 없습니다.'),
      { note: '수량은 양품만입니다. 파레트 수량 = 입고 수량 ÷ 품목의 파레트 입수, 파레트 라벨은 올림한 장수입니다. 인쇄 전에 장수를 고칠 수 있습니다.' });
    box.querySelector('[data-all]')?.addEventListener('change', e => box.querySelectorAll('[data-p]').forEach(x => { x.checked = e.target.checked; }));
    if (res.more) toast('1,000줄까지만 보입니다. 기간이나 고객사를 좁혀 주세요.', true);
  };
  const picked = () => { const list = rows.filter(r => box.querySelector(`[data-p="${r.id}"]`)?.checked); if (!list.length) toast('인쇄할 줄을 골라 주세요.', true); return list; };
  const labels = (key, print) => () => {
    const list = picked().map(r => [r, Number(box.querySelector(`[data-${key}="${r.id}"]`).value)]), sum = list.reduce((a, [, n]) => a + n, 0);
    if (!list.length) return;
    if (list.some(([, n]) => !Number.isInteger(n) || n < 0) || !sum) return toast('장수를 숫자로 적어 주세요.', true);
    if (sum > 2000) return toast(`한 번에 2,000장까지 인쇄할 수 있습니다. (지금 ${num(sum)}장)`, true);
    print(list);
  };
  acts.querySelector('[data-gl]').onclick = labels('g', productLabels);
  acts.querySelector('[data-pl]').onclick = labels('b', palletLabels);
  acts.querySelector('[data-order]').onclick = () => { const list = picked(); if (list.length) orderSheets(list); };
  acts.querySelector('[data-xlsx]').onclick = () => download(makeXlsx([['입고예정일', '확정일시', '전표', '고객사명', '센터명', '품목코드', '품목명', '재고구분', '입고수량', '불량', '파레트입수', '파레트수량'], ...rows.map(r => [r.due_date, r.confirmed_at, r.slip_no, r.company_name, r.center_name, r.code, r.name, r.stock_kind, r.good_qty, r.bad_qty, r.pallet_qty, pallets(r)?.toFixed(1)])], { sheet: '입고현황' }), `입고현황_${f.from}_${f.to}.xlsx`);
  page.querySelector('form').onsubmit = e => { e.preventDefault(); Object.assign(f, values(e.target)); run(e.submitter, load); };
  await load();
}
