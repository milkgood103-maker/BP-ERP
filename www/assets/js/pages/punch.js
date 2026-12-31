// 출퇴근 찍기 (12-22 사용자: 앱에서 GPS 로). 시각은 서버 시각, 위치는 버튼을 누른 순간에만 확인
import { api, can, d, esc, fail, hm, icon, md, modal, pad, showErrors, state, toast } from '../core.js';
import { deviceId, far, position } from '../geo.js';
import { installHint, isMobile } from '../mobile.js';
import { LOCATION, passwordModal } from '../account.js';
import { lang, langBar, tr } from '../i18n.js';
import { pills } from './attendance.js';

const WEEK = '일월화수목금토';
const KIND = { in: '출근', out: '퇴근' };
const dur = m => [Math.floor(m / 60) && `${Math.floor(m / 60)}시간`, m % 60 && `${m % 60}분`].filter(Boolean).join(' ') || '0분';
const placeText = x => x.source && x.source !== 'app' ? '설문' : x.place === 'in' ? esc(x.center || '근무지') : x.place === 'out' ? `<span class="o">센터 밖${x.distance_m != null ? ` ${far(x.distance_m)}` : ''}</span>` : '<span class="o">위치 모름</span>';
let timer = null;

/** at: 센터를 바꿔 다시 고르게 할 때 (다른 센터의 근무조로 찍으려 한 경우) */
export async function render(page, actions, rest, at) {
  actions.innerHTML = '';
  clearInterval(timer);
  const r = await api('/attendance/me');
  const skew = d(r.now) - Date.now(); // 휴대폰 시계가 틀려도 서버 시각을 보여 줌
  const now = () => new Date(Date.now() + skew);
  const ot = r.overtime, strict = !!ot?.strict; // 추가 근무를 승인된 것만 계산하는 날
  const working = r.last?.kind === 'in' && now() - d(r.last.scanned_at) < 20 * 3600e3;
  const month = r.now.slice(0, 7), mine = r.days.filter(x => x.date.startsWith(month));
  const count = f => mine.filter(x => x.flags.includes(f)).length;
  const button = k => `<button type="button" class="punch-btn${(k === 'out') === working ? ' on' : ''}" data-punch="${k}">${KIND[k]}</button>`;
  const survey = r.app_from && r.now.slice(0, 10) >= r.app_from && r.recent.some(x => x.source !== 'app' && x.scanned_at.slice(0, 10) >= r.app_from);
  page.innerHTML = `${langBar()}${isMobile() ? installHint() : ''}${r.app_from ? `<div class="notice${survey ? '' : ' navy'}">${icon.clock}<div>${survey ? '설문으로 찍은 기록이 있습니다. 이제 이 화면에서만 찍어 주세요.' : `${esc(r.app_from)}부터 출퇴근은 이 화면에서만 찍습니다. 설문은 쓰지 않습니다.`}</div></div>` : ''}
    <section class="card punch"><div class="punch-now"><span data-date></span><b data-clock></b>
      <span class="sub">${working ? `${esc(md(r.last.scanned_at))} ${esc(hm(r.last.scanned_at))}에 출근했습니다` : r.last ? `마지막 기록 ${esc(md(r.last.scanned_at))} ${esc(hm(r.last.scanned_at))} ${KIND[r.last.kind]}` : '아직 찍은 기록이 없습니다'}</span></div>
      <form data-f><div class="field" data-pick></div>
        <details><summary>${strict ? '요청사항' : '추가근무·요청사항'}</summary><div class="punch-more">${strict ? '' : '<label class="ck"><input type="checkbox" value="추가근무" data-extra> 추가근무</label><label class="ck"><input type="checkbox" value="휴일특근" data-extra> 휴일특근</label>'}${lang === 'ko' ? '' : '<label class="ck"><input type="checkbox" data-half> 반차</label>'}
          <input class="inp" name="note" maxlength="300" placeholder="${strict ? '예: 오전 반차' : '예: 18:00~20:00 잔업, 오전 반차'}" aria-label="요청사항"></div></details></form>
      <div class="punch-btns">${button('in')}${button('out')}</div>
      <p class="sub" data-msg role="status">누르는 순간에만 위치를 확인합니다.</p></section>
    ${ot ? `<a class="btn" href="#/overtime">${icon.plus}추가 근무 신청${ot.wait ? ` · 승인 대기 ${ot.wait}건` : ''}</a>` : ''}
    ${r.leave ? `<a class="btn" href="#/leave">${icon.doc}연차·휴가 신청</a>` : ''}
    ${r.leave_wait ? `<a class="notice navy" href="#/leave" style="text-decoration:none">${icon.doc}<div><b>승인할 휴가 ${r.leave_wait}건</b>이 있습니다. 눌러서 확인하세요.</div></a>` : ''}
    ${ot?.to_decide ? `<a class="notice navy" href="#/overtime" style="text-decoration:none">${icon.clock}<div><b>승인할 추가 근무 ${ot.to_decide}건</b>이 있습니다. 눌러서 확인하세요.</div></a>` : ''}
    ${r.to_approve ? `<a class="notice navy" href="#/attendance" style="text-decoration:none">${icon.clock}<div><b>승인할 출퇴근 ${r.to_approve}건</b>이 있습니다. 눌러서 근태 관리에서 확인하세요.</div></a>` : ''}
    ${r.requests.length ? `<section class="card"><div class="card-h"><h2>승인 요청</h2></div><div class="card-b punch-list">${r.requests.map(x => `<div><b>${esc(md(x.punched_at))} ${esc(hm(x.punched_at))}</b><span>${KIND[x.kind]}</span><span class="pill${x.status === 'wait' ? ' navy' : ' orange'}">${x.status === 'wait' ? '승인 대기' : '인정 안 됨'}</span><span class="sub">${esc(x.reason)}</span></div>`).join('')}</div></section>` : ''}
    <section class="card"><div class="card-h"><h2>${Number(month.slice(5))}월 내 근태</h2><span class="sub">${esc(r.name)}</span></div>
      <div class="card-b"><div class="punch-sum">${[['출근', `${mine.length}일`], ['지각', `${count('late')}회`], ['추가근무', dur(mine.reduce((a, x) => a + (x.ot || 0), 0))], ['기록 빠짐', `${count('no_in') + count('no_out')}일`]].map(([l, v]) => `<div><span class="sub">${l}</span><b>${v}</b></div>`).join('')}</div>
      ${can('attendance.view') ? `<a class="btn" href="#/attendance">${icon.clock}전 직원 근태 관리</a>` : ''}${state.hasPayslips && !isMobile() ? `<a class="btn" href="#/my-payslips">${icon.doc}급여명세서</a>` : ''}</div></section>
    ${r.recent.length ? `<section class="card"><div class="card-h"><h2>최근 찍은 기록</h2></div><div class="card-b punch-list">${r.recent.slice(0, 6).map(x => `<div><b>${esc(md(x.scanned_at))} ${esc(hm(x.scanned_at))}</b><span>${KIND[x.kind]}</span><span class="sub">${placeText(x)}</span></div>`).join('')}</div></section>` : ''}
    ${mine.length ? `<section class="card"><div class="card-h"><h2>날짜별 기록</h2></div><div class="card-b punch-list">${mine.map(x => `<div><b>${esc(md(x.date + ' 00:00:00'))} (${WEEK[d(x.date + ' 00:00:00').getDay()]})</b><span>${x.in || '—'} ~ ${x.out || '—'}</span>${pills({ ...x, app: [] })}${x.quota && !x.quota.none ? `<span class="sub">${esc(x.shift.replace('~', ' ~ '))} 근무조로 인정됩니다.</span>` : ''}${ot && x.ahead && !x.approved ? `<a class="btn sm" href="#/overtime/${x.date}/${x.ahead.from.slice(-5).replace(':', '')}/${x.ahead.to.slice(-5).replace(':', '')}">이의 신청</a>` : ''}</div>`).join('')}<span class="sub">일찍 찍어도 근무조가 시작하는 시각부터 인정됩니다. 일찍 일한 시간이 있으면 [이의 신청]을 눌러 사유를 적어 주세요. 승인된 시간만 더해집니다.</span><span class="sub">잘못된 기록은 관리자에게 알려 주세요.</span></div></section>` : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn" data-pw>비밀번호 바꾸기</button>${r.point_ready && r.consent ? '<button type="button" class="btn" data-point>위치 저장 동의</button>' : ''}</div>`;

  const clock = page.querySelector('[data-clock]'), date = page.querySelector('[data-date]');
  const tick = () => {
    if (!clock.isConnected) { clearInterval(timer); return; }
    const x = now();
    clock.textContent = `${pad(x.getHours())}:${pad(x.getMinutes())}:${pad(x.getSeconds())}`;
    date.textContent = `${x.getMonth() + 1}월 ${x.getDate()}일 (${WEEK[x.getDay()]})`;
  };
  tick(); timer = setInterval(tick, 1000);
  page.querySelector('[data-pw]').onclick = passwordModal;
  page.querySelector('[data-point]')?.addEventListener('click', async () => { r.point = await askPoint(true, r.point); });

  // 센터와 근무조 (12-28 사용자: 근무조를 고르고 출근). 등록한 것이 하나면 고정, 여러 개면 기본이 골라져 있음
  const pickBox = page.querySelector('[data-pick]');
  let center = at || r.center, shift = null;
  const setup = () => r.centers.find(x => x.name === center) || { shifts: r.centers.length > 1 ? [] : r.shifts, main: null };
  const choose = name => {
    center = name;
    const c = setup(), last = r.last?.shift;
    shift = r.fixed || (working && c.shifts.includes(last) ? last : c.main || (c.shifts.includes(last) ? last : null));
    drawPick();
  };
  function drawPick() {
    const c = setup(), many = r.centers.length > 1, list = r.fixed ? [r.fixed] : c.shifts;
    pickBox.innerHTML = `${many ? `<span>센터</span><div class="pick-btns" role="group" aria-label="센터">${r.centers.map(x => `<button type="button" data-center="${esc(x.name)}" aria-pressed="${x.name === center}">${esc(x.name)}</button>`).join('')}</div>` : ''}
      <span>근무조</span>${list.length ? `<div class="pick-btns" role="group" aria-label="근무조">${list.map(x => `<button type="button" data-shift="${esc(x)}" aria-pressed="${x === shift}">${esc(x.replace('~', ' ~ '))}</button>`).join('')}</div>` : `<span class="sub">${center || !many ? '고를 수 있는 근무조가 없습니다. 출퇴근은 그대로 찍히고, 근무조는 관리자가 정합니다.' : '센터를 먼저 골라 주세요.'}</span>`}`;
    pickBox.querySelectorAll('[data-center]').forEach(b => { b.onclick = () => choose(b.dataset.center); });
    pickBox.querySelectorAll('[data-shift]').forEach(b => { b.onclick = () => { shift = b.dataset.shift; drawPick(); }; });
  }
  choose(center);

  const f = page.querySelector('[data-f]'), msg = page.querySelector('[data-msg]');
  const buttons = [...page.querySelectorAll('[data-punch]')];
  buttons.forEach(b => { b.onclick = () => start(b.dataset.punch); });

  async function start(kind) {
    if (kind === 'in' && !shift && (setup().shifts.length || (!center && r.centers.length !== 1))) { toast('근무조를 골라 주세요.', true); pickBox.scrollIntoView({ block: 'center' }); return; }
    if (!r.consent && !await askConsent()) return;
    r.consent = true;
    if (r.point_ready && r.point === null) r.point = await askPoint(false);
    const recent = r.last && now() - d(r.last.scanned_at) < 3600e3 && r.last.kind === kind;
    if (recent && !confirm(tr(`${hm(r.last.scanned_at)}에 이미 ${KIND[kind]}을 찍었습니다. 한 번 더 찍을까요?`))) return;
    buttons.forEach(b => { b.disabled = true; });
    msg.textContent = '위치를 확인하는 중입니다…';
    let at = {};
    try { at = await position({ indoor: true }); } catch (e) {
      at = { why: e.why };
      const go = await askNoPlace(e.message, kind);
      if (go !== 'send') {
        buttons.forEach(b => { b.disabled = false; });
        msg.textContent = '찍지 않았습니다.';
        if (go === 'retry') start(kind);
        return;
      }
    }
    try {
      msg.textContent = '저장하는 중입니다…';
      const done = await api('/attendance/punch', { method: 'POST', body: { kind, ...at, shift, center, note: [f.querySelector('[data-half]')?.checked && '반차', f.note.value.trim()].filter(Boolean).join(' '), // 근태 판정이 요청사항의 '반차'를 읽음
        extra: [...f.querySelectorAll('[data-extra]:checked')].map(x => x.value), device_id: deviceId() } });
      if (done.request_id) {
        const sent = await askReason(done);
        await render(page, actions);
        toast(sent ? `승인을 요청했습니다. 승인되면 ${hm(done.scanned_at)} ${KIND[kind]}으로 인정됩니다.` : '찍지 않았습니다.', !sent);
        return;
      }
      navigator.vibrate?.(80);
      await render(page, actions);
      const box = document.createElement('div');
      box.className = `notice${done.place === 'in' ? ' navy' : ''}`; box.setAttribute('role', 'status');
      box.innerHTML = `${icon.clock}<div><b>${esc(hm(done.scanned_at))} ${KIND[done.kind]}했습니다.</b> ${done.place === 'in' ? `${esc(done.center)}에서 찍었습니다.` : done.place === 'out' ? `근무지에서 ${far(done.distance_m)} 떨어져 있어 '센터 밖'으로 남습니다.` : "위치를 알 수 없어 '위치 모름'으로 남습니다."}${done.quota ? `<br><b>${esc(done.quota.from.replace('~', ' ~ '))} 근무조는 정원이 찼습니다.</b> ${done.quota.none ? '관리자가 확인합니다.' : `<b>${esc(done.quota.shift.replace('~', ' ~ '))} 근무조로 인정됩니다.</b>`}` : ''}</div>`;
      page.prepend(box); window.scrollTo(0, 0);
    } catch (e) {
      fail(e);
      if (e.fields?.center) { await render(page, actions, rest, e.fields.center); return; }
      buttons.forEach(b => { b.disabled = false; });
      msg.textContent = e.status ? `저장되지 않았습니다. ${e.message}` : '저장되지 않았습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.';
    }
  }
}

