// 근태 관리 > 근무조 설정: 앱에 나올 근무조를 센터 전체 또는 센터 안의 정규직·임시직·도급사마다 등록 (12-28 사용자)
import { api, esc, fail, icon, modal, toast } from './core.js';

export async function shiftSetup() {
  const r = await api('/attendance/shifts');
  if (!r.ready) { toast('DB 업데이트(133)를 먼저 실행해 주세요.', true); return; }
  let rows = r.items.map(x => ({ ...x, from: x.shift.slice(0, 5), to: x.shift.slice(6) })), dirty = false;
  const m = modal('근무조 설정', `<p class="sub" style="margin:0;line-height:1.6">직원이 앱에서 고를 근무조입니다. 하나만 등록하면 그 근무조로 고정되고, 여러 개면 [기본]으로 정한 것이 먼저 골라져 있습니다. 구분을 비워 두면 센터 전체의 근무조를 따르고, 둘 다 비우면 설문의 근무조가 모두 나옵니다. 직원마다 정해진 근무시간이 있으면 그것이 먼저입니다.</p><div data-list></div>
      <p class="sub" style="margin:0;line-height:1.6">정규직·임시직·도급사는 급여 관리의 직원 구분과 급여 설정으로 나눕니다. 아직 정하지 않은 직원에게는 그 센터의 근무조가 모두 나옵니다.</p>`,
  { wide: true, footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>저장</button>', canClose: () => !dirty || confirm('저장하지 않고 닫을까요?') });
  const box = m.el.querySelector('[data-list]');
  const of = (site, kind) => rows.filter(x => x.site_id === Number(site) && x.kind === kind);

  function draw() {
    box.innerHTML = r.sites.map(s => `<section style="margin-bottom:18px"><h3 style="margin:0 0 8px;font-size:16px">${esc(s.name)}</h3>${Object.entries(r.kinds).map(([k, label]) => {
      const list = of(s.id, k);
      return `<div class="shift-kind"><b>${label}</b><div>${list.map(x => `<div class="shift-row" data-i="${rows.indexOf(x)}"><input class="inp sm" type="time" data-t="from" value="${esc(x.from)}" aria-label="${esc(s.name)} ${label} 시작"> ~ <input class="inp sm" type="time" data-t="to" value="${esc(x.to)}" aria-label="${esc(s.name)} ${label} 끝">
          <span class="sub" data-next${x.to && x.to < x.from ? '' : ' hidden'}>다음 날</span>${list.length > 1 ? `<label class="ck"><input type="checkbox" data-main${x.main ? ' checked' : ''}> 기본</label>` : ''}<button type="button" class="btn sm" data-del>삭제</button></div>`).join('') || `<span class="sub" style="padding-top:8px">${k === 'all' ? '정하지 않음' : of(s.id, 'all').length ? '센터 전체를 따름' : '정하지 않음'}</span>`}
        <button type="button" class="btn sm" data-add="${s.id}|${k}">${icon.plus}근무조 추가</button></div></div>`;
    }).join('')}</section>`).join('') || '<div class="empty">근무지가 없습니다. [근무지 위치]에서 센터를 먼저 등록해 주세요.</div>';
  }
  const rowOf = el => rows[el.closest('[data-i]').dataset.i];
  box.addEventListener('input', e => {
    if (!e.target.dataset.t) return;
    const x = rowOf(e.target);
    x[e.target.dataset.t] = e.target.value; dirty = true;
    e.target.closest('[data-i]').querySelector('[data-next]').hidden = !(x.from && x.to && x.to < x.from);
  });
  box.addEventListener('change', e => {
    if (e.target.dataset.main === undefined) return;
    const x = rowOf(e.target), on = e.target.checked;
    of(x.site_id, x.kind).forEach(y => { y.main = 0; });
    x.main = on ? 1 : 0; dirty = true; draw();
  });
  box.addEventListener('click', e => {
    const add = e.target.closest('[data-add]'), del = e.target.closest('[data-del]');
    if (add) {
      const [site, kind] = add.dataset.add.split('|');
      rows.push({ site_id: Number(site), kind, from: '', to: '', main: 0 });
      dirty = true; draw();
      box.querySelector(`[data-i="${rows.length - 1}"] input`).focus();
    } else if (del) {
      const x = rowOf(del);
      rows = rows.filter(y => y !== x); dirty = true; draw();
    }
  });
  draw();
  const ok = m.el.querySelector('[data-ok]');
  ok.hidden = !r.sites.length;
  ok.onclick = async () => {
    ok.disabled = true;
    try {
      await api('/attendance/shifts', { method: 'PUT', body: { items: rows.map(x => ({ site_id: x.site_id, kind: x.kind, shift: `${x.from}~${x.to}`, main: x.main })) } });
      dirty = false; m.close(); toast('저장했습니다. 앱을 다시 열면 바뀐 근무조가 나옵니다.');
    } catch (e) { ok.disabled = false; fail(e); }
  };
}
