// 외부 인력비 (12-23 사용자): 센터마다 매출 발생 여부·고객사·단가 설정 → 출퇴근 기록으로 매출·매입 → 확정. 계산은 모두 서버(Modules/Outsource/LaborCalc.php)
import { api, esc, fail, icon, modal, nameOptions, options, toast, today, won } from '../core.js';
import { comma, liveComma } from './quotes.js';
import { once } from '../payslip.js';

const TABS = [['month', '월 정산'], ['rules', '설정']];
const PRICES = [['sell', '청구 단가'], ['sell_ot', '청구 연장 1시간'], ['buy', '지급 단가'], ['buy_ot', '지급 연장 1시간']];
const n = v => Number(v || 0).toLocaleString('ko-KR', { maximumFractionDigits: 2 });
const ymText = s => `${s.slice(0, 4)}년 ${Number(s.slice(5))}월`;
const place = x => x.center + (x.job ? ` · ${x.job}` : '');
const list = o => Object.entries(o).map(([id, name]) => ({ id, name }));
const signed = v => `<b${v < 0 ? ' class="sub o"' : ''}>${won(v)}</b>`;

export async function render(page, actions, [tab = 'month', month]) {
  const set = await api('/labor/rules');
  const ym = /^\d{4}-\d\d$/.test(month || '') ? month : today().slice(0, 7);
  const go = (t = tab, m = ym) => { const h = `#/labor/${t}/${m}`; if (location.hash === h) render(page, actions, [t, m]).catch(fail); else location.hash = h; };
  page.innerHTML = `<div class="filters"><div class="seg" role="group" aria-label="외부 인력비 메뉴">${TABS.map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}</div>
    ${tab === 'month' ? `<input class="inp sm" type="month" name="ym" value="${ym}" aria-label="정산월" style="width:160px">` : ''}</div><div data-body style="display:flex;flex-direction:column;gap:16px;min-width:0"></div>`;
  page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => go(b.dataset.tab); });
  page.querySelector('[name=ym]')?.addEventListener('change', e => e.target.value && go(tab, e.target.value));
  await (tab === 'rules' ? rules : monthly)(page.querySelector('[data-body]'), actions, set, ym, go);
}

