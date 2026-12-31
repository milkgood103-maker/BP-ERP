// 지출 관리 (12-29): 임대료·통신비처럼 다른 메뉴에 없는 비용. 손익 관리에 저절로 들어감
import { api, esc, fail, formData, icon, modal, showErrors, toast, today, won } from '../core.js';
import { liveComma } from './quotes.js';

const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
let ym = '';

export async function render(page, actions) {
  ym ||= today().slice(0, 7);
  const r = await api('/expenses', { query: { ym } });
  actions.innerHTML = `<input type="month" class="inp" data-ym value="${ym}" aria-label="달" style="width:160px">${r.can_edit ? `<button type="button" class="btn primary" data-new>${icon.plus}지출 등록</button>` : ''}`;
  const again = msg => render(page, actions).then(() => msg && toast(msg));
  actions.querySelector('[data-ym]').onchange = e => { if (e.target.value) { ym = e.target.value; again().catch(fail); } };
  actions.querySelector('[data-new]')?.addEventListener('click', () => edit(null));
  const sum = f => r.items.filter(f).reduce((a, x) => a + x.amount, 0);
  page.innerHTML = `<section class="kpis"><div class="kpi dark"><span class="l">${ymText(ym)} 지출</span><span class="v">${won(sum(() => true))}<small> 원</small></span><span class="sub">부가세 뺀 금액</span></div>
    <div class="kpi"><span class="l">매달 나가는 것</span><span class="v">${won(sum(x => x.monthly))}<small> 원</small></span></div><div class="kpi"><span class="l">이 달만</span><span class="v">${won(sum(x => !x.monthly))}<small> 원</small></span></div>
    <div class="kpi"><span class="l">회사 공통</span><span class="v">${won(sum(x => !x.center && !x.customer_name))}<small> 원</small></span><span class="sub">센터도 고객사도 안 정한 것</span></div></section>
    <section class="card"><div class="card-h"><h2>지출 목록</h2><span class="sub">급여·도급비·임시직·비품·고정비·정산 매입은 각 메뉴에서 손익으로 가므로 여기 적지 마세요</span></div>
    ${r.items.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>구분</th><th>내용</th><th>센터</th><th>고객사</th><th>기간</th><th class="r">한 달 금액</th></tr></thead><tbody>${r.items.map((x, i) => `<tr${r.can_edit ? ` class="click" data-i="${i}"` : ''}><td>${esc(x.category)}</td><td><b>${esc(x.item)}</b>${x.memo ? `<div class="sub">${esc(x.memo)}</div>` : ''}</td><td>${esc(x.center || '회사 공통')}</td><td>${esc(x.customer_name || '')}</td><td>${x.monthly ? `${esc(x.from_ym)}부터 ${x.to_ym ? `${esc(x.to_ym)}까지` : '매달'}` : '이 달만'}</td><td class="r"><b>${won(x.amount)}</b></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">이 달에 적은 지출이 없습니다.</div>'}</section>`;
  if (r.can_edit) page.querySelectorAll('[data-i]').forEach(t => { t.onclick = () => edit(r.items[t.dataset.i]); });

  function edit(x) {
    const v = x || { from_ym: ym, monthly: true, category: r.categories[0] }, pick = (list, val, empty) => `<option value="">${empty}</option>${[...new Set([...list, ...(val ? [val] : [])])].map(o => `<option${o === val ? ' selected' : ''}>${esc(o)}</option>`).join('')}`;
    const m = modal(x ? '지출 고치기' : '지출 등록', `<form style="display:flex;flex-direction:column;gap:14px"><div class="grid g2"><label class="field">구분<input class="inp" name="category" list="ex-cat" maxlength="30" value="${esc(v.category)}"><datalist id="ex-cat">${r.categories.map(c => `<option value="${esc(c)}">`).join('')}</datalist></label><label class="field">내용<input class="inp" name="item" maxlength="100" value="${esc(v.item || '')}" placeholder="예: 창고 임대료"></label>
      <label class="field">한 달 금액 (부가세 뺀 금액)<input class="inp num" name="amount" inputmode="numeric" value="${v.amount ? won(v.amount) : ''}"></label><label class="field">센터<select class="inp" name="center">${pick(r.centers, v.center, '회사 공통')}</select></label>
      <label class="field">한 고객사 때문이면<select class="inp" name="customer_name">${pick(r.customers, v.customer_name, '정하지 않음')}</select></label><label class="ck" style="align-self:end"><input type="checkbox" name="monthly"${v.monthly ? ' checked' : ''}> 매달 나감</label>
      <label class="field"><span data-l></span><input type="month" class="inp" name="from_ym" value="${esc(v.from_ym)}"></label><label class="field" data-end>끝월 (비우면 계속)<input type="month" class="inp" name="to_ym" value="${esc(v.monthly ? v.to_ym || '' : '')}"></label></div>
      <label class="field">메모<input class="inp" name="memo" maxlength="300" value="${esc(v.memo || '')}"></label>${x?.monthly && ym > x.from_ym ? `<label class="ck"><input type="checkbox" name="only" checked> ${ymText(ym)}부터만 바꾸기 (앞 달 손익은 그대로)</label>` : ''}</form>`,
    { footer: `${x ? '<button type="button" class="btn" data-del style="margin-right:auto">삭제</button>' : ''}<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>저장</button>` });
    const f = m.el.querySelector('form'), ok = m.el.querySelector('[data-ok]'), show = () => { f.querySelector('[data-end]').hidden = !f.elements.monthly.checked; f.querySelector('[data-l]').textContent = f.elements.monthly.checked ? '시작월' : '나간 달'; };
    f.elements.monthly.onchange = show; show();
    f.elements.amount.oninput = e => liveComma(e.target);
    const go = async () => {
      if (ok.disabled) return;
      ok.disabled = true;
      const b = formData(f);
      if (b.only) b.since = ym;
      try { await api(x ? `/expenses/${x.id}` : '/expenses', { method: x ? 'PUT' : 'POST', body: b }); m.close(); await again('저장했습니다.'); } catch (e) { ok.disabled = false; showErrors(f, e); }
    };
    ok.onclick = go; f.onsubmit = e => { e.preventDefault(); go(); };
    m.el.querySelector('[data-del]')?.addEventListener('click', async () => {
      if (!confirm(x.monthly ? '모든 달에서 이 지출을 지울까요? 이제 안 나가는 것이면 지우지 말고 끝월을 적어 주세요.' : '이 지출을 지울까요?')) return;
      try { await api(`/expenses/${x.id}`, { method: 'DELETE' }); m.close(); await again('지웠습니다.'); } catch (e) { fail(e); }
    });
  }
}
