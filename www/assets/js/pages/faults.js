// 정산운영 > 추가 정산 관리 > 귀책 (12-24 사용자, 2027-01-02 귀책 관리 메뉴를 합침). 당사 귀책 배차는 자동으로 보이고, 그 밖의 사고(오출고·파손·재고 차이 등)는 직접 등록
import { combo } from '../combo.js';
import { settleMonth } from '../settle-import.js';
import { api, can, esc, fail, formData, icon, md, modal, options, showErrors, today, toast, won } from '../core.js';
import { download, makeStyledXlsx } from '../xlsx.js';

export const BY = { unknown: ['확인 중', 'orange'], own: ['당사', 'violet'], partner: ['협력사', 'teal'], customer: ['고객사', 'navy'] };
const STATUS = { open: ['처리 중', 'orange'], done: ['처리 완료', 'green'], dispatch: ['배차에서 가져옴', ''] };
const f = { ym: '', tab: '', by: '', customer: '', q: '' }; // 다른 화면에 다녀와도 조건을 그대로

export const named = list => list.map(x => ({ id: x, name: x }));
export const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
/** 정산월 고르기: 다음 달부터 24달 */
export function monthOptions(cur) {
  const [y, m] = today().split('-').map(Number);
  const list = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(y, m - i, 1)).toISOString().slice(0, 7));
  return [...new Set([...list, cur])].sort().reverse().map(k => `<option value="${k}"${k === cur ? ' selected' : ''}>${ymText(k)}</option>`).join('');
}
export const money = v => v == null ? '<span class="sub">권한 없음</span>' : v ? won(v) : '<span class="sub">—</span>';
/** 숫자 칸에 쉼표 */
export function commas(el, fn = () => {}) { el.addEventListener('input', () => { const n = el.value.replace(/\D/g, ''); el.value = n && Number(n).toLocaleString('ko-KR'); fn(); }); }
export const digits = el => Number(el.value.replace(/\D/g, '')) || 0;
/** 저장 단추: 두 번 눌려도 한 번만 */
export function submit(m, fn, sel = '[data-ok]') {
  const form = m.el.querySelector('form'), ok = m.el.querySelector(sel);
  const send = async () => { if (ok.disabled) return; ok.disabled = true; try { await fn(form); } catch (e) { ok.disabled = false; showErrors(form, e); } };
  ok.onclick = send;
  form.onsubmit = e => { e.preventDefault(); send(); };
}

