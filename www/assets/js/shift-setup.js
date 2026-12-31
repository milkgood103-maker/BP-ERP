// 근태 관리 > 근무조 설정: 앱에 나올 근무조를 센터 안의 구분마다 등록 (12-28 사용자, 센터 전체는 12-31에 없앰)
// 직원 등록 > 근무조 관리도 같은 창. 근무조마다 정원(TO)과 적용일자, 고른 직원을 한 근무조로 지정 (12-31 사용자)
import { api, esc, fail, icon, modal, pad, toast, today } from './core.js';

const show = s => s.replace('~', ' ~ ');
const uniq = list => [...new Set(list)].sort();
const text = h => [h[1], h[2]].map(m => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`).join('~');
/** 직원의 근무시간 기록에서 그날 쓰는 것 {text, shift: 지정 근무조인지, from}. 없으면 null */
export function assignedOn(list, date = today()) {
  const x = (list || []).filter(h => h[0] <= date).at(-1);
  return x?.[1] == null ? null : { text: text(x), shift: !!x[3], from: x[0] };
}
/** 목록에 보일 글: 지금 근무조와 앞으로 바뀔 것 */
export function assignedText(list, id, r) {
  const kind = r.kinds[id], own = uniq(r.shifts.filter(x => x.kind === kind).map(x => x.shift)); // 구분의 근무조
  const now = assignedOn(list), next = (list || []).find(h => h[0] > today());
  return `${kind ? `<div class="sub">${esc(r.labels[kind])}</div>` : ''}${now ? `<b>${esc(show(now.text))}</b><div class="sub">${esc(now.from)}부터${now.shift ? '' : ' · 정해진 근무시간'}</div>` : own.length === 1 ? `<b>${esc(show(own[0]))}</b>` : `<span class="sub${own.length ? '' : ' o'}">${own.length ? `${own.length}개 가운데 고름` : kind ? '근무조 없음' : '구분을 정해 주세요'}</span>`}${next ? `<div class="sub o">${esc(next[0])}부터 ${next[1] == null ? '구분의 근무조대로' : esc(show(text(next)))}</div>` : ''}`;
}

/** 고른 직원들의 구분과 근무조 지정. people: [{id, name}], r: GET /attendance/assign */
export function assignModal(people, r, done) {
  const one = people.length === 1, id = people[0].id, list = one ? r.items[id] || [] : [], now = assignedOn(list), kind = r.kinds[id], picked = r.picked[id];
  const keep = '<option value="-">그대로 두기</option>', auto = one && !picked ? ` (지금 ${kind ? r.labels[kind] : '알 수 없음'})` : '';
  const m = modal(one ? `${people[0].name} 구분·근무조` : `직원 ${people.length}명 구분·근무조`, `<form style="display:grid;gap:14px">
      <label class="field">구분<select class="inp" name="kind">${one ? '' : keep}<option value="">자동: 급여 관리의 구분대로${esc(auto)}</option>${Object.entries(r.labels).map(([k, l]) => `<option value="${k}"${one && picked === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <span class="sub">직원은 자기 구분에 만든 근무조만 고릅니다. 식대 맞춰 보기의 구분도 같이 바뀌고, 급여 계산은 바뀌지 않습니다.</span></label>
      <div class="grid g2"><label class="field">근무조 지정<select class="inp" name="shift">${keep}${uniq(r.shifts.map(x => x.shift)).map(s => `<option value="${esc(s)}">${esc(show(s))} (${esc(r.sites.filter(k => r.shifts.some(x => x.shift === s && x.site_id === k.id)).map(k => k.name).join(', ') || '쓰지 않는 센터')})</option>`).join('')}<option value="">지정 풀기 (구분의 근무조대로)</option></select></label>
      <label class="field">적용일자<input class="inp" type="date" name="from" value="${today()}"></label></div>
      ${list.length ? `<div>${list.map(h => `<div class="sub">${esc(h[0])}부터 ${h[1] == null ? '구분의 근무조대로' : `${esc(show(text(h)))}${h[3] ? '' : ' (정해진 근무시간)'}`}${h[0] === now?.from ? ' · 지금' : ''}</div>`).join('')}</div>` : ''}
      <span class="sub" style="line-height:1.6">근무조를 지정하면 적용일자부터는 앱이나 설문에서 무엇을 골라도 그 근무조로 계산하고, 구분의 근무조보다 먼저 적용됩니다. 이미 확정한 급여와 도급비 금액은 바뀌지 않습니다.</span></form>`,
  { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
  const form = m.el.querySelector('form'), ok = m.el.querySelector('[data-ok]');
  form.onsubmit = async e => {
    e.preventDefault();
    const body = { ids: people.map(x => x.id) };
    if (form.kind.value !== '-' && !(one && form.kind.value === (picked || ''))) body.kind = form.kind.value;
    if (form.shift.value !== '-') Object.assign(body, { shift: form.shift.value, from: form.from.value });
    if (Object.keys(body).length === 1) { toast('바꿀 구분이나 근무조를 골라 주세요.', true); return; }
    ok.disabled = true;
    try {
      await api('/attendance/assign', { method: 'PUT', body });
      m.close(); toast('저장했습니다.'); done();
    } catch (x) { ok.disabled = false; fail(x); }
  };
  ok.onclick = () => form.requestSubmit();
}

export async function shiftSetup(done) {
  const r = await api('/attendance/shifts');
  if (!r.ready) { toast('DB 업데이트(133)를 먼저 실행해 주세요.', true); return; }
  let rows = r.items.map(x => ({ ...x, from: x.shift.slice(0, 5), to: x.shift.slice(6) })), quotas = (r.quotas || []).map(x => ({ ...x })), dirty = false;
  const stop = new AbortController();
  const m = modal('근무조 관리', `<p class="sub" style="margin:0;line-height:1.6">직원이 앱에서 고를 근무조입니다. 시간은 24시간제로 0600처럼 이어서 적습니다. 하나만 등록하면 그 근무조로 고정되고, 여러 개면 [기본]으로 정한 것이 먼저 골라져 있습니다. 직원은 자기 구분에 만든 근무조만 고를 수 있습니다. 직원마다 지정한 근무조가 있으면 그것이 먼저입니다.</p><div data-list></div>
      <p class="sub" style="margin:0;line-height:1.6">구분은 급여 관리의 직원 구분과 급여 설정을 따르고, 직원 등록의 [구분·근무조]에서 바꿀 수 있습니다. 구분을 알 수 없는 직원은 고를 근무조가 없습니다. 근무조가 없어도 출퇴근은 찍히고, 근태 관리에 [확인 필요 · 근무조 없음]으로 나옵니다.</p>`,
  { wide: true, footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>저장</button>', canClose: () => !dirty || confirm('저장하지 않고 닫을까요?'), onClose: () => stop.abort() });
  const box = m.el.querySelector('[data-list]');
  const of = (site, kind) => rows.filter(x => x.site_id === Number(site) && x.kind === kind);

  /** 그 센터에 등록한 근무조 (정원은 구분과 상관없이 센터의 근무조마다) */
  const shiftsOf = site => uniq(rows.filter(x => x.site_id === site && x.from && x.to).map(x => `${x.from}~${x.to}`));
  const quotaBox = s => {
    const list = quotas.filter(q => q.site_id === s.id), names = shiftsOf(s.id);
    const lines = list.map(q => {
      const next = names.filter(x => x.slice(0, 5) > q.shift.slice(0, 5))[0];
      return `<div class="shift-row" data-q="${quotas.indexOf(q)}"><select class="inp sm" data-k="shift" style="width:150px" aria-label="${esc(s.name)} 정원 근무조">${uniq([...names, q.shift].filter(Boolean)).map(x => `<option value="${esc(x)}"${x === q.shift ? ' selected' : ''}>${esc(show(x))}</option>`).join('')}</select>
          <input class="inp sm num" data-k="quota" inputmode="numeric" maxlength="3" value="${esc(q.quota)}" style="width:64px" aria-label="${esc(s.name)} 정원"> 명
          <input class="inp sm" type="date" data-k="from_on" value="${esc(q.from_on)}" style="width:150px" aria-label="${esc(s.name)} 정원 적용일자"> 부터<button type="button" class="btn sm" data-qdel>삭제</button>
          <span class="sub${Number(q.quota) && !next ? ' o' : ''}">${!Number(q.quota) ? '제한 없음' : next ? `넘치면 다음 근무조로 (예: ${esc(show(next))})` : '다음 근무조가 없어 넘치면 [확인 필요]로 남습니다'}</span></div>`;
    }).join('');
    return `<div class="shift-kind"><b>정원(TO)</b><div>${lines || '<span class="sub" style="padding-top:8px">제한 없음</span>'}
        <button type="button" class="btn sm" data-qadd="${s.id}"${names.length ? '' : ' disabled'}>${icon.plus}정원 추가</button></div></div>`;
  };

  function draw() {
    box.innerHTML = r.sites.map(s => `<section style="margin-bottom:18px"><h3 style="margin:0 0 8px;font-size:16px">${esc(s.name)}</h3>${Object.entries(r.kinds).map(([k, label]) => {
      const list = of(s.id, k);
      return `<div class="shift-kind"><b>${label}</b><div>${list.map(x => `<div class="shift-row" data-i="${rows.indexOf(x)}"><input class="inp sm" type="time" data-t="from" value="${esc(x.from)}" aria-label="${esc(s.name)} ${label} 시작"> ~ <input class="inp sm" type="time" data-t="to" value="${esc(x.to)}" aria-label="${esc(s.name)} ${label} 끝">
          <span class="sub" data-next${x.to && x.to < x.from ? '' : ' hidden'}>다음 날</span>${list.length > 1 ? `<label class="ck"><input type="checkbox" data-main${x.main ? ' checked' : ''}> 기본</label>` : ''}<button type="button" class="btn sm" data-del>삭제</button></div>`).join('') || `<span class="sub" style="padding-top:8px">근무조 없음 (고를 수 없음)</span>`}
        <button type="button" class="btn sm" data-add="${s.id}|${k}">${icon.plus}근무조 추가</button></div></div>`;
    }).join('')}${r.quotas ? quotaBox(s) : ''}</section>`).join('') || '<div class="empty">근무지가 없습니다. [근무지 위치]에서 센터를 먼저 등록해 주세요.</div>';
  }
  const rowOf = el => rows[el.closest('[data-i]').dataset.i];
  box.addEventListener('input', e => {
    if (e.target.dataset.k) { quotas[e.target.closest('[data-q]').dataset.q][e.target.dataset.k] = e.target.value.trim(); dirty = true; return; }
    if (!e.target.dataset.t) return;
    const x = rowOf(e.target);
    x[e.target.dataset.t] = e.target.value; dirty = true;
    e.target.closest('[data-i]').querySelector('[data-next]').hidden = !(x.from && x.to && x.to < x.from);
  });
  box.addEventListener('change', e => {
    if (e.target.dataset.k === 'shift' || e.target.dataset.k === 'quota' || e.target.dataset.t) { if (down) document.addEventListener('click', redraw, { once: true }); else setTimeout(redraw); return; } // 버튼을 누르느라 칸을 떠난 것이면 누른 뒤에 다시 그림
    if (e.target.dataset.main === undefined) return;
    const x = rowOf(e.target), on = e.target.checked;
    of(x.site_id, x.kind).forEach(y => { y.main = 0; });
    x.main = on ? 1 : 0; dirty = true; draw();
  });
  box.addEventListener('click', e => {
    const add = e.target.closest('[data-add]'), del = e.target.closest('[data-del]');
    const qadd = e.target.closest('[data-qadd]'), qdel = e.target.closest('[data-qdel]');
    if (qadd) {
      const site = Number(qadd.dataset.qadd);
      quotas.push({ site_id: site, shift: shiftsOf(site)[0], quota: 1, from_on: today() });
      dirty = true; draw();
    } else if (qdel) {
      quotas.splice(Number(qdel.closest('[data-q]').dataset.q), 1); dirty = true; draw();
    } else if (add) {
      const [site, kind] = add.dataset.add.split('|');
      rows.push({ site_id: Number(site), kind, from: '', to: '', main: 0 });
      dirty = true; draw();
      box.querySelector(`[data-i="${rows.length - 1}"] input`).focus();
    } else if (del) {
      const x = rowOf(del);
      rows = rows.filter(y => y !== x); dirty = true; draw();
    }
  });
  /** 다시 그려도 적던 칸을 잃지 않게: 커서가 옮겨 간 칸을 찾아 다시 고름 */
  function redraw() {
    const all = () => [...box.querySelectorAll('input, select, button')], at = all().indexOf(document.activeElement);
    draw();
    if (at >= 0) all()[at]?.focus();
  }
  let down = false;
  document.addEventListener('pointerdown', () => { down = true; }, { capture: true, signal: stop.signal });
  document.addEventListener('click', () => { down = false; }, { signal: stop.signal });
  draw();
  const ok = m.el.querySelector('[data-ok]');
  ok.hidden = !r.sites.length;
  ok.onclick = async () => {
    ok.disabled = true;
    try {
      await api('/attendance/shifts', { method: 'PUT', body: { items: rows.map(x => ({ site_id: x.site_id, kind: x.kind, shift: `${x.from}~${x.to}`, main: x.main })), ...(r.quotas ? { quotas } : {}) } });
      dirty = false; m.close(); toast('저장했습니다. 앱을 다시 열면 바뀐 근무조가 나옵니다.'); done?.();
    } catch (e) { ok.disabled = false; fail(e); }
  };
}
