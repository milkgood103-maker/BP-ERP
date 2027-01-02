// 정산관리 > 매칭 관리 (12-23 사용자: 품목매칭·등록구분·배송구분이 매칭된 것을 확인하고 싶다)
// 고객사 전체의 연결을 한 화면에서 보고 고침. 확정한 정산의 금액은 바뀌지 않음
import { choiceText } from '../choice-text.js';
import { editWords } from '../settle-words.js';
import { api, can, esc, fail, modal, options, toast, won } from '../core.js';

const TABS = { item: '품목 매칭', delivery: '등록구분·배송구분' };
const STATES = {
  saved: ['직접 매칭', 'green', '직원이 직접 매칭했습니다'],
  auto: ['자동 매칭', 'navy', '이름이 같은 계약 항목을 자동으로 찾았습니다'],
  none: ['매칭 필요', 'orange', '계약에서 같은 항목을 찾지 못했습니다'],
  lost: ['다시 매칭 필요', 'orange', '매칭해 둔 항목이 지금 계약에 없습니다'],
  contract: ['계약 없음', 'orange', '이 고객사의 쓸 수 있는 계약에 이 카테고리가 없습니다'],
};
const todo = x => !['saved', 'auto'].includes(x.state);
const NONE = { customer: '', section: '', state: '', q: '' };
const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
let tab = 'item', find = { ...NONE };

