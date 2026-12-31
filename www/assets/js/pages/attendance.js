// 근태 관리: 구글 시트(출퇴근 설문 응답)에서 받은 기록을 달력과 표로 보기. 찍힌 기록은 시트에서, 계산에 쓰는 시간은 직원 창의 [출퇴근·연장 고치기]에서 고침
import { api, can, d, esc, fail, formData, icon, md, mdhm, modal, options, pad, showErrors, toast } from '../core.js';
import { download, makeFormBook, readBook } from '../xlsx.js';
import { dayTable } from '../day-form.js';
import { askCell, WORK_NOTE } from '../day-status.js';
import { sheetScript } from '../attendance-script.js';
import { isMobile } from '../mobile.js';
import { far, position } from '../geo.js';
import { copyText } from '../share.js';
import { combo } from '../combo.js';
import { LEAVE, staffCalendar, weekOf } from '../attendance-cal.js';
import { shiftSetup } from '../shift-setup.js';
import { drawSpotMap } from '../route-map.js';

const INSTALL_URL = 'https://erp.bpfriends.co.kr/erp/install.html';
/** 앱 설치 안내 PDF (install.html 을 인쇄한 것. 그 페이지를 고치면 www/download 의 PDF 도 다시 만들 것) */
function installManual() {
  const link = (file, name) => `<a class="btn" href="download/${file}.pdf" download="BP프렌즈_앱설치안내_${name}.pdf">${icon.down}${name}용</a>`;
  modal('앱설치메뉴얼', `<p style="margin:0">받을 PDF를 고르세요. 한국어, 우즈벡어, 영어가 한 장씩 들어 있습니다.</p><div class="grid g2">${link('install-android', '안드로이드')}${link('install-iphone', '아이폰')}</div>`,
    { footer: '<button type="button" class="btn" data-close>닫기</button>' });
}

const FLAG = {
  late: ['지각', 'orange'], early: ['조기퇴근', 'orange'], half: ['반차', 'navy'], check: ['확인 필요', 'orange'],
  no_in: ['출근 기록 없음', 'orange'], no_out: ['퇴근 기록 없음', 'orange'], working: ['근무 중', 'navy'],
};
/** 휴대폰이 위치를 주지 못한 까닭 (punch_requests.why) */
const NO_SPOT = { denied: '휴대폰의 위치 권한이 꺼져 있었습니다', off: '휴대폰이 위치를 찾지 못했습니다 (위치 기능이 꺼졌거나 신호 없음)', slow: '위치를 찾는 데 시간이 초과됐습니다 (건물 안)', none: '위치를 알려 주지 않는 브라우저입니다' };
/** 가까운 근무지를 고를 때만 쓰는 어림 거리 */
const gap = (s, lat, lng) => Math.hypot(s.lat - lat, (s.lng - lng) * 0.8);
const NEEDS = ['check', 'no_in', 'no_out'];
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const iso = x => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
const shiftDay = (s, n) => { const x = d(s + ' 00:00:00'); x.setDate(x.getDate() + n); return iso(x); };
const monthEnd = ym => { const [y, m] = ym.split('-').map(Number); return iso(new Date(y, m, 0)); };
const weekday = s => WEEK[d(s + ' 00:00:00').getDay()];
const dur = m => !m ? '—' : [Math.floor(m / 60) && `${Math.floor(m / 60)}시간`, m % 60 && `${m % 60}분`].filter(Boolean).join(' ');
const hours = m => Math.round(m / 6) / 10;
const has = (x, ...f) => x.flags.some(k => f.includes(k));
const sum = (list, k) => list.reduce((a, x) => a + (x[k] || 0), 0);
const uniq = list => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));

/** 소속 순 (12-28 사용자): 서버가 준 차례(rank), 같으면 이름. 소속 없음은 맨 뒤 */
const bySide = (a, b) => a.rank - b.rank || (a.company || '').localeCompare(b.company || '', 'ko');
const sides = list => [...new Set([...list].sort(bySide).map(x => x.company))];

export function pills(x) {
  const list = x.flags.map(k => {
    const [label, color] = FLAG[k];
    const text = k === 'late' ? `지각 ${x.late}분` : k === 'early' ? `조기퇴근 ${dur(x.early)}` : label;
    return `<span class="pill ${color}"${k === 'check' ? ` title="${esc(x.why)}"` : ''}>${text}</span>`;
  });
  if (!list.length) list.push('<span class="pill green">정상</span>');
  // 앱에서 찍은 기록의 위치 (12-22). 정상 위치는 표시하지 않음
  for (const a of x.app || []) {
    const k = a.kind === 'in' ? '출근' : '퇴근';
    if (a.place === 'out') list.push(`<span class="pill orange">${k} 센터 밖${a.distance != null ? ` ${far(a.distance)}` : ''}</span>`);
    if (a.place === 'none') list.push(`<span class="pill">${k} 위치 모름</span>`);
    if (a.mock) list.push(`<span class="pill orange">${k} 가짜 위치 의심</span>`);
  }
  if ((x.app || []).some(a => a.shared)) list.push('<span class="pill orange" title="같은 날 이 휴대폰으로 다른 직원도 찍었습니다">같은 휴대폰</span>');
  if (x.fix) list.push(`<span class="pill navy"${x.fix.by ? ` title="${esc([`${x.fix.by} ${x.fix.at.slice(0, 16)}`, x.fix.reason].filter(Boolean).join(' · '))}"` : ''}>시간 고침</span>`);
  if (x.ahead) list.push(`<span class="pill" title="근무조가 시작하는 시각부터 셉니다. 승인된 추가 근무가 있으면 그 시간은 더합니다">${esc(x.ahead.to)}부터 인정</span>`);
  if (x.quota) list.push(`<span class="pill orange" title="${esc(x.why)}">정원 초과</span>`);
  if (x.picked) list.push(`<span class="pill" title="고른 근무조 ${esc(x.picked)}">지정 근무조</span>`);
  if (x.holiday) list.push('<span class="pill violet">휴일특근</span>');
  return `<div style="display:flex;gap:4px;flex-wrap:wrap">${list.join('')}</div>`;
}
const shiftText = x => x.start ? `${x.start} 출근` : (x.end ? `${x.shift.split('~')[0]}~${x.end}` : x.shift || '—').replace('~', ' ~ ');

/** 사람별 한 달 합계 */
export function byWorker(items) {
  const map = new Map();
  for (const x of items) {
    if (!map.has(x.key)) map.set(x.key, { key: x.key, days: [] });
    map.get(x.key).days.push(x);
  }
  return [...map.values()].map(w => {
    const last = w.days.at(-1), n = (...f) => w.days.filter(x => has(x, ...f)).length;
    return { ...w, worker: last.worker, center: last.center, company: last.company, rank: last.rank, job: last.job, count: w.days.length, late: n('late'), lateMin: sum(w.days, 'late'), early: n('early'), half: n('half'), needs: n(...NEEDS), ot: sum(w.days, 'ot'), over: sum(w.days, 'over'), holiday: w.days.filter(x => x.holiday).length, work: sum(w.days, 'work') };
  }).sort((a, b) => bySide(a, b) || (a.center || '').localeCompare(b.center || '', 'ko') || a.worker.localeCompare(b.worker, 'ko'));
}