/** 창을 열고 누른 버튼 이름을 돌려줌. 그냥 닫으면 '' */
function ask(title, html, footer) {
  return new Promise(ok => {
    let v = '';
    const m = modal(title, html, { footer, onClose: () => ok(v) });
    m.el.querySelectorAll('[data-v]').forEach(b => { b.onclick = () => { v = b.dataset.v; m.close(); }; });
  });
}
const askNoPlace = (why, kind) => ask('위치를 확인하지 못했습니다', `<p style="margin:0;line-height:1.6">${esc(why)}</p><p class="sub" style="margin:0">위치 없이 찍으면 관리자 승인이 필요할 수 있습니다.</p>`, `<button type="button" class="btn" data-v="send">위치 없이 ${KIND[kind]}</button><button type="button" class="btn primary" data-v="retry">다시 시도</button>`);
/** 근무지 밖: 누른 시각은 이미 서버에 잡혀 있고, 사유를 보내면 승인 요청이 됨 */
function askReason(x) {
  return new Promise(ok => {
    let sent = false;
    const m = modal(x.place === 'out' ? '근무지 밖입니다' : '위치를 알 수 없습니다', `<p style="margin:0;line-height:1.6">${x.place === 'out' ? `${esc(x.center)}에서 <b>${far(x.distance_m)}</b> 떨어져 있어 바로 인정되지 않습니다.` : '근무지 안인지 알 수 없어 바로 인정되지 않습니다.'} 근무지 안이라면 창가로 옮겨 다시 눌러 보세요.</p>
      <label class="field">그대로 찍어야 하면 사유를 적어 주세요<input class="inp" name="reason" maxlength="300" placeholder="예: 센터 안인데 위치가 안 맞음, 외근"></label><p class="sub" style="margin:0">관리자가 승인하면 누른 시각 ${esc(hm(x.scanned_at))}으로 인정됩니다.</p>`,
    { footer: '<button type="button" class="btn" data-close>닫고 다시 찍기</button><button type="button" class="btn primary" data-ok>승인 요청</button>', onClose: () => ok(sent) });
    m.el.querySelector('[data-ok]').onclick = async () => {
      try { await api(`/attendance/punch/${x.request_id}/reason`, { method: 'POST', body: { reason: m.el.querySelector('[name=reason]').value } }); sent = true; m.close(); } catch (e) { showErrors(m.el, e); }
    };
  });
}
async function askConsent() {
  if (await ask('위치정보 이용 동의', LOCATION, '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-v="yes">동의하고 찍기</button>') !== 'yes') return false;
  try { await api('/attendance/consent', { method: 'POST', body: { agree_location: 1 } }); return true; } catch (e) { fail(e); return false; }
}
/** 찍은 위치를 관리자 지도에 표시하는 동의 (12-31). 동의하지 않아도 출퇴근은 그대로 찍힘. 그냥 닫으면 다음에 다시 물음 */
const POINT = `<ul class="terms"><li>출근·퇴근을 누른 위치(좌표)를 저장해 승인하는 관리자가 지도로 확인합니다.</li><li>누르는 순간의 위치만 저장하고 90일 뒤에 지웁니다. 다른 곳에 주지 않습니다.</li><li>동의하지 않아도 출퇴근은 지금처럼 찍을 수 있습니다.</li><li>나중에 [위치 저장 동의]에서 그만둘 수 있고, 그때 저장한 위치를 모두 지웁니다.</li></ul>`;
async function askPoint(tell, now = null) {
  const v = await ask('찍은 위치 저장 동의', `${now === null ? '' : `<p style="margin:0"><b>${now ? '지금은 저장하고 있습니다.' : '지금은 저장하지 않습니다.'}</b></p>`}${POINT}`, '<button type="button" class="btn" data-v="no">저장 안 함</button><button type="button" class="btn primary" data-v="yes">위치 저장에 동의</button>');
  if (!v) return now;
  try {
    await api('/attendance/consent/point', { method: 'POST', body: { agree: v === 'yes' ? 1 : 0 } });
    if (tell) toast(v === 'yes' ? '이제 찍은 위치를 저장합니다.' : '저장한 위치를 지웠습니다.');
    return v === 'yes';
  } catch (e) { fail(e); return now; }
}
