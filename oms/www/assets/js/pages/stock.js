// 재고 현황과 입출고 내역 (보기만)
import { api, card, esc, fail, look, mdhm, modal, num, opts, pill, run, select, signed, table, values } from '../core.js';
import { download, makeXlsx } from '../xlsx.js';

export async function render({ page, acts }) {
  const l = await look(), staff = !!l.centers.length, f = {};
  acts.innerHTML = '<button type="button" class="btn" data-xlsx>엑셀 받기</button>';
  page.innerHTML = `<form class="filter">${staff ? select('고객사', 'company_id', opts(l.companies.filter(c => c.kind === 'customer'), '', '전체')) + select('센터', 'center_id', opts(l.centers.filter(c => c.type !== 'external'), '', '전체')) : ''}<label class="field grow">품목명·품목코드·바코드<input name="q"></label><button class="btn">조회</button></form><div data-list></div>`;
  const box = page.querySelector('[data-list]');
  let rows = [];
  const load = async () => {
    const r = await api('/stocks', { query: f });
    rows = r.rows;
    box.innerHTML = card(`양품 ${num(r.sum.good)}개, 불량 ${num(r.sum.bad)}개`, table([['품목'], ...(staff ? [['고객사']] : []), ['센터'], ['재고 구분'], ['양품', 'n'], ['불량', 'n'], ['총재고', 'n']], rows.map(x => `<tr><td class="item"><button type="button" class="link" data-id="${x.item_id}">${esc(x.name)}</button><small>${esc(x.code)}</small></td>${staff ? `<td>${esc(x.company_name)}</td>` : ''}<td>${esc(x.center_name)}</td><td>${esc(x.stock_kind)}</td><td class="n">${num(x.good)}</td><td class="n${x.bad ? ' bad' : ''}">${num(x.bad)}</td><td class="n">${num(x.good + x.bad)}</td></tr>`), '재고가 없습니다. 입고를 확정하면 여기에 나옵니다.'),
      { note: `품목을 누르면 입출고 내역이 나옵니다.${Number(r.sum.n) > rows.length ? ` ${num(r.sum.n)}줄 가운데 ${num(rows.length)}줄만 보입니다.` : ''}` });
    box.querySelectorAll('[data-id]').forEach(b => { b.onclick = () => moves(b.dataset.id).catch(fail); });
  };
  const moves = async id => {
    const r = await api('/stocks/moves', { query: { item_id: id, center_id: f.center_id } });
    modal(`${r.item.name} 입출고 내역`, table([['일시'], ['구분'], ['센터'], ['재고 구분'], ['양품', 'n'], ['불량', 'n'], ['남은 양품', 'n'], ['남은 불량', 'n'], ['근거'], ...(staff ? [['담당']] : [])], r.rows.map(m => `<tr><td class="nw">${esc(mdhm(m.created_at))}</td><td>${pill(m.reason_label, m.reason === 'inbound' ? 'teal' : 'orange')}</td><td>${esc(m.center_name)}</td><td>${esc(m.stock_kind)}</td><td class="n">${signed(m.good)}</td><td class="n">${signed(m.bad)}</td><td class="n">${num(m.good_after)}</td><td class="n">${num(m.bad_after)}</td><td class="nw">${esc(m.ref_no)}</td>${staff ? `<td>${esc(m.user_name)}</td>` : ''}</tr>`)), { wide: true });
  };
  acts.querySelector('[data-xlsx]').onclick = () => download(makeXlsx([['고객사', '품목코드', '품목명', '센터', '재고구분', '양품', '불량', '총재고'], ...rows.map(x => [x.company_name, x.code, x.name, x.center_name, x.stock_kind, x.good, x.bad, x.good + x.bad])], { sheet: '재고' }), '재고현황.xlsx');
  page.querySelector('form').onsubmit = e => { e.preventDefault(); Object.assign(f, values(e.target)); run(e.submitter, load); };
  await load();
}