export async function render(page, actions) {
  const editable = can('attendance.edit');
  const f = { view: 'cal', date: '', center: '', company: '', q: '', only: '', worker: '', need: '' };
  const onCal = () => f.view === 'cal' || f.view === 'week';
  let data = null, today = '', loaded = '', waiting = [], spots = null, seen = null;
  const drawn = new Map(); // 승인 요청 번호 → 이미 그린 지도 칸 (보기만 바꿀 때 다시 그리지 않게)

  // 휴대폰은 보기만: 엑셀 저장과 시트 연결은 PC 에서
  const sitesBtn = editable ? `<button type="button" class="btn" data-sites>${icon.pin}근무지 위치</button><button type="button" class="btn" data-shifts>${icon.clock}근무조 관리</button>` : '';
  const usageBtn = `<button type="button" class="btn" data-usage>앱 사용 현황</button>`;
  const urlBtn = `<button type="button" class="btn" data-app-url>${icon.link}앱설치주소공유</button>`;
  actions.innerHTML = isMobile() ? urlBtn + usageBtn + sitesBtn : `<button type="button" class="btn" data-app-pdf>${icon.down}앱설치메뉴얼</button>${urlBtn}${usageBtn}${sitesBtn}<button type="button" class="btn" data-xlsx>${icon.down}월간 근태 엑셀</button>${editable ? `<button type="button" class="btn" data-link>${icon.link}시트 연결</button>` : ''}`;
  actions.querySelector('[data-usage]').onclick = () => usage().catch(fail);
  actions.querySelector('[data-app-pdf]')?.addEventListener('click', installManual);
  actions.querySelector('[data-app-url]').onclick = async () => { await copyText(INSTALL_URL); toast('앱 설치 주소를 복사했습니다. 카톡에 붙여넣어 보내세요.'); };
  actions.querySelector('[data-xlsx]')?.addEventListener('click', excel);
  actions.querySelector('[data-link]')?.addEventListener('click', () => connect().catch(fail));
  actions.querySelector('[data-sites]')?.addEventListener('click', () => sites().catch(fail));
  actions.querySelector('[data-shifts]')?.addEventListener('click', () => shiftSetup(() => load(true)).catch(fail));

  /** 앱과 설문 가운데 무엇으로 찍는지 (12-29: 앱 출퇴근 통일) */
  async function usage() {
    const r = await api('/attendance/usage');
    const kind = x => (x.late ? 0 : !x.account ? 3 : x.survey && !x.app ? 1 : x.survey ? 2 : 4);
    const LABEL = [['시작일 뒤에도 설문', 'orange'], ['설문만 씀', 'orange'], ['앱과 설문 섞어 씀', 'navy'], ['앱 계정 없음', ''], ['앱만 씀', 'green']];
    const list = r.items.map(x => ({ ...x, kind: kind(x) })).sort((a, b) => a.kind - b.kind || a.name.localeCompare(b.name, 'ko')), n = k => list.filter(x => x.kind === k).length;
    const m = modal('앱 사용 현황', `<div style="display:flex;gap:6px;flex-wrap:wrap">${LABEL.map(([l, c], k) => (n(k) ? `<span class="pill ${c}">${l} ${n(k)}명</span>` : '')).join('')}</div>
      ${r.can_edit ? `<div style="display:flex;gap:8px;align-items:end;flex-wrap:wrap"><label class="field">앱으로만 찍는 날 (이 날부터)<input type="date" class="inp" name="start" value="${esc(r.start || '')}"></label><button type="button" class="btn" data-save>저장</button></div>` : ''}
      <span class="sub">시작일을 정하면 직원의 출퇴근 화면에 안내가 나오고, 그 뒤에도 설문을 쓰는 사람을 여기서 알려 줍니다. 급여가 빠지지 않게 설문 기록도 계속 계산합니다. 모두 앱으로 바뀌면 구글 설문의 응답 받기를 꺼 주세요.</span>
      <div class="scroll-x"><table class="t"><thead><tr><th>이름</th><th>소속</th><th>센터</th><th class="r">앱</th><th class="r">설문</th><th>상태</th></tr></thead><tbody>${list.map(x => `<tr><td><b>${esc(x.name)}</b></td><td>${esc(x.company || '')}</td><td>${esc(x.center || '')}</td><td class="r">${x.app}일</td><td class="r">${x.survey}일</td><td><span class="pill ${LABEL[x.kind][1]}">${LABEL[x.kind][0]}</span></td></tr>`).join('') || `<tr><td colspan="6" class="empty">최근 14일 기록이 없습니다.</td></tr>`}</tbody></table></div>`, { wide: true });
    m.el.querySelector('[data-save]')?.addEventListener('click', async () => { try { await api('/attendance/usage', { method: 'PUT', body: { start: m.el.querySelector('[name=start]').value } }); toast('저장했습니다.'); m.close(); usage().catch(fail); } catch (e) { showErrors(m.el, e); } });
  }

  // 그 달의 달력에 보이는 앞뒤 주 + 그 앞 7일(최근에 나온 사람 확인용)을 한 번에 받아 화면에서 나눔
  async function load(force) {
    const ym = (f.date || iso(new Date())).slice(0, 7);
    if (force || loaded !== ym) {
      if (editable) { spots = await api('/attendance/requests'); waiting = spots.items; }
      data = await api('/attendance', { query: { from: shiftDay(`${ym}-01`, -13), to: shiftDay(monthEnd(ym), 6) } });
      loaded = ym; today = data.today;
      if (!f.date) f.date = today;
    }
    draw();
  }
  const month = () => data.items.filter(x => x.date.startsWith(f.date.slice(0, 7)));
  const gone = () => data.removed.filter(x => x.work_date.startsWith(f.date.slice(0, 7)));
  const match = x => (!f.center || x.center === f.center) && (!f.company || x.company === f.company) && (!f.q || x.worker.toLowerCase().includes(f.q.toLowerCase()));

  function draw() {
    const s = data.sync, m = month();
    page.innerHTML = `
      ${waitBox()}${notice(s)}${gone().length ? `<div class="notice">${icon.doc}<div>이 달 기록 중 ${gone().length}건이 구글 시트에서 사라져 계산에서 빠졌습니다. 이름이나 시각을 고친 경우에도 이전 기록이 여기에 남습니다. <button type="button" class="btn link sm" data-gone style="height:auto;padding:0">목록 보기</button></div></div>` : ''}
      <section class="card"><div class="card-b" style="padding:14px 20px"><div class="filters m-at">
        <div class="seg" role="group" aria-label="보기">${[['cal', '월 달력'], ['week', '주 달력'], ['day', '일별 표'], ['month', '월별 표']].map(([k, l]) => `<button type="button" data-view="${k}" aria-pressed="${f.view === k}">${l}</button>`).join('')}</div>
        <div style="display:flex;gap:6px;align-items:center"><button type="button" class="btn sm" data-move="-1" aria-label="이전">‹</button>
          ${['day', 'week'].includes(f.view) ? `<input class="inp sm" type="date" name="date" value="${f.date}" aria-label="${f.view === 'week' ? '이 날짜가 든 주' : '날짜'}" style="width:150px">` : `<input class="inp sm" type="month" name="month" value="${f.date.slice(0, 7)}" aria-label="월" style="width:150px">`}
          <button type="button" class="btn sm" data-move="1" aria-label="다음">›</button><button type="button" class="btn sm" data-today>${{ day: '오늘', week: '이번 주' }[f.view] || '이번 달'}</button></div>${f.view === 'week' ? `<b class="io-range">${md(weekOf(f.date))} ~ ${md(shiftDay(weekOf(f.date), 6))}</b>` : ''}
        <select class="inp sm" name="center" aria-label="근무지" style="width:150px">${options(uniq(data.items.map(x => x.center)).map(x => ({ id: x, name: x })), f.center, { empty: '근무지 전체' })}</select>
        <select class="inp sm" name="company" aria-label="소속" style="width:150px">${options(sides(data.items).map(x => ({ id: x, name: x === '없음' ? '소속 없음' : x })), f.company, { empty: '소속 전체' })}</select>
        ${onCal() ? `<span style="width:200px"><select class="inp sm" name="worker" aria-label="직원">${options(staff(), f.worker, { empty: '직원 전체' })}</select></span>` : `<input class="inp sm" name="q" value="${esc(f.q)}" placeholder="이름 찾기" aria-label="이름 찾기" style="width:140px">`}
        <span class="spacer"></span>${s.at ? `<span class="sub">시트에서 받은 시각 ${esc(mdhm(s.at))}</span>` : ''}
      </div></div></section>
      <div data-body style="display:flex;flex-direction:column;gap:16px"></div>`;
    page.querySelectorAll('[data-view]').forEach(b => { b.onclick = () => { f.view = b.dataset.view; f.only = f.need = f.q = ''; draw(); }; });
    const go = date => { f.date = date; load().catch(fail); };
    page.querySelectorAll('[data-move]').forEach(b => {
      b.onclick = () => {
        const n = Number(b.dataset.move);
        if (f.view === 'day') return go(shiftDay(f.date, n));
        if (f.view === 'week') return go(shiftDay(f.date, n * 7));
        const [y, mm] = f.date.split('-').map(Number);
        go(iso(new Date(y, mm - 1 + n, 1)));
      };
    });
    page.querySelector('[data-today]').onclick = () => go(today);
    page.querySelector('[name=date]')?.addEventListener('change', e => e.target.value && go(e.target.value));
    page.querySelector('[name=month]')?.addEventListener('change', e => e.target.value && go(`${e.target.value}-01`));
    for (const k of ['center', 'company']) page.querySelector(`[name=${k}]`).onchange = e => { f[k] = e.target.value; body(m); };
    page.querySelector('[name=q]')?.addEventListener('input', e => { f.q = e.target.value.trim(); body(m); });
    const who = page.querySelector('[name=worker]');
    if (who) { who.onchange = () => { f.worker = who.value; body(m); }; combo(who, { placeholder: '직원 전체' }); }
    page.querySelector('[data-gone]')?.addEventListener('click', removed);
    page.querySelector('[data-open-link]')?.addEventListener('click', () => connect().catch(fail));
    page.querySelectorAll('[data-decide]').forEach(b => { b.onclick = async () => {
      const [id, v] = b.dataset.decide.split('|');
      if (v === '0' && !confirm('인정하지 않을까요? 이 기록은 근태에 들어가지 않습니다.')) return;
      try { await api(`/attendance/requests/${id}`, { method: 'POST', body: { approve: Number(v) } }); toast(v === '1' ? '인정했습니다.' : '인정하지 않았습니다.'); load(true); } catch (e) { fail(e); }
    }; });
    drawSpots();
    body(m);
  }

  /** 근무지 밖에서 누른 출퇴근. 인정하면 누른 시각으로 들어감 */
  function waitBox() {
    if (!waiting.length) return '';
    return `<section class="card"><div class="card-h"><h2>승인할 출퇴근</h2><span class="pill orange">${waiting.length}</span></div><div class="card-b m-list">${waiting.map(x => `<div class="m-card"><span class="m-row"><b class="m-cust">${esc(x.name)}${x.company ? ` · ${esc(x.company)}` : ''}</b><b>${esc(mdhm(x.punched_at))} ${x.kind === 'in' ? '출근' : '퇴근'}</b></span>
      <span class="sub">${x.place === 'out' ? `${esc(x.center)}에서 ${far(x.distance_m)}` : '위치 모름'}${x.accuracy_m != null ? ` · 휴대폰 오차 ${far(x.accuracy_m)}` : ` · ${NO_SPOT[x.why] || '휴대폰이 위치를 보내지 않았습니다'}`}</span><span>${esc(x.reason)}</span>${spotBox(x)}
      <span class="m-row"><button type="button" class="btn" data-decide="${x.id}|0">인정 안 함</button><button type="button" class="btn primary" data-decide="${x.id}|1">인정</button></span></div>`).join('')}</div></section>`;
  }

  /** 찍은 곳 지도 (12-31 사용자). 이번 위치가 없으면 그 전에 마지막으로 찍은 곳을 보여 주고 이번 위치가 아니라고 적음 */
  function spotBox(x) {
    const p = x.at || x.last;
    if (!p) return `<span class="sub">${x.accuracy_m != null ? '저장된 위치가 없어 지도를 보여 드릴 수 없습니다. 직원이 위치 저장에 동의하면 다음부터 나옵니다.' : '지도에 표시할 위치가 없습니다.'}</span>`;
    if (!spots.map_key) return '';
    return `${x.at ? '' : `<span class="sub o">이번에 찍은 위치가 아닙니다. 마지막으로 확인된 ${esc(mdhm(p.punched_at))} ${p.kind === 'in' ? '출근' : '퇴근'} 위치입니다.</span>`}<div class="dmap" data-map="spot" data-spot="${x.id}"></div>`;
  }
  /** 화면에 보일 때 그림 (지도 사용량을 아끼려고) */
  function drawSpots() {
    seen?.disconnect();
    seen = new IntersectionObserver(list => list.forEach(({ isIntersecting, target: el }) => {
      if (!isIntersecting) return;
      seen.unobserve(el);
      drawn.set(el.dataset.spot, el);
      const x = waiting.find(w => String(w.id) === el.dataset.spot), p = x.at || x.last, lat = Number(p.lat), lng = Number(p.lng);
      const near = spots.sites.map(s => ({ name: s.name, lat: Number(s.lat), lng: Number(s.lng), radius: Number(s.radius_m) })).sort((a, b) => gap(a, lat, lng) - gap(b, lat, lng))[0];
      drawSpotMap(el, spots.map_key, { lat, lng, accuracy: Number(p.accuracy_m) || 0, name: `${x.name} ${x.at ? mdhm(p.punched_at).split(' ').pop() : mdhm(p.punched_at)}` }, near);
    }));
    page.querySelectorAll('[data-spot]').forEach(el => { const old = drawn.get(el.dataset.spot); if (old) el.replaceWith(old); else seen.observe(el); });
  }

  function notice(s) {
    const btn = editable && !isMobile() ? ' <button type="button" class="btn link sm" data-open-link style="height:auto;padding:0">시트 연결 열기</button>' : '';
    if (!s.connected && !s.at) return `<div class="notice navy">${icon.link}<div>아직 구글 시트와 연결되지 않았습니다. 연결하면 출퇴근 기록이 자동으로 들어옵니다.${btn}</div></div>`;
    if (s.stale) return `<div class="notice">${icon.clock}<div>구글 시트에서 1시간 넘게 새 소식이 없습니다. 마지막으로 받은 시각은 ${esc(mdhm(s.at))}입니다.${btn}</div></div>`;
    if (s.skipped) return `<div class="notice">${icon.clock}<div>시트에서 이름·시각·출퇴근을 읽지 못한 줄이 ${s.skipped}개 있습니다. 시트의 그 줄을 확인해 주세요.</div></div>`;
    return '';
  }

  const body = m => (onCal() ? calendar() : f.view === 'day' ? day(m) : monthly(m));

  /** 달력에서 고를 직원: 받아 온 기간에 나온 사람과 휴가인 사람 */
  function staff() {
    const map = new Map();
    for (const x of [...(data.leaves || []), ...data.items]) map.set(x.key, `${x.worker}${x.company && x.company !== '없음' ? ` · ${x.company}` : ''}`);
    if (f.worker && !map.has(f.worker)) map.set(f.worker, f.worker);
    return [...map].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }

  /** 달력 (12-30 사용자: 입출고 화면과 같이) */
  function calendar() {
    staffCalendar(page.querySelector('[data-body]'), {
      data, f, today, small: isMobile(), match, table: records,
      open: async (key, date) => {
        if (!date.startsWith(f.date.slice(0, 7))) { f.date = date; try { await load(); } catch (e) { return fail(e); } } // 앞뒤 달의 날
        person(byWorker(month()).find(w => w.key === key));
      },
      sheet: date => { f.view = 'day'; f.need = ''; f.date = date; load().catch(fail); },
    });
  }

  function day(m) {
    const box = page.querySelector('[data-body]');
    const all = data.items.filter(x => x.date === f.date && match(x));
    const n = (...k) => all.filter(x => has(x, ...k)).length;
    const ONLY = { late: x => has(x, 'late'), early: x => has(x, 'early', 'half'), needs: x => has(x, ...NEEDS), ot: x => x.ot || x.over };
    const list = ONLY[f.only] ? all.filter(ONLY[f.only]) : all;
    const mm = m.filter(match), ym = Number(f.date.slice(5, 7));
    // 최근 7일 안에 나왔는데 이 날 기록이 없는 사람
    const here = new Set(all.map(x => x.key)), from = shiftDay(f.date, -7);
    const absent = !all.length || f.date > today ? [] : byWorker(data.items.filter(x => x.date >= from && x.date < f.date && match(x))).filter(w => !here.has(w.key));
    const away = Object.fromEntries((data.leaves || []).filter(x => x.date === f.date).map(x => [x.key, x.kind]));
    const late = byWorker(mm).filter(w => w.late).sort((a, b) => b.late - a.late || b.lateMin - a.lateMin).slice(0, 5);
    const kpi = (key, label, value, sub, warn) => `<button type="button" class="kpi${warn ? ' warn' : ''}" data-only="${key}" aria-pressed="${f.only === key}" style="text-align:left;${key && f.only === key ? 'outline:2px solid var(--navy)' : ''}"><span class="l">${label}</span><span class="v">${value}<small>명</small></span><span class="sub">${sub}</span></button>`;
    box.innerHTML = `<div class="kpis" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
      ${kpi('', '출근', all.length, n('working') ? `근무 중 ${n('working')}명` : '하루 근무 인원')}
      ${kpi('late', '지각', n('late'), n('late') ? `합계 ${dur(sum(all, 'late'))}` : '없음', n('late'))}
      ${kpi('early', '조기퇴근·반차', n('early', 'half'), n('half') ? `반차 ${n('half')}명 포함` : '근무조 끝보다 일찍', n('early'))}
      ${kpi('needs', '확인 필요', n(...NEEDS), '기록이 빠졌거나 잘못 고름', n(...NEEDS))}
      ${kpi('ot', '추가근무', all.filter(x => x.ot).length, sum(all, 'ot') ? `이 날 ${dur(sum(all, 'ot'))}` : '신청 없음')}
      <div class="kpi dark"><span class="l">${ym}월 추가근무 누적</span><span class="v">${hours(sum(mm, 'ot')).toLocaleString('ko-KR')}<small>시간</small></span><span class="sub">신청한 시간만</span></div></div>
    <div class="split"><section class="card list"><div class="card-h"><h2>${md(f.date)} (${weekday(f.date)}) 직원별 출퇴근</h2><span class="sub">${list.length}명 · 줄을 누르면 한 달 기록</span></div>
      ${list.length ? records(list) : `<div class="empty">${all.length ? '이 조건에 맞는 직원이 없습니다.' : '이 날 출퇴근 기록이 없습니다.'}</div>`}</section>
    <aside style="flex:1 1 280px;min-width:0;display:flex;flex-direction:column;gap:16px">
      ${headcount(all)}
      ${absent.length ? `<section class="card"><div class="card-h"><h2>기록 없는 직원</h2><span class="pill orange">${absent.length}</span></div><div class="card-b" style="gap:8px">${absent.map(w => `<div style="display:flex;gap:8px"><span style="flex:1">${esc(w.worker)} <span class="sub">${esc(w.center || '')}</span></span>${away[w.key] ? `<span class="pill violet">${LEAVE[away[w.key]]}</span>` : `<span class="sub">마지막 ${md(w.days.at(-1).date)}</span>`}</div>`).join('')}<span class="sub">최근 7일 안에 나온 사람 기준입니다. 쉬는 날인 사람도 들어 있을 수 있습니다.</span></div></section>` : ''}
      <section class="card"><div class="card-h"><h2>${ym}월 지각 많은 순</h2></div><div class="card-b" style="gap:8px">${late.map(w => `<div style="display:flex;gap:8px"><span style="flex:1">${esc(w.worker)} <span class="sub">${esc(w.center || '')}</span></span><b style="${w.late >= 3 ? 'color:var(--orange)' : ''}">${w.late}회</b><span class="sub">${w.lateMin}분</span></div>`).join('') || '<span class="sub">지각이 없습니다.</span>'}</div></section>
    </aside></div>`;
    box.querySelectorAll('[data-only]').forEach(b => { b.onclick = () => { f.only = f.only === b.dataset.only ? '' : b.dataset.only; day(m); }; });
    bindRows(box, m);
  }

  /** 하루의 직원별 기록. 줄마다 data-w */
  const records = list => isMobile() ? `<div class="m-list" style="padding:12px">${list.map(x => card(x, `<b class="m-cust">${esc(x.worker)}</b>`, [x.center, x.company === '없음' ? '' : x.company, shiftText(x)])).join('')}</div>`
    : `<div class="scroll-x"><table class="t"><thead><tr><th>직원</th><th>근무지</th><th>근무조</th><th>출근</th><th>퇴근</th><th>상태</th><th>추가근무</th><th>요청사항</th></tr></thead><tbody>
      ${list.map(x => `<tr class="click" data-w="${esc(x.key)}"><td><div class="stack"><b>${esc(x.worker)}</b><span class="sub">${esc([x.company === '없음' ? '소속 없음' : x.company, x.job].filter(Boolean).join(' · '))}</span></div></td><td>${esc(x.center || '—')}</td><td>${esc(shiftText(x))}</td><td>${x.in || '—'}</td><td>${x.out || '—'}</td><td>${pills(x)}${x.why ? `<span class="sub o">${esc(x.why)}</span>` : ''}</td><td>${x.ot ? `<b>${dur(x.ot)}</b> ` : ''}${x.ot && askCell(x, true) === '—' ? '' : askCell(x, true)}</td><td class="wrap">${esc(x.note || '')}</td></tr>`).join('')}
      </tbody></table></div>`;

  /** 휴대폰: 하루 기록 한 장 */
  function card(x, title, info, tag = 'button') {
    return `<${tag} class="m-card"${tag === 'button' ? ` type="button" data-w="${esc(x.key)}"` : ''}><span class="m-row">${title}<b class="m-time">${x.in || '—'} ~ ${x.out || '—'}</b></span>
      <span class="sub">${esc(info.filter(Boolean).join(' · '))}</span><span class="m-row" style="flex-wrap:wrap">${pills(x)}${x.ot || x.over || x.survey || x.asks.length ? `<span class="sub">추가근무</span>${x.ot ? `<b>${dur(x.ot)}</b> ` : ''}${askCell(x, true)}` : ''}</span>
      ${x.why || x.note ? `<span class="sub">${esc([x.why, x.note].filter(Boolean).join(' · '))}</span>` : ''}</${tag}>`;
  }

  /** 소속별 × 근무지별 인원 (협력사 인건비 확인용) */
  function headcount(all) {
    if (!all.length) return '';
    const centers = uniq(all.map(x => x.center)), companies = sides(all);
    const cnt = (c, p) => all.filter(x => (c == null || x.center === c) && (p == null || x.company === p)).length;
    const row = (label, p, tag = 'td') => `<tr><${tag}>${esc(label)}</${tag}>${centers.map(c => `<td class="r">${cnt(c, p) || '—'}</td>`).join('')}<td class="r"><b>${cnt(null, p)}</b></td></tr>`;
    return `<section class="card"><div class="card-h"><h2>소속별 인원</h2></div><div class="scroll-x"><table class="t"><thead><tr><th>소속</th>${centers.map(c => `<th class="r">${esc(c)}</th>`).join('')}<th class="r">합계</th></tr></thead><tbody>${companies.map(p => row(p === '없음' ? '소속 없음' : p, p)).join('')}</tbody><tfoot>${row('합계', null)}</tfoot></table></div></section>`;
  }

  function mark(x) {
    if (!x) return '';
    const [t, c, label] = has(x, ...NEEDS) ? ['!', 'orange', '확인 필요'] : has(x, 'late') ? ['지', 'orange', '지각'] : has(x, 'early') ? ['조', 'orange', '조기퇴근'] : has(x, 'half') ? ['반', 'navy', '반차'] : x.holiday ? ['휴', 'violet', '휴일특근'] : x.ot ? ['추', 'teal', '추가근무'] : ['○', 'green', has(x, 'working') ? '근무 중' : '정상'];
    return `<span class="pill ${c}" style="padding:2px 6px" title="${label} · ${x.in || '—'} ~ ${x.out || '—'}">${t}</span>`;
  }

  function monthly(m) {
    const box = page.querySelector('[data-body]');
    const list = byWorker(m.filter(match)), ym = f.date.slice(0, 7);
    const days = Array.from({ length: Number(monthEnd(ym).slice(8)) }, (_, i) => `${ym}-${pad(i + 1)}`);
    const T = (k) => list.reduce((a, w) => a + w[k], 0);
    const stick = 'position:sticky;left:0;z-index:1;background:';
    box.innerHTML = `<section class="card"><div class="card-h"><h2>${Number(ym.slice(5))}월 직원별 근태</h2><span class="sub">○ 정상 · 추 추가근무 · 휴 휴일특근 · 지 지각 · 조 조기퇴근 · 반 반차 · ! 확인 필요</span></div>
      ${list.length && isMobile() ? `<div class="m-list" style="padding:12px">${list.map(w => `<button type="button" class="m-card" data-w="${esc(w.key)}"><span class="m-row"><b class="m-cust">${esc(w.worker)}</b><b>${w.count}일</b></span><span class="sub">${esc([w.center, w.company === '없음' ? '' : w.company].filter(Boolean).join(' · '))} · 인정 ${hours(w.work)}시간</span>
        ${w.late || w.early || w.needs || w.ot || w.holiday ? `<span class="m-row" style="flex-wrap:wrap">${w.late ? `<span class="pill orange">지각 ${w.late}회</span>` : ''}${w.early ? `<span class="pill orange">조기퇴근 ${w.early}회</span>` : ''}${w.needs ? `<span class="pill orange">확인 필요 ${w.needs}일</span>` : ''}${w.ot ? `<span class="pill teal">추가근무 ${dur(w.ot)}</span>` : ''}${w.holiday ? `<span class="pill violet">휴일특근 ${w.holiday}일</span>` : ''}</span>` : ''}</button>`).join('')}</div>`
      : list.length ? `<div class="scroll-x"><table class="t"><thead><tr><th style="${stick}var(--th)">직원</th><th class="r">출근일</th><th class="r">지각</th><th class="r">조기퇴근</th><th class="r">확인 필요</th><th class="r">추가근무</th><th class="r">휴일특근</th><th class="r">인정 시간</th>${days.map(x => `<th style="padding:10px 4px;text-align:center;${['토', '일'].includes(weekday(x)) ? 'color:var(--orange)' : ''}">${Number(x.slice(8))}<br>${weekday(x)}</th>`).join('')}</tr></thead><tbody>
      ${list.map(w => { const at = Object.fromEntries(w.days.map(x => [x.date, x])); return `<tr class="click" data-w="${esc(w.key)}"><td style="${stick}#fff"><div class="stack"><b>${esc(w.worker)}</b><span class="sub">${esc([w.center, w.company === '없음' ? '소속 없음' : w.company].filter(Boolean).join(' · '))}</span></div></td><td class="r">${w.count}일</td><td class="r">${w.late ? `<b style="color:var(--orange)">${w.late}회</b> <span class="sub">${w.lateMin}분</span>` : '—'}</td><td class="r">${w.early ? `${w.early}회` : '—'}</td><td class="r">${w.needs ? `<span class="sub o">${w.needs}일</span>` : '—'}</td><td class="r">${dur(w.ot)}</td><td class="r">${w.holiday ? `${w.holiday}일` : '—'}</td><td class="r">${hours(w.work)}시간</td>${days.map(x => `<td style="padding:8px 2px;text-align:center">${mark(at[x])}</td>`).join('')}</tr>`; }).join('')}
      </tbody><tfoot><tr><td style="${stick}var(--th)">합계 ${list.length}명</td><td class="r">${T('count')}일</td><td class="r">${T('late')}회</td><td class="r">${T('early')}회</td><td class="r">${T('needs')}일</td><td class="r">${dur(T('ot'))}</td><td class="r">${T('holiday')}일</td><td class="r">${hours(T('work'))}시간</td>${days.map(x => `<td style="padding:8px 2px;text-align:center">${list.filter(w => w.days.some(y => y.date === x)).length || ''}</td>`).join('')}</tr></tfoot></table></div>` : '<div class="empty">이 달 출퇴근 기록이 없습니다.</div>'}</section>
      <span class="sub">인정 시간 = 근무조 시작부터 퇴근까지에서 휴게시간(8시간 넘으면 1시간, 4시간 넘으면 30분)과 신청하지 않은 연장을 뺀 시간입니다. 출근이나 퇴근 기록이 없는 날은 0으로 셉니다.</span>`;
    bindRows(box, m);
  }

  function bindRows(box, m) {
    box.querySelectorAll('[data-w]').forEach(tr => { tr.onclick = () => person(byWorker(m).find(w => w.key === tr.dataset.w)); });
  }

  function removed() {
    modal('시트에서 사라진 기록', `<div class="scroll-x"><table class="t"><thead><tr><th>출퇴근 시각</th><th>직원</th><th>구분</th><th>근무지</th><th>사라진 시각</th></tr></thead><tbody>${gone().map(x => `<tr><td>${esc(mdhm(x.scanned_at))}</td><td><b>${esc(x.worker)}</b></td><td>${x.kind === 'in' ? '출근' : '퇴근'}</td><td>${esc(x.center || '—')}</td><td>${esc(mdhm(x.removed_at))}</td></tr>`).join('')}</tbody></table></div>
      <span class="sub">실수로 지웠다면 구글 시트에서 되살려 주세요. 10분 안에 다시 계산에 들어갑니다. 누가 지웠는지는 시트의 파일 › 버전 기록에서 볼 수 있습니다.</span>`, { wide: true });
  }

  /** 명세서 공개까지 끝난 급여 (12-29 사용자: 주황색으로 맨 위에) */
  function settled(key) {
    const ym = f.date.slice(0, 7), list = (data.paid?.[key] || []).filter(x => x.to >= `${ym}-01` && x.from <= monthEnd(ym)); // 앞뒤 주도 함께 읽어 와서
    return list.length ? `<div class="notice" style="margin-bottom:12px;align-items:center;flex-wrap:wrap"><span class="pill" style="background:#EA580C;color:#fff;font-size:14px;padding:5px 14px">정산완료</span><div>${list.map(x => `<div><b>${md(x.from)} ~ ${md(x.to)}</b> 근무분 · ${md(x.pay_on)} 지급 · 급여명세서 ${md(x.sent)} 발송</div>`).join('')}</div></div>` : '';
  }

  function person(w) {
    if (!w) return;
    let typed = false;
    const id = !isMobile() && data.users[w.key], ym = f.date.slice(0, 7); // 고치기는 PC에서, 직원 등록이 있는 사람만
    const kpis = days => {
      const x = byWorker(days)[0] || { count: 0, late: 0, lateMin: 0, work: 0 }, off = sum(days.filter(y => y.off), 'work');
      return [['출근', `${x.count}일`], ['지각', `${x.late}회 ${x.lateMin ? `(${x.lateMin}분)` : ''}`], ['연장', dur(sum(days.filter(y => !y.off), 'ot'))], ['토·휴일', dur(off)], ['근무시간', dur(x.work)]].map(([l, v]) => `<div class="kpi" style="padding:12px"><span class="l">${l}</span><b>${v}</b></div>`).join('');
    };
    const box = modal(`${w.worker} · ${Number(ym.slice(5))}월 일자별 현황`, `${settled(w.key)}<div class="kpis" style="grid-template-columns:repeat(${isMobile() ? 2 : 5},1fr);gap:8px">${kpis(w.days)}</div>
      ${isMobile() ? `<div class="m-list">${[...w.days].reverse().map(x => card(x, `<b class="m-cust">${md(x.date)} (${weekday(x.date)})</b>`, [x.center, shiftText(x)], 'div')).join('')}</div>` : '<div data-table></div>'}
      <span class="sub" data-note>${WORK_NOTE} 잘못된 기록은 구글 시트에서 고치면 10분 안에 여기에도 바뀝니다(최근 100일 기록). "고침"은 ERP에서 출퇴근·연장을 고친 날이고, 시트가 다시 들어와도 고친 값이 그대로입니다.${!editable || isMobile() || id ? '' : w.key === data.me ? ' 본인 시간은 다른 수석이나 대표가 고칩니다.' : ' 직원 등록이 없는 사람은 ERP에서 시간을 고칠 수 없습니다.'}</span>`,
      { wide: true, footer: id ? `<button type="button" class="btn" data-hours style="margin-right:auto">근무시간 정하기${fixedHours(w.key) ? ` (${fixedHours(w.key)})` : ''}</button><button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-edit>출퇴근·연장 고치기</button>` : '', canClose: () => !typed || confirm('적던 내용을 버리고 닫을까요?') });
    if (isMobile()) return;
    box.el.style.maxWidth = '1400px';
    const mine = () => month().filter(x => x.key === w.key), reopen = () => { typed = false; box.close(); person(byWorker(month()).find(x => x.key === w.key)); };
    /** 보기와 고치기가 같은 표 (12-28 사용자) */
    const show = edit => {
      const shape = list => list.map(x => ({ ...x, raw: x, dayOff: x.off, late: x.late + x.early, ot: x.off ? 0 : x.ot, off: x.off ? x.work : 0, auto: x.off ? x.work : x.ot, shift: `${esc(shiftText(x))}<div class="sub">${esc(x.center || '')}</div>`,
        tail: [pills({ ...x, fix: null }), x.why ? `<span class="sub o">${esc(x.why)}</span>` : '', x.note ? `<div class="sub">${esc(x.note)}</div>` : ''].filter(Boolean).join(' ') }));
      const send = more => api('/attendance/days', { method: 'PUT', body: { user_id: id, from: `${ym}-01`, to: monthEnd(ym), ...more } });
      dayTable(box.el.querySelector('[data-table]'), {
        edit, from: `${ym}-01`, to: monthEnd(ym), holidays: data.holidays, rows: () => shape(mine()), shift: true, labels: { tail: '상태·요청사항' },
        ask: { name: w.worker, leave: box.close }, fresh: edit ? () => load(true) : async () => { await load(true); reopen(); }, cancel: reopen,
        preview: async items => shape((await send({ items, preview: 1 })).items),
        painted: rows => { box.el.querySelector('.kpis').innerHTML = kpis(rows.filter(x => x.raw).map(x => x.raw)); },
        save: async b => { await send(b); await load(true); reopen(); toast(`${b.items.length}일을 고쳤습니다.`); },
      });
    };
    show(false);
    box.el.querySelector('[data-hours]')?.addEventListener('click', () => workHours(w, id, ym, reopen));
    box.el.querySelector('[data-edit]')?.addEventListener('click', () => {
      box.el.querySelector('.mf').remove();
      box.el.querySelector('[data-note]').remove();
      box.el.querySelector('.mb').addEventListener('input', () => { typed = true; });
      show(true);
    });
  }

  const clock = m => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
  /** 오늘 쓰는 정해진 근무시간. 없으면 빈 글자 */
  const fixedHours = key => { const x = (data.hours?.[key] || []).filter(h => h[0] <= today).at(-1); return x?.[1] != null ? `${clock(x[1])}~${clock(x[2])}` : ''; };

  /** 설문에 맞는 근무조가 없는 직원의 정해진 근무시간 (12-28 사용자) */
  function workHours(w, id, ym, done) {
    const list = data.hours?.[w.key] || [], last = list.at(-1), now = last?.[3] ? null : last; // 지정 근무조는 직원 등록에서 바꿈
    const m = modal(`${w.worker} 근무시간 정하기`, `<form style="display:grid;gap:14px"><span class="sub">설문에서 고른 근무조 대신 이 시간으로 지각과 근무시간을 계산합니다. 정한 시간 밖은 연장으로 세지 않습니다. 요청사항에 더 늦은 출근을 적은 날은 그 시각부터 셉니다.</span>
      ${list.length ? `<div>${list.map(h => `<div class="sub">${esc(h[0])}부터 ${h[1] == null ? '설문의 근무조' : `${clock(h[1])} ~ ${clock(h[2])}${h[3] ? ' (직원 등록에서 지정한 근무조)' : ''}`}</div>`).join('')}</div>` : ''}
      <div class="grid g3"><label class="field">시작<input class="inp" name="start" value="${now?.[1] != null ? clock(now[1]) : ''}" placeholder="예: 17:00" autocomplete="off"></label><label class="field">끝<input class="inp" name="end" value="${now?.[1] != null ? clock(now[2]) : ''}" placeholder="예: 21:00" autocomplete="off"></label><label class="field">언제부터<input class="inp" type="date" name="from" value="${now?.[0] || `${ym}-01`}" required></label></div>
      <span class="sub">설문의 근무조로 되돌리려면 시작과 끝을 비우고 저장하세요. 확정한 급여와 도급비 금액은 바뀌지 않습니다.</span></form>`,
    { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const form = m.el.querySelector('form'), b = m.el.querySelector('[data-ok]');
    form.onsubmit = async ev => {
      ev.preventDefault();
      b.disabled = true;
      try { await api('/attendance/hours', { method: 'PUT', body: { user_id: id, ...formData(form) } }); await load(true); } catch (e) { b.disabled = false; return showErrors(m.el, e); }
      m.close(); done(); toast('근무시간을 저장하고 다시 계산했습니다.');
    };
    b.onclick = () => form.requestSubmit();
  }

  function excel() {
    const m = month().filter(match), list = byWorker(m), ym = f.date.slice(0, 7);
    if (!list.length) return toast('내려받을 기록이 없습니다.', true);
    const line = { sz: 10, bd: 'tttt', h: 'center' };
    const H = a => a.map(v => ({ v, s: { ...line, b: true, bg: 'B4C6E7' } }));
    const state = x => [...x.flags.map(k => FLAG[k][0]), x.holiday && '휴일특근'].filter(Boolean).join(', ') || '정상';
    // 시간은 소수로 (1시간 30분 = 1.5). 숫자 칸이라 엑셀에서 합계를 낼 수 있음
    const h = v => ({ v: v ? Math.round(v / 0.6) / 100 : '', s: { ...line, f: '0.00' } });
    const row = a => a.map(v => v && typeof v === 'object' ? v : { v: v ?? '', s: line });
    // makeFormBook 은 줄·열 번호가 1부터
    const sheet = (name, widths, rows) => ({ name, widths, heights: [], merges: [], landscape: true, titles: 1, cells: [null, ...rows.map(r => [null, ...r])] });
    const book = makeFormBook([
      sheet('직원별 합계', [12, 12, 14, 18, 9, 9, 11, 10, 8, 10, 12, 12, 10, 12],
        [H(['직원', '근무지', '소속', '근무 형태', '출근일', '지각(회)', '지각(분)', '조기퇴근', '반차', '확인 필요', '추가근무(시간)', '미신청 연장(시간)', '휴일특근', '인정 시간']),
          ...list.map(w => row([w.worker, w.center, w.company, w.job, w.count, w.late, w.lateMin, w.early, w.half, w.needs, h(w.ot), h(w.over), w.holiday, h(w.work)]))]),
      sheet('일별 내역', [12, 6, 12, 12, 14, 18, 14, 9, 9, 18, 9, 12, 12, 12, 30],
        [H(['날짜', '요일', '직원', '근무지', '소속', '근무 형태', '근무조', '출근', '퇴근', '상태', '지각(분)', '추가근무(시간)', '미신청 연장(시간)', '인정 시간', '요청사항']),
          ...m.map(x => row([x.date, weekday(x.date), x.worker, x.center, x.company, x.job, shiftText(x), x.in, x.out, state(x), x.late, h(x.ot), h(x.over), h(x.work), x.note]))]),
    ]);
    download(book, `근태 관리_${ym}.xlsx`);
  }

  /** 앱 출퇴근의 '센터 안·밖'을 가르는 근무지 위치 */
  async function sites() {
    const r = await api('/attendance/sites');
    const rest = r.names.filter(n => !r.items.some(x => x.name === n));
    const m = modal('근무지 위치', `<p class="sub" style="margin:0">앱에서 누른 위치가 근무지 반경 안이면 바로 인정됩니다.</p>
      <div class="field">반경 밖이거나 위치를 모를 때<div class="seg" role="group" aria-label="반경 밖일 때">${[[1, '승인받아야 인정'], [0, "인정하고 '센터 밖' 표시"]].map(([v, l]) => `<button type="button" data-rule="${v}" aria-pressed="${!!v === r.approval}">${l}</button>`).join('')}</div></div>
      <div class="m-list">${r.items.map(x => `<button type="button" class="m-card" data-s="${x.id}"><span class="m-row"><b class="m-cust">${esc(x.name)}</b><span class="sub">${Number(x.active) ? `반경 ${x.radius_m}m` : '사용 안 함'}</span></span>${x.address ? `<span class="sub">${esc(x.address)}</span>` : ''}
        ${x.source === 'address' ? '<span class="sub o">주소로 찾은 위치라 건물과 다를 수 있습니다. 눌러서 확인해 주세요.</span>' : ''}${Number(x.in_count) || Number(x.out_count) ? `<span class="sub">최근 30일: 반경 안 ${x.in_count}회${x.in_distance != null ? ` (평균 거리 ${x.in_distance}m, 휴대폰 오차 ${x.in_accuracy ?? '-'}m)` : ''}, 승인 요청 ${x.out_count}회</span>` : ''}</button>`).join('') || '<div class="empty">아직 등록한 근무지가 없습니다. 지금은 앱에서 찍으면 모두 위치 모름으로 남습니다.</div>'}</div>
      ${rest.length ? `<span class="sub">설문에 있는 근무지 중 등록 안 된 곳: ${esc(rest.join(', '))}</span>` : ''}`, { footer: `<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-add>${icon.plus}근무지 추가</button>` });
    m.el.querySelectorAll('[data-rule]').forEach(b => { b.onclick = async () => { try { await api('/attendance/sites/rule', { method: 'PUT', body: { approval: Number(b.dataset.rule) } }); m.close(); toast('저장했습니다.'); sites().catch(fail); } catch (e) { fail(e); } }; });
    const form = x => { m.close(); siteForm(x, rest); };
    m.el.querySelectorAll('[data-s]').forEach(b => { b.onclick = () => form(r.items.find(x => String(x.id) === b.dataset.s)); });
    m.el.querySelector('[data-add]').onclick = () => form(null);
  }
  function siteForm(x, rest) {
    let here = false;
    const m = modal(x ? '근무지 수정' : '근무지 추가', `<form class="grid" data-f>
      <label class="field">근무지 이름 (설문의 이름과 같게)<input class="inp" name="name" list="site-names" value="${esc(x?.name || '')}"><datalist id="site-names">${rest.map(n => `<option value="${esc(n)}">`).join('')}</datalist></label>
      <label class="field">주소<input class="inp" name="address" value="${esc(x?.address || '')}" placeholder="도로명 주소"></label>
      <label class="field">좌표 (위도, 경도)<input class="inp" name="point" value="${x ? `${Number(x.lat)}, ${Number(x.lng)}` : ''}" placeholder="비우면 주소로 찾습니다"></label>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn" data-here>${icon.pin}지금 위치로</button><button type="button" class="btn" data-map>지도에서 확인</button></div>
      <span class="sub" data-at>직원이 출퇴근을 찍는 자리에서 휴대폰으로 [지금 위치로]를 누르면 가장 정확합니다.</span>
      <label class="field">인정할 반경 (m)<input class="inp num" name="radius_m" inputmode="numeric" value="${x?.radius_m || 50}"></label>
      ${x ? `<label class="ck"><input type="checkbox" name="active"${Number(x.active) ? ' checked' : ''}> 사용</label>` : ''}</form>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const form = m.el.querySelector('[data-f]'), note = m.el.querySelector('[data-at]');
    m.el.querySelector('[data-here]').onclick = async () => {
      note.textContent = '위치를 확인하는 중입니다…';
      try {
        const at = await position();
        form.point.value = `${at.lat.toFixed(6)}, ${at.lng.toFixed(6)}`; here = true;
        note.textContent = `지금 위치를 넣었습니다 (오차 약 ${at.accuracy}m).${at.accuracy > 30 ? ' 오차가 크니 바깥이나 창가에서 다시 눌러 주세요.' : ''}`;
      } catch (e) { note.textContent = e.message; }
    };
    const point = () => { const p = form.point.value.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/); return p ? { lat: Number(p[1]), lng: Number(p[2]) } : null; };
    const first = form.point.value;
    form.point.oninput = () => { here = false; };
    // 주소를 바꾸면 예전 좌표를 비워 새 주소로 찾게 함
    form.address.oninput = () => { if (form.point.value === first && first) { form.point.value = ''; note.textContent = '주소를 바꿔 좌표를 비웠습니다. 저장하면 새 주소로 찾습니다.'; } };
    m.el.querySelector('[data-map]').onclick = () => {
      const p = point();
      if (!p) return toast('좌표가 비어 있습니다. 먼저 저장하면 주소로 찾습니다.', true);
      window.open(`https://map.kakao.com/link/map/${encodeURIComponent(form.name.value.replace(/[,/]/g, ' ') || '근무지')},${p.lat},${p.lng}`, '_blank', 'noopener');
    };
    m.el.querySelector('[data-ok]').onclick = async () => {
      const p = point();
      if (form.point.value.trim() && !p) return showErrors(form, { fields: { point: '37.123456, 127.123456 처럼 적어 주세요.' } });
      try { await api(x ? `/attendance/sites/${x.id}` : '/attendance/sites', { method: x ? 'PUT' : 'POST', body: { ...formData(form), ...(p && form.point.value !== first ? { ...p, source: here ? 'here' : 'manual' } : {}) } }); m.close(); toast('저장했습니다.'); sites().catch(fail); } catch (e) { showErrors(form, e); }
    };
  }

  async function connect() {
    const s = await api('/attendance/settings');
    const c = s.sync;
    const m = modal('구글 시트 연결', `
      <div class="notice navy">${icon.link}<div>${c.connected ? (c.at ? `<b>${esc(c.title || '구글 시트')}</b>와 연결되어 있습니다. 마지막으로 받은 시각 ${esc(mdhm(c.at))}` : '연결 코드를 만들었고, 시트에서 첫 전송을 기다리고 있습니다.') : '시트를 공개하지 않아도 됩니다. 구글이 ERP로 기록을 보내고, 새 출퇴근이 등록될 때와 10분마다 맞춰집니다.'}</div></div>
      <section><b>연결 방법</b> <span class="sub">시트를 볼 수 있는 구글 계정으로 한 번만 합니다</span>
        <ol style="margin:8px 0 0;padding-left:20px;line-height:1.9">
          <li>출퇴근 시트의 주소를 붙여넣고 코드를 복사합니다.${c.connected ? ' <span class="sub">새로 만들면 이전 코드는 멈춥니다</span>' : ''}
            <form data-s style="display:flex;gap:6px;align-items:flex-start;margin:4px 0"><label class="field" style="flex:1"><input class="inp sm" name="sheet" value="${s.sheet_id ? `https://docs.google.com/spreadsheets/d/${esc(s.sheet_id)}/edit` : ''}" placeholder="https://docs.google.com/spreadsheets/d/..." aria-label="구글 시트 주소"></label><button class="btn sm primary" data-key>${c.connected ? '새 코드 복사' : '코드 복사'}</button></form></li>
          <li><a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">구글 Apps Script 새 프로젝트</a>를 엽니다. 시트 안의 Apps Script가 아닙니다.</li>
          <li>적혀 있던 글을 모두 지우고 붙여넣은 뒤 저장합니다.</li>
          <li>위쪽 함수 목록에서 <b>bpErpConnect</b>를 고르고 <b>실행</b>을 누릅니다.</li>
          <li>구글이 권한을 물으면 허용합니다. "확인하지 않은 앱"이 나오면 고급 › 이동을 누릅니다.</li>
        </ol>
        <textarea class="inp" data-code readonly rows="5" hidden style="margin-top:8px;font-family:monospace;font-size:12px" aria-label="연결 코드"></textarea>
        <span class="sub">코드 안에 연결 키가 들어 있습니다. 카톡이나 메일로 보내거나 이 프로젝트를 공유하지 마세요.</span></section>
      <section style="border-top:1px solid var(--line);padding-top:14px"><b>판정 기준</b><form class="grid g2" data-f style="margin-top:8px">
        <label class="field">지각 봐주는 시간 (분)<input class="inp num" name="late_grace" inputmode="numeric" value="${s.grace.late_grace}"></label>
        <label class="field">조기퇴근 봐주는 시간 (분)<input class="inp num" name="early_grace" inputmode="numeric" value="${s.grace.early_grace}"></label>
        <label class="field">근무를 세기 시작하는 시각<input class="inp num" name="work_from" value="${pad(Math.floor(s.grace.work_from / 60))}:${pad(s.grace.work_from % 60)}"></label></form>
        <span class="sub">0이면 1분만 늦어도 지각입니다. 바꾸면 지난 기록에도 같은 기준이 적용됩니다.<br>시작하는 시각보다 일찍 찍은 출근은 그 시각부터 일한 것으로 셉니다. 밤을 넘기는 근무조는 빼고 적용하고, 00:00으로 두면 찍은 시각부터 셉니다.${s.ends.map(r => `<br>${esc(r.center)} ${esc(r.job)}은 근무조와 상관없이 ${esc(r.end)} 퇴근을 정상으로 봅니다.`).join('')}</span></section>
      <section style="border-top:1px solid var(--line);padding-top:14px"><b>지난 기록 올리기</b><p class="sub" style="margin:4px 0 8px">시트를 엑셀이나 CSV로 내려받아 올립니다. 이미 있는 기록은 두 번 들어가지 않습니다. 이름이 같은 직원은 한 사람으로 합쳐지니 설문에 "홍길동B"처럼 구분해 적어 주세요.</p><input type="file" accept=".xlsx,.csv" data-file aria-label="근태 파일"></section>`,
    { wide: true, footer: `${c.connected ? '<button type="button" class="btn warn" data-drop>연결 끊기</button><span class="spacer"></span>' : ''}<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-save>기준 저장</button>` });
    const $ = q => m.el.querySelector(q);
    $('[data-s]').onsubmit = async e => {
      e.preventDefault();
      const sheetId = ($('[name=sheet]').value.match(/\/spreadsheets\/d\/([\w-]+)/) || [])[1] || '';
      if (!sheetId) return showErrors($('[data-s]'), { fields: { sheet: '구글 시트 주소를 그대로 붙여넣어 주세요.' } });
      if (c.connected && !confirm('새 코드를 만들면 지금 쓰는 코드는 더 이상 보내지 못합니다. 계속할까요?')) return;
      try {
        const { key } = await api('/attendance/key', { method: 'POST', body: { sheet_id: sheetId } });
        const code = $('[data-code]');
        code.value = sheetScript(new URL('api/attendance/push', location.href.split('#')[0]).href, key, sheetId);
        code.hidden = false; code.focus(); code.select();
        try { await navigator.clipboard.writeText(code.value); toast('복사했습니다. 새 Apps Script 프로젝트에 붙여넣으세요.'); } catch { toast('코드가 선택되어 있습니다. Ctrl+C로 복사하세요.'); }
      } catch (e) { fail(e); }
    };
    $('[data-drop]')?.addEventListener('click', async () => {
      if (!confirm('시트에서 더 이상 기록을 받지 않습니다. 이미 받은 기록은 남습니다. 연결을 끊을까요?')) return;
      try { await api('/attendance/key', { method: 'DELETE' }); m.close(); toast('연결을 끊었습니다.'); load(true); } catch (e) { fail(e); }
    });
    $('[data-save]').onclick = async () => {
      try { await api('/attendance/settings', { method: 'PUT', body: formData($('[data-f]')) }); m.close(); toast('저장했습니다.'); load(true); } catch (e) { showErrors($('[data-f]'), e); }
    };
    $('[data-file]').onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const book = await readBook(file);
        const r = await api('/attendance/upload', { method: 'POST', body: { tabs: book.map(b => b.rows) } });
        m.close(); toast(`${r.rows}건을 읽었습니다.${r.skipped ? ` 읽지 못한 줄 ${r.skipped}개` : ''}`); load(true);
      } catch (err) { fail(err); e.target.value = ''; }
    };
  }

  await load(true);
}
