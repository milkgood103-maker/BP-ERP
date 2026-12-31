// 정산운영 > 추가 정산 관리 (12-24 사용자). 계약 단가에 없는 청구·지급·공제를 모아 정산서에 넣음
import { combo } from '../combo.js';
import { api, can, esc, fail, formData, icon, md, modal, num, options, toast, today, won } from '../core.js';
import { download, makeStyledXlsx } from '../xlsx.js';
import { commas, digits, money, monthOptions, named, submit, ymText } from './faults.js';

const ROLE = { customer: ['고객사 청구', 'navy'], partner: ['협력사 지급', 'teal'] };
const SRC = { extra: '', fault: '귀책 관리에서 넘어옴', fixed: '고정비 관리의 파레트 출고에서 넘어옴', doc: '정산서 출력에서 직접 추가' };
const f = { ym: '', tab: 'wait', role: '', q: '' };

export async function render(page, actions) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">추가 정산을 보려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
  const edit = can('settle.edit'), picked = new Set();
  let S = await api('/settlement-extras/meta'), r, seq = 0;
  f.ym ||= today().slice(0, 7);
  actions.innerHTML = `<button type="button" class="btn" data-excel>${icon.down}엑셀</button>${edit ? `<button type="button" class="btn primary" data-new>${icon.plus}추가 정산 등록</button>` : ''}`;
  actions.querySelector('[data-excel]').onclick = excel;
  actions.querySelector('[data-new]')?.addEventListener('click', () => form());
  page.innerHTML = `<div class="filters"><div class="seg" role="group" aria-label="상태" data-tabs></div>
      <label class="field inline" data-period>정산월<select class="inp sm" name="ym">${monthOptions(f.ym)}</select></label>
      <label class="field inline" data-role>구분<select class="inp sm" name="role">${options(Object.entries(ROLE).map(([id, [name]]) => ({ id, name })), f.role, { empty: '전체' })}</select></label>
      <label class="field inline">찾기<input type="search" class="inp sm" name="q" placeholder="고객사, 협력사, 내역, 비고" value="${esc(f.q)}"></label></div><div data-body style="display:contents"></div>`;
  page.querySelectorAll('.filters [name]').forEach(el => el.addEventListener(el.type === 'search' ? 'input' : 'change', () => { f[el.name] = el.value; el.name === 'ym' ? load() : draw(); }));
  const body = page.querySelector('[data-body]');

  async function load() {
    const mine = ++seq;
    try { const got = await api('/settlement-extras', { query: { ym: f.ym } }); if (mine === seq) { r = got; picked.clear(); draw(); } } catch (e) { fail(e); }
  }
  async function again(msg) { if (msg) toast(msg); S = await api('/settlement-extras/meta'); await load(); }
  const has = (...v) => !f.q || v.join('|').toLowerCase().includes(f.q.trim().toLowerCase());
  const shown = () => f.tab === 'dispatch' ? (r.dispatch || []).filter(x => has(x.customer, x.carrier, x.kind, x.note, x.dispatch_no))
    : (f.tab === 'wait' ? r.wait : r.rows).filter(x => (!f.role || x.party_role === f.role) && has(x.customer_name, x.party_name, x.item, x.note, x.memo));
  const pill = ([l, c]) => `<span class="pill ${c}">${l}</span>`;

  function draw() {
    const month = `${Number(f.ym.slice(5))}월`;
    page.querySelector('[data-tabs]').innerHTML = [['wait', `정산서에 넣기 전 ${r.wait.length}`], ['', `${month} 전체 ${r.rows.length}`], ...(r.dispatch ? [['dispatch', `${month} 배차 추가비 ${r.dispatch.length}`]] : [])]
      .map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${f.tab === k}">${l}</button>`).join('');
    page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { f.tab = b.dataset.tab; picked.clear(); draw(); }; });
    page.querySelector('[data-period]').hidden = f.tab === 'wait';
    page.querySelector('[data-role]').hidden = f.tab === 'dispatch';
    const list = shown();
    for (const id of picked) if (!list.some(x => x.id === id)) picked.delete(id); // 안 보이는 줄은 넣지 않게
    body.innerHTML = `<section class="card">${f.tab === 'dispatch' ? dispatchTable(list) : extraTable(list)}</section>`;
    body.querySelectorAll('[data-d]').forEach(tr => { tr.onclick = () => { location.hash = `#/dispatch/${tr.dataset.d}`; }; });
    body.querySelectorAll('[data-i]').forEach(tr => { tr.onclick = e => { if (!e.target.closest('.pick')) detail(list[tr.dataset.i]); }; tr.onkeydown = e => { if (e.key === 'Enter' && e.target === tr) detail(list[tr.dataset.i]); }; });
    const btn = body.querySelector('[data-apply]'), all = body.querySelector('[data-all]');
    const count = () => { if (!btn) return; btn.disabled = !picked.size; btn.textContent = picked.size ? `고른 ${picked.size}줄 정산서에 넣기` : '정산서에 넣기'; if (all) all.checked = picked.size > 0 && picked.size === list.length; };
    body.querySelectorAll('[data-pick]').forEach(c => { c.onchange = () => { c.checked ? picked.add(Number(c.dataset.pick)) : picked.delete(Number(c.dataset.pick)); count(); }; });
    if (all) all.onchange = () => { list.forEach(x => all.checked ? picked.add(x.id) : picked.delete(x.id)); body.querySelectorAll('[data-pick]').forEach(c => { c.checked = all.checked; }); count(); };
    if (btn) btn.onclick = async () => { btn.disabled = true; try { const { count: n } = await api('/settlement-extras/apply', { method: 'POST', body: { ids: [...picked] } }); await again(`${n}줄을 정산서에 넣었습니다.`); } catch (e) { fail(e); load(); } };
    count();
  }
  const sums = list => Object.entries(ROLE).map(([k, [l]]) => [l, list.filter(x => x.party_role === k)]).filter(([, a]) => a.length);
  function extraTable(list) {
    const wait = f.tab === 'wait', pick = wait && edit;
    return `<div class="card-h"><span class="sub" style="flex:1">${wait ? '등록했지만 아직 정산서에 없는 줄입니다. 모든 달이 보입니다. 넣으면 정산서 출력의 "직접 추가한 항목"에 들어갑니다.' : '정산서 출력에서 직접 추가한 항목도 함께 보입니다.'}</span>${pick && list.length ? '<button type="button" class="btn primary" data-apply>정산서에 넣기</button>' : ''}</div>
      ${!list.length ? `<div class="empty">${wait ? '정산서에 넣을 줄이 없습니다.' : '이 조건의 추가 정산이 없습니다.'}</div>` : `<div class="scroll-x"><table class="t sup-l"><thead><tr>${pick ? '<th class="pick"><input type="checkbox" data-all aria-label="모두 고르기"></th>' : ''}<th>상태</th><th>정산월</th><th>고객사</th><th>구분</th><th>항목 · 내역</th><th class="r">수량</th><th class="r">단가</th><th class="r">공급가액</th></tr></thead><tbody>
      ${list.map((x, i) => `<tr class="click" data-i="${i}" tabindex="0">${pick ? `<td class="pick"><input type="checkbox" data-pick="${x.id}" aria-label="${esc(`${x.customer_name} ${x.item}`)} 고르기"${picked.has(x.id) ? ' checked' : ''}></td>` : ''}
        <td><span class="stack"><span class="pill ${x.applied ? 'green' : 'orange'}">${x.applied ? '정산서에 넣음' : '넣기 전'}</span>${x.removed ? '<span class="sub o">정산서 출력에서 지워짐</span>' : ''}</span></td><td>${ymText(x.ym)}</td>
        <td><b>${esc(x.customer_name)}</b></td><td><span class="stack">${pill(ROLE[x.party_role])}<span class="sub">${esc(x.party_name)}</span></span></td>
        <td class="wrap"><b>${esc(x.item)}</b> <span class="sub">${esc(S.sections[x.section]?.label || '')}</span>${x.note ? `<div class="sub">${esc(x.note)}</div>` : ''}${SRC[x.src] ? `<div class="sub">${SRC[x.src]}</div>` : ''}</td>
        <td class="r">${num(x.qty)}</td><td class="r">${x.unit_price == null ? '' : won(x.unit_price)}</td><td class="r"><b${x.amount < 0 ? ' style="color:var(--orange)"' : ''}>${won(x.amount)}</b></td></tr>`).join('')}</tbody>
      <tfoot>${sums(list).map(([l, a]) => `<tr><td colspan="${pick ? 8 : 7}">${l} ${a.length}줄</td><td class="r">${won(a.reduce((s, x) => s + x.amount, 0))}</td></tr>`).join('')}</tfoot></table></div>`}`;
  }
  function dispatchTable(list) {
    const sum = k => list.some(x => x[k] == null) ? null : list.reduce((a, x) => a + x[k], 0);
    return `<div class="card-h"><span class="sub">배차에 적은 경유비·회차비·대기비 등입니다. 수송 정산에 이미 들어 있으니 여기서 다시 등록하지 마세요. 줄을 누르면 배차가 열립니다.</span></div>
      ${!list.length ? '<div class="empty">이 달의 배차 추가비가 없습니다.</div>' : `<div class="scroll-x"><table class="t"><thead><tr><th>상차일</th><th>배차번호</th><th>고객사</th><th>운영사 (1차)</th><th>항목</th><th class="r">고객사 청구</th><th class="r">협력사 지급</th></tr></thead><tbody>
      ${list.map(x => `<tr class="click" data-d="${x.dispatch_id}"><td>${md(x.load_at)}</td><td>${esc(x.dispatch_no)}</td><td>${esc(x.customer)}</td><td>${esc(x.carrier || '')}</td><td class="wrap"><b>${esc(x.kind)}</b>${[x.waypoint, x.note].filter(Boolean).map(v => `<div class="sub">${esc(v)}</div>`).join('')}</td><td class="r">${money(x.sale)}</td><td class="r">${money(x.purchase)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td colspan="5">합계 ${list.length}건</td><td class="r">${money(sum('sale'))}</td><td class="r">${money(sum('purchase'))}</td></tr></tfoot></table></div>`}`;
  }

  function detail(x) {
    const kv = (k, v) => v ? `<div><span class="sub">${k}</span><span>${v}</span></div>` : '', b = (k, l, c = '') => `<button type="button" class="btn${c}" data-a="${k}">${l}</button>`;
    const doc = `#/settlement-docs/${x.ym}/${x.party_role}/${encodeURIComponent(x.customer_name)}/${encodeURIComponent(x.party_name)}`;
    const m = modal(`${x.customer_name} · ${x.item}`, `<div class="m-kv" style="display:flex;flex-direction:column;gap:9px">${kv('정산월', ymText(x.ym))}${kv('구분', `${pill(ROLE[x.party_role])} ${esc(x.party_name)}`)}${kv('항목', esc(S.sections[x.section]?.label || ''))}
        ${kv('금액', `<b>${won(x.amount)}원</b>${x.qty == null ? '' : ` <span class="sub">${num(x.qty)} × ${won(x.unit_price)}</span>`}`)}${kv('비고', esc(x.note || ''))}${kv('내부 메모', esc(x.memo || ''))}${kv('출처', SRC[x.src])}${kv('등록', esc(x.created_name || ''))}</div>`,
    { footer: `<button type="button" class="btn" data-close>닫기</button>${x.applied ? b('doc', '정산서 보기') : ''}${edit && x.id && x.applied ? b('out', '정산서에서 빼기') : ''}${edit && x.id && !x.applied ? (x.src === 'fixed' ? '' : b('del', '삭제') + b('edit', '고치기')) + b('in', '정산서에 넣기', ' primary') : ''}` });
    const quick = async (path, opt, msg) => { try { await api(path, opt); await again(msg); } catch (e) { fail(e); load(); } };
    const go = { doc: () => { location.hash = doc; }, edit: () => form(x), in: () => quick('/settlement-extras/apply', { method: 'POST', body: { ids: [x.id] } }, '정산서에 넣었습니다.'), out: () => quick(`/settlement-extras/${x.id}/unapply`, { method: 'POST', body: {} }, '정산서에서 뺐습니다.'),
      del: () => { if (confirm('이 줄을 삭제할까요?')) quick(`/settlement-extras/${x.id}`, { method: 'DELETE' }, '삭제했습니다.'); } };
    m.el.querySelectorAll('[data-a]').forEach(el => { el.onclick = () => { m.close(); go[el.dataset.a](); }; });
  }

  function form(x = {}) {
    const fault = x.src === 'fault', withOld = (list, v) => v && !list.includes(v) ? [...list, v] : list;
    let role = x.party_role || 'customer', sign = x.amount < 0 ? 'minus' : 'plus', dirty = false;
    const m = modal(x.id ? '추가 정산 고치기' : '추가 정산 등록', `<form style="display:contents">
      ${fault ? `<div class="notice navy">귀책 관리에서 넘어온 줄이라 금액(${won(x.amount)}원)은 귀책 관리에서만 바꿉니다. 바꾸려면 이 줄을 삭제하고 귀책 건을 고친 뒤 다시 넘겨 주세요.</div>` : ''}
      <div class="field"><div class="choice" role="group" aria-label="구분">${Object.entries(ROLE).map(([k, [l]]) => `<button type="button" data-role="${k}"${fault ? ' disabled' : ''}>${l}</button>`).join('')}</div></div>
      <div class="grid g3"><label class="field">정산월<select class="inp" name="ym">${monthOptions(x.ym || (f.tab === 'wait' ? today().slice(0, 7) : f.ym))}</select></label>
        <label class="field">고객사<select class="inp" name="customer_name"${fault ? ' disabled' : ''}>${options(named(withOld(S.customers, x.customer_name)), x.customer_name, { empty: '선택' })}</select></label>
        <label class="field"><span data-party-l></span><select class="inp" name="party_name"${fault && role === 'partner' ? ' disabled' : ''}></select></label>
        <label class="field">항목<select class="inp" name="section">${Object.entries(S.sections).map(([k, s]) => `<option value="${k}"${k === (x.section || 'etc') ? ' selected' : ''}>${esc(s.label)}</option>`).join('')}</select></label>
        <label class="field" style="grid-column:span 2">내역<input class="inp" name="item" maxlength="50" list="ex-items" autocomplete="off" placeholder="고르거나 직접 적기 (예: 야간 작업비)" value="${esc(x.item || '')}"><datalist id="ex-items"></datalist></label></div>
      ${fault ? '' : `<div class="field"><div class="choice" role="group" aria-label="더하기 빼기"><button type="button" data-sign="plus">더하는 금액</button><button type="button" class="o" data-sign="minus">빼는 금액 (공제)</button></div></div>
      <div class="grid g3"><label class="field">수량<input class="inp num" name="qty" inputmode="decimal" value="${x.qty ?? 1}"></label><label class="field">단가 (원, 부가세 별도)<input class="inp num" name="unit_price" inputmode="numeric" value="${x.unit_price ? won(x.unit_price) : ''}"></label><div class="field">공급가액<div class="ct-v" data-sum></div></div></div>`}
      <label class="field">비고 (정산서에 나감)<input class="inp" name="note" maxlength="200" value="${esc(x.note || '')}"></label>
      <label class="field">내부 메모 (밖으로 나가지 않음)<input class="inp" name="memo" maxlength="500" value="${esc(x.memo || '')}"></label></form>`,
    { wide: true, canClose: () => !dirty || confirm('적은 내용을 저장하지 않고 닫을까요?'), footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const fm = m.el.querySelector('form'), el = fm.elements, $ = q => m.el.querySelector(q);
    fm.addEventListener('input', () => { dirty = true; });
    /** 고객사의 계약에 있는 업체를 먼저. 계약사는 하나뿐이라 저절로 고름 */
    const party = keep => {
      const c = S.contracts[el.customer_name.value], mine = role === 'customer' ? (c ? [c.contractor] : []) : c?.partners || [];
      const rest = (role === 'customer' ? [...new Set(Object.values(S.contracts).map(o => o.contractor))] : S.partners).filter(n => !mine.includes(n)), cur = keep ?? (role === 'customer' ? mine[0] : mine.length === 1 ? mine[0] : '');
      if (cur && ![...mine, ...rest].includes(cur)) rest.push(cur);
      const group = (l, a) => a.length ? `<optgroup label="${l}">${options(named(a), cur)}</optgroup>` : '';
      el.party_name.innerHTML = `<option value="">선택</option>${group('이 고객사의 계약', mine)}${group('그 밖', rest)}`;
      el.party_name.value = cur || '';
      $('[data-party-l]').textContent = role === 'customer' ? '계약사 (고객사에 청구하는 곳)' : '협력사';
    };
    const items = () => { $('#ex-items').innerHTML = (S.sections[el.section.value]?.items || []).map(n => `<option value="${esc(n)}">`).join(''); };
    const sum = () => { if (fault) return; const v = Math.round((Number(el.qty.value.replace(/,/g, '')) || 0) * digits(el.unit_price)); $('[data-sum]').innerHTML = `<b>${sign === 'minus' && v ? '-' : ''}${won(v)}원</b>`; };
    const press = () => { m.el.querySelectorAll('[data-role]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.role === role))); m.el.querySelectorAll('[data-sign]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.sign === sign))); sum(); };
    combo(el.customer_name, { placeholder: '고객사 이름을 적어 찾기' });
    combo(el.party_name, { placeholder: '이름을 적어 찾기', free: true });
    m.el.querySelectorAll('[data-role]').forEach(b => { b.onclick = () => { role = b.dataset.role; dirty = true; party(); press(); }; });
    m.el.querySelectorAll('[data-sign]').forEach(b => { b.onclick = () => { sign = b.dataset.sign; dirty = true; press(); }; });
    el.customer_name.addEventListener('change', () => party());
    el.section.addEventListener('change', items);
    if (!fault) { commas(el.unit_price, sum); el.qty.addEventListener('input', sum); }
    party(x.party_name); items(); press();
    submit(m, async () => {
      await api(x.id ? `/settlement-extras/${x.id}` : '/settlement-extras', { method: x.id ? 'PUT' : 'POST', body: { ...formData(fm), customer_name: el.customer_name.value, party_name: el.party_name.value, party_role: role, sign } });
      if (!x.id) f.tab = 'wait';
      m.close(); await again('저장했습니다.');
    });
  }

  function excel() {
    const list = r ? shown() : [];
    if (!list.length) return toast('내려받을 줄이 없습니다.', true);
    const h = v => ({ v, s: 'head' }), c = v => ({ v, s: 'cell' }), n = v => ({ v, s: 'num' }), dis = f.tab === 'dispatch';
    const rows = dis ? [['상차일', '배차번호', '고객사', '운영사(1차)', '항목', '경유지', '고객사 청구', '협력사 지급', '비고'].map(h), ...list.map(x => [c(String(x.load_at).slice(0, 10)), c(x.dispatch_no), c(x.customer), c(x.carrier), c(x.kind), c(x.waypoint), n(x.sale), n(x.purchase), c(x.note)])]
      : [['상태', '정산월', '고객사', '구분', '계약사·협력사', '항목', '내역', '수량', '단가', '공급가액', '비고', '내부 메모', '출처'].map(h),
        ...list.map(x => [c(x.applied ? '정산서에 넣음' : '넣기 전'), c(x.ym), c(x.customer_name), c(ROLE[x.party_role][0]), c(x.party_name), c(S.sections[x.section]?.label), c(x.item), n(x.qty), n(x.unit_price), n(x.amount), c(x.note), c(x.memo), c(SRC[x.src])])];
    download(makeStyledXlsx(rows, { sheet: dis ? '배차 추가비' : '추가 정산', widths: dis ? [12, 16, 16, 16, 12, 24, 13, 13, 24] : [14, 10, 16, 12, 18, 11, 18, 8, 12, 13, 26, 26, 22], landscape: true }), `${dis ? '배차추가비' : '추가정산'}_${f.tab === 'wait' ? `넣기전_${today()}` : f.ym}.xlsx`);
  }
  await load();
}
