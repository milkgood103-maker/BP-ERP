// 계약 단가 (12-22 사용자, 전 이름 고객사별 단가표, 12-30 바꿈): 확정된 견적의 단가를 고객사별로 조회. 같은 견적은 확정된 마지막 차수만 나옴
import { api, can, esc } from '../core.js';
import { comma } from './quotes.js';

let filter = { q: '', customer: '', section: '' };
const empty = v => v == null || v === '';
const show = (col, v) => empty(v) ? '' : col.type !== 'text' && !Number.isNaN(Number(v)) ? comma(Number(v)) + (col.type === 'pct' ? '%' : '') : String(v);

export async function render(page) {
  const { defs, items } = await api('/quotes/won');
  const customers = [...new Set(items.map(x => x.customer_name))];
  if (!customers.includes(filter.customer)) filter.customer = '';
  const opt = (v, l, on) => `<option value="${esc(v)}"${on ? ' selected' : ''}>${esc(l)}</option>`;
  page.innerHTML = `<section class="card"><div style="padding:14px 16px;display:flex;flex-wrap:wrap;gap:10px;align-items:center">
      <select class="inp" data-f="customer" aria-label="고객사" style="width:auto;min-width:160px"><option value="">모든 고객사</option>${customers.map(x => opt(x, x, x === filter.customer)).join('')}</select>
      <select class="inp" data-f="section" aria-label="항목" style="width:auto"><option value="">모든 항목</option>${defs.map(d => opt(d.key, d.label, d.key === filter.section)).join('')}</select>
      <input class="inp" data-f="q" placeholder="품목, 규격, 하차지, 제목 검색" aria-label="단가 검색" value="${esc(filter.q)}" style="flex:1 1 240px;max-width:380px">
      <span class="sub" data-count style="margin-left:auto"></span></div></section><div data-list class="stack-cards"></div>`;

  const table = (x, d) => {
    const q = filter.q.trim().toLowerCase();
    const inHead = [x.customer_name, x.contract_name, x.title, x.quote_no].join(' ').toLowerCase().includes(q);
    const rows = (x.rows[d.key] || []).filter(r => inHead || Object.values(r).join(' ').toLowerCase().includes(q));
    if (!rows.length) return '';
    const cols = d.cols.filter(c => rows.some(r => !empty(r[c.key])));
    return `<div class="qp-h">${esc(d.label)} <small>${rows.length}행</small></div><div class="scroll-x"><table class="t qp"><thead><tr>${cols.map(c => `<th>${esc(x.labels[d.key]?.[c.key] || c.label)}</th>`).join('')}</tr></thead><tbody>
      ${rows.map(r => `<tr>${cols.map(c => `<td class="${c.type === 'text' ? 'wrap' : 'p'}">${esc(show(c, r[c.key]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  };
  function draw() {
    const cards = items.filter(x => !filter.customer || x.customer_name === filter.customer).map(x => {
      const body = x.sections.filter(k => !filter.section || k === filter.section).map(k => table(x, defs.find(d => d.key === k))).join('');
      if (!body) return '';
      const go = x.contract_id ? can('contract.view') ? `<a class="btn sm" href="#/contracts/${x.contract_id}" style="text-decoration:none">계약 보기</a>` : ''
        : can('contract.edit') && can('contract.cost') ? `<a class="btn sm primary" href="#/contract-new/${x.id}" style="text-decoration:none;color:#fff">계약 등록</a>` : '';
      return `<section class="card"><div class="card-h"><h2>${esc(x.customer_name)}</h2><span class="sub">계약사 ${esc(x.contract_name)} · ${esc(x.title)} · ${esc(x.quote_date)} · ${Number(x.revision)}차</span>
        <span style="margin-left:auto;display:flex;gap:6px"><a class="btn sm" href="#/quotes/${x.id}" style="text-decoration:none">견적 보기</a>${go}</span></div>${body}</section>`;
    }).filter(Boolean);
    page.querySelector('[data-count]').textContent = `확정 견적 ${cards.length}건`;
    page.querySelector('[data-list]').innerHTML = cards.join('') || `<section class="card"><div class="empty">${items.length ? '조건에 맞는 단가가 없습니다.' : '확정된 견적이 없습니다. 견적 등록에서 상태를 "확정"으로 바꾸면 여기에 단가가 나옵니다.'}</div></section>`;
  }
  page.querySelectorAll('[data-f]').forEach(el => { el[el.tagName === 'SELECT' ? 'onchange' : 'oninput'] = () => { filter[el.dataset.f] = el.value; draw(); }; });
  draw();
}