export async function render(page, actions) {
  const edit = can('fault.edit');
  let meta = await api('/faults/meta'), r, seq = 0;
  f.ym ||= settleMonth();
  actions.innerHTML = `<button type="button" class="btn" data-excel>${icon.down}엑셀</button>${edit ? `<button type="button" class="btn primary" data-new>${icon.plus}귀책 등록</button>` : ''}`;
  actions.querySelector('[data-excel]').onclick = excel;
  actions.querySelector('[data-new]')?.addEventListener('click', () => form());

  page.innerHTML = `<div class="filters"><div class="seg" role="group" aria-label="상태" data-tabs></div>
      <label class="field inline" data-period>발생 월<select class="inp sm" name="ym">${monthOptions(f.ym)}</select></label>
      <label class="field inline">귀책처<select class="inp sm" name="by">${options(Object.entries(BY).map(([id, [name]]) => ({ id, name })), f.by, { empty: '전체' })}</select></label>
      <label class="field inline">고객사<select class="inp sm" name="customer"></select></label>
      <label class="field inline">찾기<input type="search" class="inp sm" name="q" placeholder="내용, 사유, 번호, 협력사" value="${esc(f.q)}"></label></div><div data-body style="display:contents"></div>`;
  page.querySelectorAll('.filters [name]').forEach(el => el.addEventListener(el.type === 'search' ? 'input' : 'change', () => { f[el.name] = el.value; el.name === 'ym' ? load() : draw(); }));
  const body = page.querySelector('[data-body]');

  async function load() {
    const mine = ++seq;
    try { const got = await api('/faults', { query: { ym: f.ym } }); if (mine === seq) { r = got; draw(); } } catch (e) { fail(e); }
  }
  async function again(msg) { if (msg) toast(msg); meta = await api('/faults/meta'); await load(); }
  const hit = x => (!f.by || x.fault_by === f.by) && (!f.customer || x.customer === f.customer)
    && (!f.q || [x.detail, x.reason, x.ref_no, x.dispatch_no, x.party_name, x.center, x.action].join('|').toLowerCase().includes(f.q.trim().toLowerCase()));
  const shown = () => (f.tab === 'open' ? r.open : r.rows).filter(hit);

  function draw() {
    const names = [...new Set([...r.rows, ...r.open].map(x => x.customer))].sort();
    if (f.customer && !names.includes(f.customer)) names.push(f.customer);
    page.querySelector('[name=customer]').innerHTML = options(named(names), f.customer, { empty: '전체' });
    page.querySelector('[data-tabs]').innerHTML = [['', `${Number(f.ym.slice(5))}월 전체 ${r.rows.length}`], ['open', `처리 중 ${r.open.length}`]].map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${f.tab === k}">${l}</button>`).join('');
    page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { f.tab = b.dataset.tab; draw(); }; });
    page.querySelector('[data-period]').hidden = f.tab === 'open';
    const list = shown(), sum = k => list.some(x => x[k] == null) ? null : list.reduce((a, x) => a + x[k], 0), n = by => list.filter(x => x.fault_by === by).length;
    const kpi = (l, v, sub, cls = '') => `<div class="kpi${cls}"><span class="l">${l}</span><span class="v">${v}</span><span class="sub">${sub}</span></div>`, wonv = v => v == null ? '—' : `${won(v)}<small> 원</small>`;
    body.innerHTML = `<div class="kpis">
        ${kpi('귀책 건수', `${list.length}<small> 건</small>`, Object.entries(BY).filter(([k]) => n(k)).map(([k, [l]]) => `${l} ${n(k)}`).join(' · ') || '없음')}
        ${kpi('나간 비용', wonv(sum('dispatch_cost') == null ? null : sum('comp') + sum('cost') + sum('dispatch_cost')), `고객사 배상 ${won(sum('comp'))} · 처리 비용 ${won(sum('cost'))} · 배차 운송비 ${won(sum('dispatch_cost'))}`)}
        ${kpi('귀책처 청구', wonv(sum('recover')), '협력사 공제 또는 고객사 청구')}
        ${kpi('당사 부담', wonv(sum('burden')), '나간 비용 − 귀책처 청구', ' warn')}</div>
      <section class="card">${f.tab === 'open' ? '<div class="card-h"><span class="sub">처리가 끝나지 않은 건입니다. 날짜와 상관없이 모두 보입니다.</span></div>' : ''}${list.length ? table(list) : `<div class="empty">${f.tab === 'open' ? '처리 중인 귀책이 없습니다.' : '이 조건의 귀책이 없습니다.'}</div>`}</section>
      ${list.length > 1 ? `<div class="grid g2">${group(list, 'reason', '사유별')}${group(list, 'customer', '고객사별')}</div>` : ''}`;
    body.querySelectorAll('[data-i]').forEach(tr => { tr.onclick = () => detail(list[tr.dataset.i]); tr.onkeydown = e => { if (e.key === 'Enter') tr.onclick(); }; });
  }
  const pill = ([l, c]) => `<span class="pill ${c}">${l}</span>`;
  const sentText = x => !x.sent ? '' : x.applied === x.sent ? `<span class="sub g">${x.draft ? '정산에 넣음 (확정 전)' : '정산에 넣음'}</span>` : '<span class="sub o">정산 검증에서 처리 전</span>';
  const table = list => `<div class="scroll-x"><table class="t sup-l"><thead><tr><th>상태</th><th>발생일</th><th>고객사</th><th>업무</th><th>사유 · 내용</th><th>귀책처</th><th class="r">고객사 배상</th><th class="r">처리 비용</th><th class="r">배차 운송비</th><th class="r">귀책처 청구</th><th class="r">당사 부담</th></tr></thead><tbody>
      ${list.map((x, i) => `<tr class="click" data-i="${i}" tabindex="0"><td><span class="stack">${pill(STATUS[x.status])}${sentText(x)}</span></td><td>${md(`${x.on} 00:00:00`)}</td><td><span class="stack"><b>${esc(x.customer)}</b><span class="sub">${esc(x.center || '')}</span></span></td><td>${esc(x.work)}</td>
        <td class="wrap"><b>${esc(x.reason)}</b><div class="sub">${esc(x.detail.length > 90 ? `${x.detail.slice(0, 90)}…` : x.detail)}</div>${x.ref_no ? `<div class="sub">${esc(x.ref_no)}</div>` : ''}${x.dispatch_changed ? '<div class="sub o">배차가 당사 귀책이 아닌 것으로 바뀌어 운송비를 뺐습니다</div>' : ''}</td>
        <td><span class="stack">${pill(BY[x.fault_by])}${x.party_name ? `<span class="sub">${esc(x.party_name)}</span>` : ''}</span></td>
        ${['comp', 'cost', 'dispatch_cost', 'recover'].map(k => `<td class="r">${money(x[k])}</td>`).join('')}<td class="r"><b>${x.burden === 0 ? 0 : money(x.burden)}</b></td></tr>`).join('')}</tbody></table></div>`;
  function group(list, key, title) {
    const g = new Map();
    for (const x of list) { const t = g.get(x[key]) || { n: 0, v: 0 }; t.n++; t.v = t.v == null || x.burden == null ? null : t.v + x.burden; g.set(x[key], t); }
    return `<section class="card"><div class="card-h"><h2>${title}</h2></div><div class="scroll-x"><table class="t"><thead><tr><th>${title.slice(0, -1)}</th><th class="r">건수</th><th class="r">당사 부담</th></tr></thead><tbody>
      ${[...g].sort((a, b) => (b[1].v ?? 0) - (a[1].v ?? 0) || b[1].n - a[1].n).map(([k, t]) => `<tr><td>${esc(k)}</td><td class="r">${t.n}</td><td class="r">${t.v === 0 ? 0 : money(t.v)}</td></tr>`).join('')}</tbody></table></div></section>`;
  }

  // ───────── 한 건 보기 ─────────
  function detail(x) {
    const kv = (k, v) => v ? `<div><span class="sub">${k}</span><span>${v}</span></div>` : '', b = (k, l, c = '') => `<button type="button" class="btn${c}" data-a="${k}">${l}</button>`;
    const send = x.id && r.can_send && !x.sent && (x.comp || x.recover);
    const m = modal(`${x.customer} · ${x.reason}`, `<div class="m-kv" style="display:flex;flex-direction:column;gap:9px">
        ${kv('상태', `${pill(STATUS[x.status])} ${sentText(x)}`)}${kv('발생일', esc(x.on))}${kv('업무', esc([x.work, x.center].filter(Boolean).join(' · ')))}${kv('번호', esc(x.ref_no || ''))}${kv('내용', esc(x.detail))}
        ${kv('귀책처', pill(BY[x.fault_by]) + (x.party_name ? ` ${esc(x.party_name)}` : ''))}${kv('고객사 배상', x.comp ? `${won(x.comp)}원` : '')}${kv('처리 비용', x.cost ? `${won(x.cost)}원` : '')}
        ${kv('배차 운송비', x.dispatch_id && !x.dispatch_changed ? money(x.dispatch_cost) : '')}${kv('귀책처 청구', x.recover ? `${won(x.recover)}원` : '')}${kv('당사 부담', `<b>${x.burden === 0 ? 0 : money(x.burden)}</b>`)}
        ${kv('조치', esc(x.action || ''))}${kv('등록', esc(x.created_name || ''))}</div>
      ${x.id ? '' : '<div class="notice navy">배차에 "당사 귀책"으로 등록된 건입니다. 협력사에 청구하거나 조치를 남기려면 [처리 내용 적기]를 눌러 주세요.</div>'}`,
    { footer: `<button type="button" class="btn" data-close>닫기</button>${x.dispatch_id && can('transport.dispatch.view') ? b('dispatch', '배차 열기') : ''}${x.sent && r.can_send ? b('extras', '추가 정산 보기') : ''}${edit && x.id && !x.sent ? b('del', '삭제') : ''}${edit ? b('edit', x.id ? '고치기' : '처리 내용 적기', send ? '' : ' primary') : ''}${send ? b('send', '추가 정산으로 넘기기', ' primary') : ''}` });
    const go = { dispatch: () => { location.hash = `#/dispatch/${x.dispatch_id}`; }, extras: () => { location.hash = '#/settlement-extras'; }, edit: () => form(x), send: () => sendModal(x),
      del: async () => { if (confirm('이 귀책 건을 삭제할까요?')) { try { await api(`/faults/${x.id}`, { method: 'DELETE' }); await again('삭제했습니다.'); } catch (e) { fail(e); } } } };
    m.el.querySelectorAll('[data-a]').forEach(el => { el.onclick = () => { m.close(); go[el.dataset.a](); }; });
  }

  // ───────── 등록·고치기 ─────────
  function form(x = {}) {
    const linked = !!x.dispatch_id, lock = !!x.sent, dis = on => on ? ' disabled' : '';
    let by = x.fault_by || 'unknown', dirty = false;
    const withOld = (list, v) => v && !list.includes(v) ? [...list, v] : list, amount = v => v ? won(v) : '';
    const customers = x.customer_id && !meta.customers.some(c => c.id === x.customer_id) ? [...meta.customers, { id: x.customer_id, name: x.customer }] : meta.customers;
    const m = modal(x.id ? '귀책 고치기' : linked ? `${x.dispatch_no} 처리 내용` : '귀책 등록', `<form style="display:contents">
      ${lock ? '<div class="notice">추가 정산으로 넘긴 건이라 고객사, 귀책처, 배상·청구 금액은 고칠 수 없습니다. 추가 정산 목록에서 이 건의 줄을 지우면 고칠 수 있습니다.</div>' : ''}
      <div class="grid g3"><label class="field">발생일<input type="date" class="inp" name="occurred_on" max="${today()}" value="${esc(x.on || today())}"${dis(linked)}></label>
        <label class="field">고객사<select class="inp" name="customer_id"${dis(linked || lock)}>${options(customers, x.customer_id, { empty: '선택' })}</select></label>
        <label class="field">센터<select class="inp" name="center">${options(named(withOld(meta.centers, x.center)), x.center, { empty: '선택 안 함' })}</select></label>
        <label class="field">업무 구분<select class="inp" name="work">${options(named(meta.works), x.work, { empty: '선택' })}</select></label>
        <label class="field">귀책 사유<select class="inp" name="reason">${options(named(withOld(meta.reasons, x.reason)), x.reason, { empty: '선택' })}</select></label>
        <label class="field">주문·운송장·배차번호<input class="inp" name="ref_no" maxlength="100" value="${esc(x.ref_no || '')}"></label></div>
      <label class="field">내용<textarea class="inp" name="detail" rows="3" maxlength="1000" style="height:auto" placeholder="무슨 일이 있었는지, 품목과 수량까지 적어 주세요">${esc(x.detail || '')}</textarea></label>
      <div class="field">귀책처<div class="choice" role="group" aria-label="귀책처">${Object.entries(BY).map(([k, [l]]) => `<button type="button" data-by="${k}"${dis(lock)}>${l}</button>`).join('')}</div><input type="hidden" name="fault_by"></div>
      <label class="field" data-party>귀책 협력사<select class="inp" name="party_name"${dis(lock)}>${options(named(withOld(meta.partners, x.party_name)), x.party_name, { empty: '선택' })}</select></label>
      <div class="grid g3"><label class="field" data-comp>고객사 배상 금액 (원)<input class="inp num" name="comp_amount" inputmode="numeric" value="${amount(x.comp)}"${dis(lock)}><span class="sub">고객사 청구에서 뺄 금액</span></label>
        <label class="field">처리 비용 (원)<input class="inp num" name="cost_amount" inputmode="numeric" value="${amount(x.cost)}"><span class="sub">${linked ? '배차 운송비는 빼고 적기' : '재배송, 폐기, 인건비 등'}</span></label>
        <label class="field" data-recover><span data-recover-l></span><input class="inp num" name="recover_amount" inputmode="numeric" value="${amount(x.recover)}"${dis(lock)}><span class="sub" data-recover-s></span></label></div>
      <div data-sum></div>
      <label class="field">조치·재발 방지<textarea class="inp" name="action" rows="2" maxlength="1000" style="height:auto">${esc(x.action || '')}</textarea></label>
      <label class="ck"><input type="checkbox" name="done"${x.status === 'done' ? ' checked' : ''}> 처리 완료</label></form>`,
    { wide: true, canClose: () => !dirty || confirm('적은 내용을 저장하지 않고 닫을까요?'), footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const fm = m.el.querySelector('form'), el = fm.elements, $ = q => m.el.querySelector(q);
    fm.addEventListener('input', () => { dirty = true; });
    combo(el.customer_id, { placeholder: '고객사 이름을 적어 찾기' });
    combo(el.center, { placeholder: '센터 이름을 적어 찾기' });
    combo(el.reason, { placeholder: '고르거나 직접 적기', free: true });
    combo(el.party_name, { placeholder: '협력사 이름을 적어 찾기' });
    const sum = () => {
      const cost = linked && !x.dispatch_changed ? x.dispatch_cost : 0, out = cost == null ? null : digits(el.comp_amount) + digits(el.cost_amount) + cost - digits(el.recover_amount);
      $('[data-sum]').innerHTML = `당사 부담 <b>${out == null ? '—' : `${won(out)}원`}</b>${cost ? ` <span class="sub">배차 운송비 ${won(cost)}원 포함</span>` : ''}`;
    };
    const show = () => {
      el.fault_by.value = by;
      m.el.querySelectorAll('[data-by]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.by === by)));
      $('[data-party]').hidden = by !== 'partner';
      $('[data-comp]').hidden = by === 'customer';
      $('[data-recover]').hidden = !['partner', 'customer'].includes(by);
      $('[data-recover-l]').textContent = by === 'customer' ? '고객사 청구 금액 (원)' : '협력사 청구 금액 (원)';
      $('[data-recover-s]').textContent = by === 'customer' ? '고객사 청구에 더할 금액' : '협력사 정산에서 뺄 금액';
      if (by === 'customer') el.comp_amount.value = '';
      if (!['partner', 'customer'].includes(by)) el.recover_amount.value = '';
      sum();
    };
    m.el.querySelectorAll('[data-by]').forEach(b => { b.onclick = () => { by = b.dataset.by; dirty = true; show(); }; });
    ['comp_amount', 'cost_amount', 'recover_amount'].forEach(k => commas(el[k], sum));
    show();
    submit(m, async () => {
      const d = formData(fm);
      // 잠긴 칸도 지금 값을 함께 보냄
      const locked = { ...(linked || lock ? { occurred_on: el.occurred_on.value, customer_id: el.customer_id.value } : {}), ...(lock ? { party_name: el.party_name.value, comp_amount: el.comp_amount.value, recover_amount: el.recover_amount.value } : {}) };
      await api(x.id ? `/faults/${x.id}` : '/faults', { method: x.id ? 'PUT' : 'POST', body: { ...d, ...locked, status: d.done ? 'done' : 'open', version: x.version, dispatch_id: x.id ? null : x.dispatch_id } });
      m.close(); await again('저장했습니다.');
    });
  }

  // ───────── 추가 정산으로 넘기기 ─────────
  async function sendModal(x) {
    let S;
    try { S = await api('/settlement-extras/meta'); } catch (e) { fail(e); return; }
    const mine = x.fault_by === 'customer' ? x.recover - x.comp : -x.comp, partner = x.fault_by === 'partner' ? -x.recover : 0, plain = s => String(s).replace(/\(주\)|㈜|주식회사|\s+/g, '').toLowerCase();
    const hit = Object.entries(S.contracts).find(([k]) => plain(k) === plain(x.customer)), firms = [...new Set(Object.values(S.contracts).map(c => c.contractor))];
    const m = modal('추가 정산으로 넘기기', `<form style="display:contents"><div class="m-kv" style="display:flex;flex-direction:column;gap:9px">
        ${mine ? `<div><span class="sub">고객사</span><span>${esc(x.customer)} 청구에 <b>${mine > 0 ? '+' : ''}${won(mine)}원</b></span></div>` : ''}${partner ? `<div><span class="sub">협력사</span><span>${esc(x.party_name)} 정산에 <b>${won(partner)}원</b></span></div>` : ''}</div>
      <div class="grid g2"><label class="field">정산월<select class="inp" name="ym">${monthOptions(x.on.slice(0, 7))}</select></label>
        <label class="field">정산서의 내역<input class="inp" name="item" maxlength="50" list="ft-items" value="사고처리"><datalist id="ft-items">${S.sections.etc.items.map(n => `<option value="${esc(n)}">`).join('')}</datalist></label></div>
      ${mine ? `<label class="field">고객사에 청구하는 계약사<select class="inp" name="contractor">${options(named(firms), hit?.[1].contractor, { empty: '선택' })}</select>${hit ? '' : `<span class="sub o">${esc(x.customer)}의 계약이 없어 직접 고르셔야 합니다.</span>`}</label>` : ''}
      <label class="field">비고<input class="inp" name="note" maxlength="200" value="${esc([x.reason, x.ref_no].filter(Boolean).join(' '))}"><span class="sub">정산서에 그대로 나갑니다. 고객사와 협력사가 모두 볼 수 있습니다.</span></label></form>`,
    { footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>넘기기</button>' });
    const c = m.el.querySelector('[name=contractor]');
    if (c) combo(c, { placeholder: '계약사 이름을 적어 찾기' });
    submit(m, async fm => { await api(`/settlement-extras/fault/${x.id}`, { method: 'POST', body: formData(fm) }); m.close(); await again('추가 정산에 넘겼습니다. 정산 검증에서 기타 정산으로 처리하면 정산서에 들어갑니다.'); });
  }

  function excel() {
    const list = r ? shown() : [];
    if (!list.length) return toast('내려받을 줄이 없습니다.', true);
    const c = v => ({ v, s: 'cell' }), n = v => ({ v, s: 'num' });
    const rows = [['상태', '발생일', '고객사', '센터', '업무', '사유', '내용', '번호', '귀책처', '협력사', '고객사 배상', '처리 비용', '배차 운송비', '귀책처 청구', '당사 부담', '조치'].map(v => ({ v, s: 'head' })),
      ...list.map(x => [c(STATUS[x.status][0]), c(x.on), c(x.customer), c(x.center), c(x.work), c(x.reason), c(x.detail), c(x.ref_no), c(BY[x.fault_by][0]), c(x.party_name), n(x.comp), n(x.cost), n(x.dispatch_cost), n(x.recover), n(x.burden), c(x.action)])];
    download(makeStyledXlsx(rows, { sheet: '귀책', widths: [14, 12, 16, 16, 11, 16, 40, 18, 9, 16, 13, 13, 13, 13, 13, 30], landscape: true }), `귀책_${f.tab === 'open' ? `처리중_${today()}` : f.ym}.xlsx`);
  }
  await load();
}