export async function render(page) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">매칭 관리를 보려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
  let r = await api('/settlement-maps'), queue = Promise.resolve(), drawing = false;
  const edit = can('settle.edit');
  const shortName = (x, customer) => r.names[customer]?.[x] || r.short[x] || x;
  const mine = () => r.items.filter(x => x.kind === tab);
  const text = x => [x.customer, x.src, x.data.item_code, x.target, ...(x.std || [])].filter(Boolean).join(' ').toLowerCase();
  const inFilter = x => (!find.customer || x.customer === find.customer) && (!find.section || x.section === find.section) && find.q.toLowerCase().split(/\s+/).filter(Boolean).every(w => text(x).includes(w));
  const inState = (x, k) => !k || (k === 'todo' ? todo(x) : k === 'pallet' ? x.pallet?.missing : x.state === k);

  const priceText = x => x.kinds.length ? x.kinds.map(k => `<span class="sub">${esc(k.name || '일반')}</span>${prices(x, k.price)}`).join('') : prices(x, x.price) || '<span class="sub">—</span>';
  const prices = (x, list) => list.map(([name, v]) => `<span>${name ? `${esc(name)} ` : ''}<b>${v == null ? '없음' : v === 'real' ? '실비' : x.kind === 'delivery' ? `${+v.toFixed(1)}%` : `${won(v)}원`}</b></span>`).join('');
  const targetText = x => x.target ? `<b>${esc(shortName(x.target, x.customer))}</b>${x.kinds.length ? `<div class="sub">구분 ${x.kinds.map(k => esc(k.name || '일반')).join(', ')}${edit ? ` <button type="button" class="ct-link" data-words="${esc(JSON.stringify([x.customer, x.section]))}">구분 규칙</button>` : ''}</div>` : ''}` : x.state === 'auto' ? '<span class="sub">계약에 청구율이 없어 100%</span>' : '<span class="sub">—</span>';
  const stateText = x => { const [label, color, hint] = STATES[x.state]; return `<span class="stack"><span><span class="pill ${color}" title="${esc(hint)}">${label}</span></span>${x.state === 'saved' && x.by ? `<span class="sub">${esc(x.by)} ${esc(x.at.slice(0, 10))}</span>` : x.state === 'lost' ? `<span class="sub">이전 매칭: ${esc(shortName(x.saved, x.customer))}</span>` : ''}</span>`; };
  const useText = x => x.orders ? `<span class="stack"><span>${won(x.orders)}건</span><span class="sub">${ymText(x.last)}</span></span>` : '<span class="sub">최근 주문 없음</span>';
  const choicesOf = x => r.choices[`${x.customer}|${x.section}`] || [];
  const button = (x, i) => !edit || !x.src || !(choicesOf(x).length || x.saved) ? '' : `<button type="button" class="btn sm${todo(x) ? ' primary' : ''}" data-edit="${i}">${todo(x) ? '매칭하기' : '바꾸기'}</button>`;
  const raw = v => v ? esc(v) : '<span class="sub">(빈칸)</span>';
  const stdText = (x, i) => !x.std ? '<span class="sub">—</span>' : x.std[i] ? `<b>${esc(x.std[i])}</b>` : '<span class="tag o">미등록</span>';
  const itemText = x => x.data.item && x.section === 'install' ? `<span class="stack"><span>${esc(x.data.item)}</span><span class="sub">${esc([x.data.item_code, x.data.type].filter(Boolean).join(' · '))}</span></span>` : x.pallet && x.data.item_code ? `<span class="stack"><span>${esc(x.src || x.data.item_code)}</span><span class="sub">${esc(x.data.item_code)}</span></span>` : esc(x.src) || '<span class="sub">(품목 없음)</span>';

  /** 재고로 계산하는 보관비의 파렛트 적재 기준 (12-23 사용자). 정산 검증의 [보관 적재 기준]과 같은 값 */
  const PALLET = { per_plt: ['1파렛트 적재량', '개'], area: ['파렛트당 평수', '평'] };
  const palletKeys = x => !x.pallet || x.pallet.unit === '개' ? [] : x.pallet.unit === 'PLT' ? ['per_plt'] : ['per_plt', 'area'];
  const palletInput = (x, k, attr) => `<input class="inp sm" ${attr} data-k="${k}" inputmode="decimal" value="${x.pallet[k] ?? ''}" placeholder="${k === 'area' ? x.pallet.contract_area ?? '' : ''}" aria-label="${esc(x.src)} ${PALLET[k][0]}" style="width:80px;text-align:right">`;
  function palletText(x, i) {
    if (!x.pallet) return '<span class="sub">—</span>';
    const keys = palletKeys(x);
    if (!keys.length) return '<span class="sub">개수로 계산해 필요 없음</span>';
    return `<span class="stack">${keys.map(k => `<label class="sub" style="display:flex;align-items:center;gap:6px;white-space:nowrap"><span style="min-width:84px">${PALLET[k][0]}</span>${edit ? palletInput(x, k, `data-pallet="${i}"`) : `<b>${x.pallet[k] ?? (k === 'area' ? x.pallet.contract_area : null) ?? '—'}</b>`}${PALLET[k][1]}${k === 'area' && x.pallet.area == null && x.pallet.contract_area != null ? ' (계약 반영평수)' : ''}</label>`).join('')}${x.pallet.missing ? '<span><span class="tag o">적재량 필요</span></span>' : ''}${x.data.center ? '' : '<span class="sub">센터를 정하지 않아 모든 센터에 적용</span>'}</span>`;
  }
  const savePallet = (x, values) => api('/settlement-maps/pallet', { method: 'PUT', body: { customer: x.customer, center: x.data.center, item_code: x.data.item_code, item: x.data.item, per_plt: x.pallet.per_plt, area: x.pallet.area, ...values } });

  function rowHtml(x, i, pallet) {
    const from = tab === 'item' ? `<td>${esc(r.sections[x.section])}</td><td class="wrap" style="min-width:200px">${itemText(x)}</td>`
      : x.data.order_type || x.data.status || !x.src ? `<td class="wrap">${raw(x.data.order_type)}</td><td>${stdText(x, 0)}</td><td class="wrap">${raw(x.data.status)}</td><td>${stdText(x, 1)}</td>` : `<td class="wrap" colspan="4">${esc(x.src)}</td>`;
    return `<tr><td><b>${esc(x.customer)}</b></td>${from}<td class="wrap">${targetText(x)}</td><td><span class="stack">${priceText(x)}</span></td>${pallet ? `<td>${palletText(x, i)}</td>` : ''}<td>${stateText(x)}</td><td>${useText(x)}</td>${edit ? `<td>${button(x, i)}</td>` : ''}</tr>`;
  }

  function draw() {
    const all = mine(), base = all.filter(inFilter), rows = base.filter(x => inState(x, find.state)), pallet = rows.some(x => x.pallet);
    const customers = [...new Set(all.map(x => x.customer))].sort((a, b) => a.localeCompare(b, 'ko')), sections = Object.keys(r.sections).filter(k => all.some(x => x.section === k));
    const head = tab === 'item' ? ['고객사', '카테고리', '원자료의 품목명', '계약의 단가 항목', '고객사 단가'] : ['고객사', '원자료의 주문유형', '등록구분', '원자료의 주문상태', '배송구분', '계약의 청구율 항목', '고객사 청구율'];
    page.innerHTML = `<div class="seg" role="group" aria-label="매칭 종류" style="align-self:flex-start">${Object.entries(TABS).map(([k, l]) => { const list = r.items.filter(x => x.kind === k), n = list.filter(todo).length, p = list.filter(x => x.pallet?.missing).length; return `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${l}${n ? ` <span class="tag o">매칭 필요 ${won(n)}</span>` : ''}${p ? ` <span class="tag o">적재량 필요 ${won(p)}</span>` : ''}</button>`; }).join('')}</div>
      <section class="card"><div class="card-h"><h2>${TABS[tab]}</h2><span class="sub">${tab === 'item' ? '원자료의 품목이 계약의 어느 단가로 계산되는지 보여 줍니다.' : '원자료의 주문유형은 등록구분으로, 주문상태는 배송구분으로 바꾼 뒤 계약의 청구율을 찾습니다.'} ${ymText(r.since)}부터의 정산 기준</span></div>
        <form class="ps-find" data-find role="search">
          <select class="inp" name="customer" aria-label="고객사">${options(customers.map(n => ({ id: n, name: n })), find.customer, { empty: '모든 고객사' })}</select>
          ${tab === 'item' ? `<select class="inp" name="section" aria-label="카테고리">${options(sections.map(k => ({ id: k, name: r.sections[k] })), find.section, { empty: '모든 카테고리' })}</select>` : ''}
          <select class="inp" name="state" aria-label="매칭 상태">${options([['todo', '매칭 필요'], ['saved', '직접 매칭'], ['auto', '자동 매칭'], ...(all.some(x => x.pallet) ? [['pallet', '적재량 필요']] : [])].map(([id, name]) => ({ id, name: `${name} ${won(base.filter(x => inState(x, id)).length)}` })), find.state, { empty: `모든 상태 ${won(base.length)}` })}</select>
          <input class="inp" name="q" type="search" maxlength="100" value="${esc(find.q)}" placeholder="${tab === 'item' ? '품목명, 계약 항목' : '주문유형, 주문상태, 등록구분'}" aria-label="검색어">
          <button class="btn primary">검색</button>${Object.values(find).some(Boolean) ? '<button type="button" class="btn" data-reset>초기화</button>' : ''}
        </form>
        ${rows.length ? `<div class="scroll-x" style="border-top:1px solid var(--line)"><table class="t ps"><thead><tr>${[...head, ...(pallet ? ['파렛트 적재 기준'] : []), '매칭 상태', '주문건수 · 최근 정산월', ...(edit ? [''] : [])].map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((x, i) => rowHtml(x, i, pallet)).join('')}</tbody></table></div>`
          : `<div class="empty">${all.length ? '조건에 맞는 매칭이 없습니다.' : '아직 매칭할 자료가 없습니다. 정산 검증에서 정산을 만들면 여기에 나옵니다.'}</div>`}</section>`;
    page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { tab = b.dataset.tab; find = { ...NONE, customer: find.customer }; draw(); }; });
    const form = page.querySelector('[data-find]'), read = () => { find = { ...NONE, ...Object.fromEntries(new FormData(form)) }; draw(); };
    form.onsubmit = e => { e.preventDefault(); read(); };
    form.querySelectorAll('select').forEach(s => { s.onchange = read; });
    page.querySelector('[data-reset]')?.addEventListener('click', () => { find = { ...NONE }; draw(); });
    page.querySelectorAll('[data-pallet]').forEach(el => {
      el.onkeydown = e => { if (e.key === 'Enter') el.blur(); };
      el.onblur = () => { // change 는 다시 그린 칸에서 안 울릴 수 있어, 칸을 떠날 때 값이 달라졌는지 봄
        const x = rows[el.dataset.pallet], k = el.dataset.k, value = el.value.trim();
        if (drawing || value === el.defaultValue) return;
        el.defaultValue = value;
        queue = queue.then(async () => {
          try { await savePallet(x, { [k]: value }); x.pallet[k] = value; await reload(); toast('저장했습니다.'); } catch (e) { fail(e); }
        });
      };
    });
    page.querySelectorAll('[data-words]').forEach(b => { b.onclick = () => { const [customer, section] = JSON.parse(b.dataset.words); editWords(customer, section, r.sections[section], () => reload().catch(fail)); }; });
    page.querySelectorAll('[data-edit]').forEach(b => { b.onclick = () => change(rows[b.dataset.edit]); });
  }

  /** 다시 불러오되, 그 사이 다음 칸에 적고 있던 값과 자리는 그대로 둠 */
  async function reload() {
    const next = await api('/settlement-maps');
    if (!page.isConnected) return;
    const a = document.activeElement, at = a?.dataset?.pallet && page.contains(a) ? [a.dataset.pallet, a.dataset.k, a.value, a.value !== a.defaultValue] : null, count = page.querySelectorAll('tbody tr').length;
    r = next; drawing = true; draw(); drawing = false;
    if (!at || page.querySelectorAll('tbody tr').length !== count) return;
    const el = page.querySelector(`[data-pallet="${at[0]}"][data-k="${at[1]}"]`);
    if (el) { el.focus(); if (at[3]) el.value = at[2]; }
  }

  /** 이어 주기·바꾸기. 줄인 이름이 겹치면 전체 이름으로 보여 줌 */
  function change(x) {
    const rate = x.kind === 'delivery', names = choicesOf(x), n = {}, now = x.state === 'saved' ? x.target : '';
    names.forEach(k => { n[shortName(k, x.customer)] = (n[shortName(k, x.customer)] || 0) + 1; });
    const m = modal(rate ? '청구율 매칭' : x.pallet ? '보관비 매칭' : '품목 단가 매칭', `<div class="grid" style="grid-template-columns:1fr"><div class="sub">${esc(x.customer)}${rate ? '' : ` · ${esc(r.sections[x.section])}`}</div>
      <label class="field">${esc(x.src)}<select class="inp" data-k>${options(names.map(k => ({ id: k, name: choiceText(n[shortName(k, x.customer)] > 1 ? k : shortName(k, x.customer), r.choice_info?.[`${x.customer}|${x.section}`]?.[k]) })), now, { empty: '자동으로 찾기' })}</select></label>
      ${palletKeys(x).map(k => `<label class="field">${PALLET[k][0]} (${PALLET[k][1]})${palletInput(x, k, 'data-p')}</label>`).join('')}
      <span class="sub">같은 표기의 모든 주문과 다음 달 정산에 적용됩니다. ${x.drafts ? `확인 중인 정산 ${won(x.drafts)}건은 바로 다시 계산되고, ` : ''}확정한 정산의 금액은 바뀌지 않습니다.</span></div>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const ok = m.el.querySelector('[data-ok]');
    ok.onclick = async () => {
      const target = m.el.querySelector('[data-k]').value;
      const values = Object.fromEntries([...m.el.querySelectorAll('[data-p]')].map(i => [i.dataset.k, i.value.trim()]));
      const linked = target !== now || x.state === 'lost', filled = Object.keys(values).some(k => values[k] !== String(x.pallet[k] ?? ''));
      if (!linked && !filled) return m.close();
      ok.disabled = true;
      try {
        if (filled) await savePallet(x, values);
        if (linked) await api('/settlement-maps', { method: 'PUT', body: { kind: x.kind, customer: x.customer, section: x.section, src: x.src, target } });
        r = await api('/settlement-maps');
        m.close(); draw(); toast('저장했습니다.');
      } catch (e) { ok.disabled = false; fail(e); }
    };
  }
  draw();
}