/* ---------- 월 정산 ---------- */
async function monthly(box, actions, set, ym, go) {
  let r = await api('/labor/month', { query: { ym } });
  draw();

  function draw() {
    const done = !!r.confirmed_at, T = r.total, warn = r.rows.filter(x => x.warn.length), left = T.buy - r.paid.total;
    actions.innerHTML = done ? '<button type="button" class="btn warn" data-release>확정 풀기</button>' : `<button type="button" class="btn primary" data-confirm${r.open || !r.rows.length ? ' disabled' : ''}${r.open ? ' title="달이 끝난 뒤 확정할 수 있습니다"' : ''}>확정</button>`;
    const pay = (p = {}) => `<tr data-pay><td><input class="inp sm" type="date" data-k="paid_on" value="${esc(p.paid_on || '')}" aria-label="지급일" style="width:140px"></td><td><input class="inp sm" data-k="payee" value="${esc(p.payee || '')}" maxlength="100" aria-label="받은 곳" style="width:150px"></td><td><input class="inp sm num" data-k="amount" data-won value="${comma(p.amount)}" inputmode="numeric" aria-label="지급액" style="width:130px"></td><td><select class="inp sm" data-k="proof" aria-label="증빙" style="width:140px">${options(list(set.proofs), p.proof, { empty: '고르기' })}</select></td><td><input class="inp sm" data-k="memo" value="${esc(p.memo || '')}" maxlength="200" aria-label="메모" style="min-width:180px;width:100%"></td><td><button type="button" class="btn sm" data-del aria-label="이 지급 지우기">×</button></td></tr>`;
    box.innerHTML = `
      ${done ? `<div class="notice navy">${icon.shield}<div>${esc(r.confirmed_at)}에 확정했습니다. 설정이나 근태가 바뀌어도 매출·매입은 그대로입니다. 지급 내역은 계속 적을 수 있습니다.</div></div>` : ''}
      ${!r.from_ym ? `<div class="notice">${icon.shield}<div>${ymText(ym)}에 적용할 설정이 없습니다. <a href="#/labor/rules/${ym}">[설정]</a>에서 센터와 단가를 먼저 저장해 주세요.</div></div>` : ''}
      ${r.others.length && !done ? `<div class="notice">${icon.shield}<div><b>이 센터에서 일했지만 외부 인력으로 넣지 않은 이름 ${r.others.length}명</b><div>우리 직원이 섞여 있을 수 있으니 외부 인력만 골라 넣어 주세요.</div><button type="button" class="btn sm" data-add style="margin-top:8px">골라서 넣기</button></div></div>` : ''}
      ${r.lost.length ? `<div class="notice">${icon.shield}<div><b>설정에 없는 센터에서 일해 금액에서 빠진 기록</b>${r.lost.map(x => `<div>${esc(x.name)}: ${esc(x.center || '센터 없음')} ${x.days}일</div>`).join('')}</div></div>` : ''}
      ${r.from_ym ? `<div class="kpis" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr))">
        <div class="kpi"><span class="l">매출</span><span class="v">${won(T.sell)}<small>원</small></span><span class="sub">부가세 별도</span></div>
        <div class="kpi"><span class="l">매입</span><span class="v">${won(T.buy)}<small>원</small></span><span class="sub">부가세 별도</span></div>
        <div class="kpi dark"><span class="l">손익</span><span class="v">${won(T.gain)}<small>원</small></span><span class="sub">매출 − 매입</span></div>
        <div class="kpi"><span class="l">실제 지급</span><span class="v">${won(r.paid.total)}<small>원</small></span><span class="sub">${left ? `매입보다 ${won(Math.abs(left))}원 ${left > 0 ? '적음' : '많음'}` : '매입과 같음'}</span></div>
        <div class="kpi${r.paid.none ? ' warn' : ''}"><span class="l">증빙 없는 지급</span><span class="v">${won(r.paid.none)}<small>원</small></span></div></div>
      <section class="card"><div class="card-h"><h2>센터별 손익</h2><span class="sub">${ymText(r.from_ym)}부터 쓰는 설정</span></div><div class="scroll-x"><table class="t"><thead><tr><th>센터</th><th>고객사</th><th>인력을 보낸 곳</th><th class="r">인원</th><th class="r">일수</th><th class="r">매출</th><th class="r">매입</th><th class="r">손익</th></tr></thead><tbody>
        ${r.centers.map(c => `<tr><td><b>${esc(place(c))}</b></td><td>${c.sale ? esc(c.customer) : '<span class="sub">매입만</span>'}</td><td>${esc(c.supplier || '—')}</td><td class="r">${c.count}</td><td class="r">${n(c.days)}</td><td class="r">${c.sale ? won(c.sum.sell) : '—'}</td><td class="r">${won(c.sum.buy)}</td><td class="r">${signed(c.sum.gain)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      ${r.rows.length ? `<section class="card"><div class="card-h"><h2>사람별</h2><span class="sub">확인 필요 ${warn.length}줄</span>${done ? '' : '<button type="button" class="btn sm primary" data-save disabled>고친 일수 저장</button>'}</div><form data-f><div class="scroll-x"><table class="t os-list"><thead><tr><th>이름</th><th>센터</th><th class="r">일수</th><th class="r">시간<br><span class="sub">연장 빼고</span></th><th class="r">연장<br><span class="sub">시간</span></th><th class="r">매출</th><th class="r">매입</th><th class="r">손익</th><th>확인할 것</th></tr></thead><tbody>
        ${r.rows.map(x => `<tr data-id="${esc(x.id)}"><td><b>${esc(x.name)}</b></td><td>${esc(place(x))}</td>${[['days', '일수'], ['hours', '시간'], ['ot', '연장']].map(([k, l]) => `<td class="r">${done || (k === 'days' && x.unit === 'hour') || (k === 'hours' && x.unit === 'day') ? n(x.qty[k]) : `<input class="inp sm num" data-q="${k}" value="${esc(r.edits[x.id]?.[k] ?? '')}" placeholder="${n(x.auto[k])}" inputmode="decimal" aria-label="${esc(x.name)} ${l}" style="width:62px">`}</td>`).join('')}<td class="r">${x.sale ? won(x.sell) : '—'}</td><td class="r">${won(x.buy)}</td><td class="r">${signed(x.gain)}</td><td class="wrap" style="min-width:260px">${x.warn.map(t => `<div class="sub o">${esc(t)}</div>`).join('') || '<span class="sub">없음</span>'}</td></tr>`).join('')}
        </tbody></table></div>${done ? '' : '<div class="card-b"><span class="sub">칸을 비우면 흐린 숫자(출퇴근 기록)로 계산합니다. 연장은 설문 요청사항에 적은 것만 하루 30분 단위로 셉니다.</span></div>'}</form></section>`
      : r.from_ym ? '<section class="card"><div class="empty">이 달에 계산할 외부 인력이 없습니다. 위의 [골라서 넣기]나 [설정]에서 이름을 넣어 주세요.</div></section>' : ''}
      ${r.from_ym ? `<section class="card"><div class="card-h"><h2>실제 지급 내역</h2><button type="button" class="btn sm" data-more>${icon.plus}지급 추가</button><button type="button" class="btn sm primary" data-pays>지급 내역 저장</button></div><div class="scroll-x"><table class="t"><thead><tr><th>지급일</th><th>받은 곳</th><th>지급액</th><th>증빙</th><th>메모</th><th></th></tr></thead><tbody data-paylist>${r.pays.map(pay).join('')}</tbody></table></div><div class="card-b"><span class="sub">실제로 준 금액을 그대로 적어 주세요. 이 화면은 돈을 이체하거나 신고하지 않습니다.</span></div></section>` : ''}`;

    const $ = q => box.querySelector(q), A = q => actions.querySelector(q);
    let dirty = false;
    once(A('[data-release]') || {}, async () => { if (confirm(`${ymText(ym)} 확정을 풀까요?`)) { r = await api('/labor/release', { method: 'POST', body: { ym } }); draw(); } });
    if (A('[data-confirm]')) {
      A('[data-confirm]').onclick = () => {
        if (dirty) return toast('고친 일수를 먼저 저장해 주세요.', true);
        const m = modal('외부 인력비 확정', `<div>${ymText(ym)} 매출 <b>${won(T.sell)}원</b>, 매입 <b>${won(T.buy)}원</b>을 확정합니다.</div>${warn.length || r.others.length ? `<div class="notice">${icon.shield}<div><b>확인할 것이 남아 있습니다.</b>${r.others.length ? `<div>외부 인력으로 넣지 않은 이름 ${r.others.length}명</div>` : ''}${warn.map(x => `<div>${esc(x.name)}: ${esc(x.warn.join(', '))}</div>`).join('')}</div></div>` : ''}`,
          { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>확정</button>' });
        once(m.el.querySelector('[data-ok]'), async () => { r = await api('/labor/confirm', { method: 'POST', body: { ym, sell: T.sell, buy: T.buy } }); m.close(); draw(); toast('확정했습니다.'); });
      };
    }
    $('[data-add]')?.addEventListener('click', () => {
      const m = modal('외부 인력 고르기', `<div class="scroll-x"><table class="t"><thead><tr><th></th><th>이름</th><th>센터</th><th>설문의 소속</th><th class="r">일수</th></tr></thead><tbody>${r.others.map((x, i) => `<tr><td><input type="checkbox" data-i="${i}" id="lb${i}"></td><td><label for="lb${i}"><b>${esc(x.name)}</b></label></td><td>${esc(x.center)}</td><td>${esc(x.company || '없음')}</td><td class="r">${x.days}</td></tr>`).join('')}</tbody></table></div>`,
        { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>넣기</button>' });
      once(m.el.querySelector('[data-ok]'), async () => {
        const names = [...m.el.querySelectorAll('[data-i]:checked')].map(i => r.others[i.dataset.i].name);
        if (!names.length) throw new Error('이름을 골라 주세요.');
        const v = set.items.find(x => x.from_ym === r.from_ym);
        await api('/labor/rules', { method: 'PUT', body: { from_ym: v.from_ym, rules: v.data.rules, people: [...v.data.people, ...names] } });
        m.close(); toast(`${names.length}명을 넣었습니다.`); go();
      });
    });
    const form = $('[data-f]'), save = $('[data-save]');
    if (form) {
      form.oninput = () => { dirty = true; if (save) save.disabled = false; };
      const store = async () => {
        const qty = {};
        form.querySelectorAll('[data-id]').forEach(tr => tr.querySelectorAll('[data-q]').forEach(i => { if (i.value.trim() !== '') (qty[tr.dataset.id] ??= {})[i.dataset.q] = i.value; }));
        r = await api('/labor/month', { method: 'PUT', body: { ym, qty } });
        draw(); toast('저장하고 다시 계산했습니다.');
      };
      form.onsubmit = e => { e.preventDefault(); if (save) store().catch(fail); };
      if (save) save.onclick = () => store().catch(fail);
    }
    const pays = $('[data-paylist]');
    if (!pays) return;
    pays.addEventListener('input', e => { if (e.target.matches('[data-won]') && !e.isComposing) liveComma(e.target); });
    pays.addEventListener('click', e => { if (e.target.closest('[data-del]')) e.target.closest('tr').remove(); });
    $('[data-more]').onclick = () => { pays.insertAdjacentHTML('beforeend', pay({ payee: r.centers.find(c => c.supplier)?.supplier })); pays.lastElementChild.querySelector('input').focus(); };
    once($('[data-pays]'), async () => {
      if (dirty) throw new Error('고친 일수를 먼저 저장해 주세요.');
      const rows = [...pays.querySelectorAll('[data-pay]')].map(tr => Object.fromEntries([...tr.querySelectorAll('[data-k]')].map(i => [i.dataset.k, i.value])));
      if (rows.some(p => !p.amount.trim())) throw new Error('지급액이 빈 줄이 있습니다.');
      r = await api('/labor/pays', { method: 'PUT', body: { ym, pays: rows } });
      draw(); toast('지급 내역을 저장했습니다.');
    });
  }
}

/* ---------- 설정 ---------- */
async function rules(box, actions, set, ym, go) {
  let cur = set.items.find(x => x.from_ym <= ym) || set.items.at(-1);
  if (!cur) {
    // 처음 값 (12-23 사용자): 백암센터는 로지스올홈케어에 청구, 원삼센터는 매입만
    const customer = set.customers.find(x => x.replace(/\s/g, '').includes('로지스올홈케어')) || '로지스올홈케어';
    cur = { from_ym: ym, fresh: true, data: { rules: [{ center: '백암센터', sale: 1, customer, unit: 'day' }, { center: '원삼센터', sale: 0, unit: 'day' }], people: [] } };
  }
  const rule = (x = {}) => `<tr data-r><td><select class="inp sm" data-k="center" aria-label="센터" style="width:115px">${nameOptions(set.centers, x.center, '고르기')}</select></td><td><select class="inp sm" data-k="job" aria-label="업무" style="width:120px">${nameOptions(set.jobs, x.job, '모든 업무')}</select></td>
    <td><select class="inp sm" data-k="sale" aria-label="발생" style="width:120px">${options([{ id: 1, name: '매출·매입' }, { id: 0, name: '매입만' }], x.sale ?? 0)}</select></td><td><select class="inp sm" data-k="customer" data-sell aria-label="고객사" style="width:140px">${nameOptions(set.customers, x.customer, '고르기')}</select></td>
    <td><input class="inp sm" data-k="supplier" value="${esc(x.supplier || '')}" maxlength="100" aria-label="인력을 보낸 곳" style="width:100px"></td><td><select class="inp sm" data-k="unit" aria-label="단가 기준" style="width:90px">${options(list(set.units), x.unit || 'day')}</select></td>
    ${PRICES.map(([k, l]) => `<td><input class="inp sm num" data-k="${k}" data-won${k.startsWith('sell') ? ' data-sell' : ''} value="${comma(x[k] || '')}" placeholder="0" inputmode="numeric" aria-label="${l}" style="width:84px"></td>`).join('')}<td><button type="button" class="btn sm" data-del aria-label="이 센터 지우기">×</button></td></tr>`;
  actions.innerHTML = `<button type="button" class="btn" data-next${cur.fresh ? ' disabled' : ''}>새 적용월로 저장</button><button type="button" class="btn primary" data-save>저장</button>`;
  box.innerHTML = `<form data-f style="display:flex;flex-direction:column;gap:16px"><section class="card"><div class="card-h"><h2>센터별 매출·매입</h2><span class="sub">금액은 부가세 별도</span><button type="button" class="btn sm" data-more>${icon.plus}센터 추가</button></div>
      <div class="card-b" style="padding-bottom:14px"><div class="filters">${cur.fresh ? `<label class="field">적용 시작월<input class="inp sm" type="month" name="from_ym" value="${cur.from_ym}"></label>` : `<label class="field">저장한 설정<select class="inp sm" data-v style="width:190px">${options(set.items.map(x => ({ id: x.from_ym, name: `${ymText(x.from_ym)}부터` })), cur.from_ym)}</select></label>`}</div></div>
      <div class="scroll-x"><table class="t"><thead><tr><th>센터</th><th>업무</th><th>발생</th><th>고객사</th><th>인력을 보낸 곳</th><th>기준</th>${PRICES.map(([, l]) => `<th>${l}</th>`).join('')}<th></th></tr></thead><tbody data-rules>${cur.data.rules.map(rule).join('') || rule()}</tbody></table></div>
      <div class="card-b"><span class="sub">매입만 발생하는 센터는 청구 칸이 잠깁니다. 같은 센터에서 업무마다 단가가 다르면 줄을 나눠 업무를 골라 주세요.</span></div></section>
    <section class="card"><div class="card-h"><h2>외부 인력 이름</h2><span class="sub">여기 적은 사람만 계산합니다</span></div><div class="card-b"><textarea class="inp" name="people" rows="8" aria-label="외부 인력 이름" placeholder="한 줄에 한 명, 출퇴근 설문과 같게">${esc(cur.data.people.join('\n'))}</textarea><span class="sub">직접 적지 않고 [월 정산]의 [골라서 넣기]에서 출퇴근한 이름을 골라도 됩니다. 그만둔 사람도 지우지 말고 두세요.</span></div></section></form>`;
  const $ = q => box.querySelector(q), form = $('[data-f]'), A = q => actions.querySelector(q);
  const lock = () => form.querySelectorAll('[data-r]').forEach(tr => { const on = tr.querySelector('[data-k=sale]').value === '1'; tr.querySelectorAll('[data-sell]').forEach(i => { i.disabled = !on; }); });
  lock();
  form.onsubmit = e => e.preventDefault();
  form.addEventListener('input', e => { if (e.target.matches('[data-won]') && !e.isComposing) liveComma(e.target); if (e.target.matches('[data-k=sale]')) lock(); });
  form.addEventListener('click', e => { if (e.target.closest('[data-del]')) e.target.closest('tr').remove(); });
  $('[data-more]').onclick = () => { $('[data-rules]').insertAdjacentHTML('beforeend', rule()); lock(); };
  $('[data-v]')?.addEventListener('change', e => go('rules', e.target.value));
  const save = async from => {
    if (!from) throw new Error('적용 시작월을 골라 주세요.');
    const rows = [...form.querySelectorAll('[data-r]')].map(tr => Object.fromEntries([...tr.querySelectorAll('[data-k]')].map(i => [i.dataset.k, i.value])));
    if (rows.some(x => !x.center)) throw new Error('센터를 고르지 않은 줄이 있습니다.');
    await api('/labor/rules', { method: 'PUT', body: { from_ym: from, rules: rows.map(x => ({ ...x, sale: x.sale === '1' })), people: form.people.value.split('\n') } });
    toast(`${ymText(from)}부터 쓰는 설정을 저장했습니다.`); go('rules', from);
  };
  once(A('[data-save]'), () => save(cur.fresh ? form.from_ym.value : cur.from_ym));
  A('[data-next]').onclick = () => {
    const m = modal('새 적용월로 저장', '<label class="field">적용 시작월<input class="inp" type="month" name="ym"></label><span class="sub">지금 화면의 설정을 이 달부터 씁니다. 그 전 달은 예전 설정 그대로입니다.</span>', { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const i = m.el.querySelector('[name=ym]');
    once(m.el.querySelector('[data-ok]'), async () => {
      if (set.items.some(x => x.from_ym === i.value) && !confirm(`${ymText(i.value)} 설정이 이미 있습니다. 바꿀까요?`)) return;
      await save(i.value); m.close();
    });
  };
}
