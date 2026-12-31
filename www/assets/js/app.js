// 앱 진입점: 로그인, 레이아웃(사이드바), 화면 이동
import { api, can, esc, fail, icon, setToken, state, toast, token } from './core.js';
import * as dashboard from './pages/dashboard.js';
import * as dispatch from './pages/dispatch.js';
import * as settlement from './pages/settlement.js';
import * as analytics from './pages/analytics.js';
import * as crew from './pages/crew.js';
import * as partners from './pages/partners.js';
import * as users from './pages/users.js';
import * as rates from './pages/rates.js';
import * as places from './pages/places.js';
import * as optionsPage from './pages/options.js';
import * as quotes from './pages/quotes.js';
import * as quotePrices from './pages/quote-prices.js';
import * as contracts from './pages/contracts.js';
import * as partnerSettlements from './pages/partner-settlements.js';
import * as carrierBills from './pages/carrier-bills.js';
import * as settlementMaps from './pages/settlement-maps.js';
import * as settlementDocs from './pages/settlement-docs.js';
import * as settlementProgress from './pages/settlement-progress.js';
import * as faults from './pages/faults.js';
import * as fixedCosts from './pages/fixed-costs.js';
import * as settlementExtras from './pages/settlement-extras.js';
import * as attendance from './pages/attendance.js';
import * as punch from './pages/punch.js';
import * as payroll from './pages/payroll.js';
import * as outsource from './pages/outsource.js';
import * as labor from './pages/labor.js';
import * as supplies from './pages/supplies.js';
import * as supplyArrive from './pages/supply-arrive.js';
import * as supplyStats from './pages/supply-stats.js';
import * as supplyStock from './pages/supply-stock.js';
import * as staff from './pages/staff.js';
import * as overtime from './pages/overtime.js';
import * as leave from './pages/leave.js';
import * as expenses from './pages/expenses.js';
import * as inouts from './pages/inouts.js';
import * as profit from './pages/profit.js';
import * as myPayslips from './pages/my-payslips.js';
import * as vendorQuotes from './pages/vendor-quotes.js';
import * as backup from './pages/backup.js';
import * as settlementOriginals from './pages/settlement-originals.js';
import * as quotePresets from './pages/quote-presets.js';
import { initDateInput } from './date-input.js';
import { initTimeInput } from './time-input.js';
import { initCombos, setRegister } from './combo.js';
import { initDropFile } from './drop-file.js';
import { LIMITED, mustChangeView, passwordModal, signupForm } from './account.js';
import { deviceId } from './geo.js';
import { langBar } from './i18n.js';
import { forgetLogin, forgetPassword, savedId, savedPassword, saveLogin } from './remember.js';
import { bottomBar, clearDraft, inAndroidApp, isMobile, onModeChange, syncMobile } from './mobile.js';

export const ROUTES = {
  dashboard: { page: dashboard, title: '대시보드', crumb: '홈' },
  faults: { page: faults, title: '귀책 관리', crumb: '정산운영', perm: 'fault.view' },
  'fixed-costs': { page: fixedCosts, title: '고정비 관리', crumb: '정산운영', perm: 'fixed.view' },
  'settlement-extras': { page: settlementExtras, title: '추가 정산 관리', crumb: '정산운영', perm: 'settle.view' },
  dispatch: { page: dispatch, title: '배차 관리', crumb: '수송관리', perm: 'transport.dispatch.view' },
  settlement: { page: settlement, title: '수송 정산', crumb: '정산관리', perm: 'transport.settlement.view' },
  analytics: { page: analytics, title: '손익 분석', crumb: '수송관리', perm: 'transport.settlement.view' },
  inouts: { page: inouts, title: '입출고 관리', crumb: '입출고관리', perm: 'inout.view' },
  rates: { page: rates, title: '수송 단가', crumb: '수송관리', perm: 'transport.amount.sale' },
  quotes: { page: quotes, title: '견적 등록', crumb: '견적·계약관리', perm: 'quote.view' },
  'vendor-quotes': { page: vendorQuotes, title: '협력사 견적', crumb: '견적·계약관리', perm: 'quote.cost' },
  'quote-presets': { page: quotePresets, title: '견적 기준', crumb: '견적·계약관리', perm: 'quote.view' },
  'quote-prices': { page: quotePrices, title: '계약 단가', crumb: '견적·계약관리', perm: 'quote.view' },
  'contract-new': { page: contracts.create, title: '계약 등록', crumb: '견적·계약관리', perm: 'contract.edit' },
  contracts: { page: contracts, title: '계약 조회', crumb: '견적·계약관리', perm: 'contract.view' },
  'partner-settlements': { page: partnerSettlements, title: '정산 검증', crumb: '정산관리', perm: 'settle.view' },
  'settlement-progress': { page: settlementProgress, title: '정산 진행', crumb: '정산관리', perm: 'settle.view' },
  'settlement-maps': { page: settlementMaps, title: '매칭 관리', crumb: '정산관리', perm: 'settle.view' },
  'carrier-bills': { page: carrierBills, title: '청구데이터', crumb: '정산관리', perm: 'settle.view' },
  'settlement-originals': { page: settlementOriginals, title: '정산서 원본', crumb: '정산관리', perm: 'settle.original' },
  'settlement-docs': { page: settlementDocs, title: '정산서 출력', crumb: '정산관리', perm: 'settle.view' },
  crew: { page: crew, title: '설치팀 정산', crumb: '설치팀관리', when: u => u.internal && (can('crew.settle.view') || can('crew.view')) },
  attendance: { page: attendance, title: '근태 관리', crumb: '인사관리', perm: 'attendance.view' },
  punch: { page: punch, title: '출퇴근', crumb: '내 근태', when: u => u.can_punch && !u.partner_id },
  overtime: { page: overtime, title: '추가 근무', crumb: '인사관리', when: u => u.can_punch && !u.partner_id },
  leave: { page: leave, title: '연차·휴가', crumb: '인사관리', when: u => u.can_punch && u.can_leave && !u.partner_id },
  expenses: { page: expenses, title: '지출 관리', crumb: '손익관리', perm: 'expense.view' },
  profit: { page: profit, title: '손익 관리', crumb: '손익관리', perm: 'profit.view' },
  staff: { page: staff, title: '직원 등록', crumb: '인사관리', perm: 'users.manage' },
  payroll: { page: payroll, title: '급여 관리', crumb: '인사관리', perm: 'payroll.manage' },
  outsource: { page: outsource, title: '도급 관리', crumb: '인사관리', perm: 'payroll.manage' },
  labor: { page: labor, title: '임시직 관리', crumb: '인사관리', perm: 'payroll.manage' },
  'my-payslips': { page: myPayslips, title: '급여명세서', crumb: '인사관리', when: u => !u.partner_id && !['carrier', 'customer'].includes(u.role) }, // 직급 없는 직원(worker)도 본인 것은 봄
  supplies: { page: supplies, title: '비품 구매', crumb: '비품관리', perm: 'supply.request' },
  'supply-arrive': { page: supplyArrive, title: '비품 도착 등록', crumb: '비품관리', perm: 'supply.request' },
  'supply-stock': { page: supplyStock, title: '비품 관리', crumb: '비품관리', perm: 'supply.request' },
  'supply-stats': { page: supplyStats, title: '비품 현황', crumb: '비품관리', perm: 'supply.manage' },
  places: { page: places, title: '센터 등록', crumb: '기준정보', perm: 'master.view' },
  options: { page: optionsPage, title: '배차 기준정보', crumb: '기준정보', perm: 'master.view' },
  partners: { page: partners, title: '거래처 관리', crumb: '기준정보', perm: 'master.view' },
  customers: { redirect: 'partners' },
  carriers: { redirect: 'partners' },
  users: { page: users, title: '권한 관리', crumb: '설정', perm: 'users.manage' },
  backup: { page: backup, title: '백업', crumb: '설정', when: u => u.role === 'ceo' },
};
const app = document.getElementById('app');
let pollTimer = null;
state.hasPayslips = 'my-payslips' in ROUTES;

function canSee(r) {
  if (ROUTES[r]?.when) return !!ROUTES[r].when(state.user);
  const p = ROUTES[r]?.perm;
  if (!p) return state.user?.internal;
  const list = state.user?.permissions || [];
  return list.some(x => x === '*' || x === p || (x.endsWith('.*') && p.startsWith(x.slice(0, -1))));
}

function navLink(key, label, ico, current, extra = '') {
  if (!canSee(key)) return '';
  return `<a href="#/${key}"${key === current ? ' aria-current="page"' : ''}>${ico}<span>${label}</span>${extra}</a>`;
}

function layout(current) {
  const u = state.user;
  app.innerHTML = `<div class="shell">
  <nav class="side" aria-label="주 메뉴">
    <div class="brand"><img src="assets/img/symbol-reverse.svg" alt="BP프렌즈 로고"><div><b>BP프렌즈</b><small>ERP</small></div></div>
    <div class="nav nav-group">${navLink('dashboard', '대시보드', icon.dash, current)}${isMobile() || !u.internal || LIMITED.includes(u.role) ? navLink('punch', '출퇴근', icon.clock, current) : ''}</div>
    ${u.internal && (canSee('faults') || canSee('settlement-extras') || canSee('fixed-costs')) ? `<div class="nav nav-group"><div class="nav-title">정산운영</div>${navLink('faults', '귀책 관리', icon.shield, current)}${navLink('settlement-extras', '추가 정산 관리', icon.wallet, current)}${navLink('fixed-costs', '고정비 관리', icon.doc, current)}</div>` : ''}
    <div class="nav nav-group"><div class="nav-title">수송관리</div>
      ${navLink('dispatch', '배차 관리', icon.truck, current, '<span class="badge" data-sub-badge hidden></span>')}
      ${navLink('analytics', '손익 분석', icon.chart, current)}
      ${navLink('rates', '수송 단가', icon.doc, current)}
    </div>
    ${u.internal && canSee('inouts') ? `<div class="nav nav-group"><div class="nav-title">입출고관리</div>${navLink('inouts', '입출고 관리', icon.box, current)}</div>` : ''}
    ${u.internal ? `<div class="nav nav-group"><div class="nav-title">견적·계약관리</div>
      ${navLink('quotes', '견적 등록', icon.doc, current)}
      ${canSee('contracts') ? navLink('contract-new', '계약 등록', icon.doc, current) + navLink('contracts', '계약 조회', icon.shield, current) : ''}
      ${navLink('quote-prices', '계약 단가', icon.chart, current)}
      ${navLink('vendor-quotes', '협력사 견적', icon.box, current)}
      ${navLink('quote-presets', '견적 기준', icon.wallet, current)}</div>
    ${canSee('partner-settlements') || canSee('settlement') ? `<div class="nav nav-group"><div class="nav-title">정산관리</div>${navLink('settlement-progress', '정산 진행', icon.dash, current)}${navLink('partner-settlements', '정산 검증', icon.wallet, current)}${navLink('settlement-maps', '매칭 관리', icon.shield, current)}${navLink('settlement-docs', '정산서 출력', icon.doc, current)}${navLink('settlement', '수송 정산', icon.chart, current)}${navLink('carrier-bills', '청구데이터', icon.truck, current)}${navLink('settlement-originals', '정산서 원본', icon.box, current)}</div>` : ''}` : ''}
    ${u.internal && canSee('crew') ? `<div class="nav nav-group"><div class="nav-title">설치팀관리</div>${navLink('crew', '설치팀 정산', icon.wallet, current)}</div>` : ''}
    <div class="nav nav-group"><div class="nav-title">인사관리</div>${navLink('staff', '직원 등록', icon.plus, current)}${navLink('attendance', '근태 관리', icon.clock, current)}${navLink('overtime', '추가 근무', icon.clock, current, '<span class="badge" data-ot-badge hidden></span>')}${navLink('leave', '연차·휴가', icon.doc, current, '<span class="badge" data-lv-badge hidden></span>')}${navLink('payroll', '급여 관리', icon.wallet, current)}${navLink('outsource', '도급 관리', icon.bldg, current)}${navLink('labor', '임시직 관리', icon.wallet, current)}${isMobile() ? '' : navLink('my-payslips', '급여명세서', icon.doc, current)}</div>
    ${canSee('supplies') ? `<div class="nav nav-group"><div class="nav-title">비품관리</div>${navLink('supplies', '비품 구매', icon.box, current, '<span class="badge" data-supply-badge hidden></span>')}${isMobile() ? navLink('supply-arrive', '비품 도착 등록', icon.box, current) : ''}${navLink('supply-stock', '비품 관리', icon.shield, current)}${navLink('supply-stats', '비품 현황', icon.chart, current)}</div>` : ''}
    <div class="nav nav-group"><div class="nav-title">기준정보</div>
      ${navLink('partners', '거래처 관리', icon.bldg, current)}
      ${navLink('places', '센터 등록', icon.pin, current)}
      ${navLink('options', '배차 기준정보', icon.truck, current)}
    </div>
    ${canSee('expenses') || canSee('profit') ? `<div class="nav nav-group"><div class="nav-title">손익관리</div>${navLink('profit', '손익 관리', icon.chart, current)}${navLink('expenses', '지출 관리', icon.wallet, current)}</div>` : ''}
    ${canSee('users') ? `<div class="nav nav-group"><div class="nav-title">설정</div>${navLink('users', '권한 관리', icon.shield, current, '<span class="badge" data-new-badge hidden></span>')}${navLink('backup', '백업', icon.box, current, '<span class="badge" data-backup-badge hidden>PC 보관</span>')}</div>` : ''}
    <div class="me"><div class="av">${esc(u.name.slice(0, 1))}</div><div><b>${esc(u.name)}</b><small>${esc(u.role_label)}</small></div><button type="button" data-password>비밀번호</button><button type="button" data-logout>로그아웃</button></div>
  </nav>
  <div class="main">
    <header class="top">
      <button type="button" class="btn menu-btn" data-menu aria-label="메뉴 열기">${icon.menu}</button>
      <div class="tt"><span class="crumb">${esc(ROUTES[current].crumb)} / ${esc(ROUTES[current].title)}</span><h1>${esc(ROUTES[current].title)}</h1></div>
      <div data-actions style="display:flex;gap:8px;flex-wrap:wrap"></div>
    </header>
    <div class="page" data-page${['punch', 'overtime'].includes(current) ? ' data-i18n' : ''}></div>
  </div></div>${isMobile() ? bottomBar(current, canSee) : ''}`;
  document.body.classList.toggle('r-dispatch', current === 'dispatch');
  app.querySelector('[data-logout]').onclick = logout;
  app.querySelector('[data-password]').onclick = passwordModal;
  app.querySelector('[data-menu]').onclick = () => app.querySelector('.side').classList.toggle('open');
  // 휴대폰 아래 메뉴의 [전체]. 메뉴 바깥을 누르면 닫힘
  app.querySelector('[data-m-menu]')?.addEventListener('click', e => { e.stopPropagation(); app.querySelector('.side').classList.toggle('open'); });
  app.querySelector('.side').addEventListener('click', e => { if (e.target.closest('a')) e.currentTarget.classList.remove('open'); });
  foldMenu(current);
  return { page: app.querySelector('[data-page]'), actions: app.querySelector('[data-actions]') };
}

/** 왼쪽 메뉴 묶음을 폴더처럼 접고 폄 (12-24 사용자). 묶음 이름(.nav-title)이 있으면 저절로 되고, 접은 묶음은 이 기기에 기억.
 *  다른 메뉴로 옮기면 그 메뉴가 든 묶음은 폄. 같은 메뉴 안에서 움직일 때는 접어 둔 그대로 */
const FOLD_KEY = 'bp_menu_closed';
/** 묶음마다 다른 색 (12-30 사용자: 카테고리를 색으로 구분). 색은 app.css 의 .nav-group 에서 씀. 새 묶음은 여기에 한 줄 더하면 되고, 없으면 회색 */
export const MENU_COLORS = {
  정산운영: '#FCD34D', 수송관리: '#7DD3FC', 입출고관리: '#86EFAC', '견적·계약관리': '#F9A8D4', 정산관리: '#FDBA74', 설치팀관리: '#D6B48C',
  인사관리: '#5EEAD4', 비품관리: '#D9F99D', 기준정보: '#93C5FD', 손익관리: '#FDA4AF', 설정: '#CBD5E1',
};
let lastMenu = null;
function foldMenu(current) {
  let closed = [];
  try { const v = JSON.parse(localStorage.getItem(FOLD_KEY)); if (Array.isArray(v)) closed = v; } catch {}
  const save = () => { try { localStorage.setItem(FOLD_KEY, JSON.stringify(closed)); } catch {} };
  app.querySelectorAll('.side .nav-group').forEach(group => {
    const title = group.querySelector('.nav-title');
    if (!title) return;
    const name = title.textContent.trim(), btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'nav-title';
    btn.innerHTML = `<span>${esc(name)}</span><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6"/></svg>`;
    title.replaceWith(btn);
    if (MENU_COLORS[name]) group.style.setProperty('--cat', MENU_COLORS[name]);
    const show = () => { const shut = closed.includes(name); group.classList.toggle('shut', shut); btn.setAttribute('aria-expanded', String(!shut)); };
    if (current !== lastMenu && closed.includes(name) && group.querySelector('[aria-current="page"]')) { closed = closed.filter(x => x !== name); save(); }
    btn.onclick = () => { closed = closed.includes(name) ? closed.filter(x => x !== name) : [...closed, name]; save(); show(); };
    show();
  });
  lastMenu = current;
}

async function logout() {
  try { await api('/auth/logout', { method: 'POST' }); } catch {}
  setToken(null); state.user = null; lastOvertime = lastNew = lastSubCount = null; alerts = null; alertsFor = null; clearDraft(); location.hash = '#/login';
}

/**
 * 메뉴 숫자 알림: 협력사 입력·추가 근무·비품을 한 번에 물음 (12-28, 요청이 많아 카페24가 사무실 IP를 막음).
 * 보는 탭은 1분마다, 안 보는 탭은 5분마다. 메뉴를 옮길 때는 1분 안에 받아 둔 숫자를 다시 그리고, 그 사이 무언가 저장했으면 새로 물음
 */
const FRESH = 60e3, HIDDEN = 300e3;
let alerts = null, alertsAt = 0, alertsFor = null, asking = null;
async function pollAlerts(force = false) {
  const me = state.user, old = Date.now() - alertsAt, had = alerts;
  if (!me || !(me.internal || can('supply.request'))) return;
  if (alertsFor !== me.id) { alerts = null; alertsFor = me.id; force = true; }
  if (force || old >= (document.hidden ? HIDDEN : FRESH) - 5e3 || state.savedAt > alertsAt) {
    if (asking) return asking;
    alertsAt = Date.now(); // 실패해도 다음 차례까지 기다림
    asking = api('/alerts').then(r => { if (state.user?.id === me.id) alerts = r; }, () => {}).finally(() => { asking = null; });
    await asking;
  }
  if (!alerts || state.user?.id !== me.id) return;
  if (alerts.submissions) showSubmissions(alerts.submissions, alerts !== had);
  if (alerts.overtime) showOvertime(alerts.overtime);
  if (alerts.supplies) showSupplies(alerts.supplies);
  if (alerts.backup) { alerts.backup = false; api('/backups/tick', { method: 'POST' }).catch(() => {}); } // 하루 한 번, 뒤에서
  const b = document.querySelector('[data-backup-badge]');
  if (b) b.hidden = !alerts.backup_pc;
  showVersion(alerts.version);
}

/** PC: 켜 둔 화면이 옛 버전이면 위에 알림. 적던 것이 있을 수 있어 저절로 새로 열지 않음 (휴대폰은 staleReload) */
function showVersion(now) {
  const old = document.querySelector('[data-new-version]');
  if (!now || !VERSION || now === VERSION || isMobile()) { old?.remove(); return; }
  if (old) return;
  const el = document.createElement('div');
  el.className = 'new-version'; el.dataset.newVersion = '';
  el.setAttribute('role', 'status');
  el.innerHTML = '<span>ERP가 새 버전으로 바뀌었습니다. 적던 것을 저장한 뒤 새로 열어 주세요.</span><button type="button" class="btn sm">새로 열기</button>';
  el.querySelector('button').onclick = () => location.reload();
  document.body.append(el);
}

/** 협력사 입력 도착 알림 */
let lastSubCount = null;
function showSubmissions(items, fresh) {
  if (!state.user?.internal || !can('transport.dispatch.edit')) return; // 협력사 입력 확인은 배차 수정 권한이 있는 직원만
  const r = { items }, n = items.length;
  const badge = document.querySelector('[data-sub-badge]');
  if (badge) { badge.hidden = !n; badge.textContent = n; badge.title = `협력사 입력 도착 ${n}건`; }
  const mb = document.querySelector('[data-m-badge]');
  if (mb) { mb.hidden = !n; mb.textContent = n; }
  if (isMobile() && lastSubCount !== null && n > lastSubCount) toast(`협력사 입력 도착: ${r.items[0].dispatch_no} ${r.items[0].plate_no || ''}`);
  if (lastSubCount !== null && n > lastSubCount && 'Notification' in window && Notification.permission === 'granted') {
    const it = r.items[0];
    new Notification('협력사 입력 도착', { body: `${it.dispatch_no} ${it.carrier_name} · ${it.plate_no} ${it.driver_name}`, icon: 'assets/img/favicon.png' });
  }
  lastSubCount = n;
  if (fresh) window.dispatchEvent(new CustomEvent('bp:submissions', { detail: items })); // 받아 둔 것으로 배차 화면이 방금 읽은 것을 덮지 않게
}

/** 내가 승인할 추가 근무 신청 수 (수석, 대표는 수석 본인 신청만)와 확인할 새 가입자 수 */
let lastOvertime = null, lastNew = null;
function showOvertime({ n, newcomers = 0, leaves = 0 }) {
  if (!canSee('overtime') || !['ceo', 'lead'].includes(state.user.role)) return;
  document.querySelectorAll('[data-new-badge]').forEach(b => { b.hidden = !newcomers; b.textContent = newcomers; b.title = `확인할 새 가입자 ${newcomers}명`; });
  document.querySelectorAll('[data-lv-badge]').forEach(b => { b.hidden = !leaves; b.textContent = leaves; b.title = `승인할 휴가 ${leaves}건`; });
  if (lastNew !== null && newcomers > lastNew) toast('앱에 새로 가입한 직원이 있습니다. 권한 관리에서 확인해 주세요.');
  lastNew = newcomers;
  document.querySelectorAll('[data-ot-badge]').forEach(b => { b.hidden = !n; b.textContent = n; b.title = `승인할 추가 근무 ${n}건`; });
  if (lastOvertime !== null && n > lastOvertime) {
    if (isMobile()) toast('추가 근무 신청이 들어왔습니다.');
    else if ('Notification' in window && Notification.permission === 'granted') new Notification('추가 근무 신청', { body: `승인을 기다리는 신청 ${n}건`, icon: 'assets/img/favicon.png' });
  }
  lastOvertime = n;
}
window.addEventListener('bp:overtime', () => pollAlerts(true));

/** 구매를 기다리는 비품 요청 수 (구매 담당)와 도착대기 수 (휴대폰) */
function showSupplies({ n, ordered, shipping }) {
  if (!can('supply.manage') && !(isMobile() && can('supply.request'))) return;
  document.querySelectorAll('[data-supply-badge]').forEach(b => { b.hidden = !n; b.textContent = n; b.title = `구매대기 ${n}건`; });
  document.querySelectorAll('[data-arrive-badge]').forEach(b => { b.hidden = !shipping; b.textContent = shipping; b.title = `도착대기 ${shipping}건`; });
  document.querySelectorAll('[data-arrive-text]').forEach(b => { b.textContent = `도착대기 ${shipping}건 · 구매확정 ${ordered}건`; });
}
window.addEventListener('bp:supplies', () => pollAlerts(true));

function loginView(id = '') {
  const saved = isMobile() ? savedId() : ''; // 저장은 휴대폰만 (사무실 PC 는 여럿이 쓸 수 있음)
  id ||= saved;
  app.innerHTML = `<div class="login"><div class="login-in">
  <div class="slogan"><b>Best Partner Friends</b><span>최고의 파트너이자, 영원한 친구가 되겠습니다.</span></div>
  ${langBar()}
  <form>
    <div class="logo"><img src="assets/img/symbol-navy.svg" alt=""><div><h1>BP프렌즈</h1><span class="sub">ERP</span></div></div>
    <label class="field">아이디<input class="inp" name="login_id" autocomplete="username" value="${esc(id)}" required></label>
    <label class="field">비밀번호<input class="inp" name="password" type="password" autocomplete="current-password" required></label>
    ${isMobile() ? `<label class="ck"><input type="checkbox" name="remember"${saved ? ' checked' : ''}> 아이디·비밀번호 저장</label>` : ''}
    <button class="btn primary lg">로그인</button>
    <button type="button" class="btn lg" data-signup>직원 회원가입</button>
  </form></div></div>`;
  const f = app.querySelector('form');
  (id ? f.password : f.login_id).focus();
  if (saved && id === saved) savedPassword().then(pw => { if (pw && !f.password.value && f.login_id.value === saved) { f.password.value = pw; f.password.blur(); } });
  if (f.remember) f.remember.onchange = () => { if (!f.remember.checked) forgetLogin(); };
  f.querySelector('[data-signup]').onclick = () => signupForm(f, loginView, login);
  f.onsubmit = async e => {
    e.preventDefault();
    const id = f.login_id.value.trim(), password = f.password.value, keep = f.remember?.checked;
    try {
      await login(id, password);
      if (keep) await saveLogin(id, password); else if (f.remember) forgetLogin();
    } catch (err) { if (err.status === 401 && id === savedId()) { forgetPassword(); f.password.value = ''; } fail(err); }
  };
}

async function login(id, password) {
  const r = await api('/auth/login', { method: 'POST', body: { login_id: id, password, device_id: deviceId(), device: inAndroidApp ? 'android-app' : isMobile() ? 'mobile-web' : 'web' } });
  setToken(r.token); state.user = r.user;
  const to = LIMITED.includes(r.user.role) ? '#/punch' : r.user.internal && !isMobile() ? '#/dashboard' : '#/dispatch';
  if (location.hash === to) route(); else location.hash = to; // 주소가 같으면 hashchange 가 오지 않음
}

/** 화면을 옮겨도 왼쪽 메뉴는 보던 자리 그대로 (12-24 사용자). 처음 열었거나 고른 메뉴가 가려져 있으면 그 메뉴가 보이는 곳으로 */
function keepMenu(top) {
  const side = document.querySelector('.side'), on = side?.querySelector('a[aria-current="page"]');
  if (!side) return;
  side.scrollTop = top || 0;
  if (!on) return;
  const a = on.getBoundingClientRect(), b = side.getBoundingClientRect();
  if (!a.height) return; // 접어 둔 묶음 안
  if (a.top < b.top || a.bottom > b.bottom) side.scrollTop += a.top - b.top - (b.height - a.height) / 2;
}

async function route() {
  if (isMobile() && await staleReload()) return;
  touched = false;
  syncMobile();
  const [, name = 'dashboard', ...rest] = (location.hash || (isMobile() ? '#/dispatch' : '#/dashboard')).slice(1).split('/');
  if (name === 'login' || !token()) { loginView(); return; }
  if (!state.user) {
    try {
      const [me, cfg] = await Promise.all([api('/auth/me'), api('/config')]);
      state.user = me.user; state.config = cfg;
    } catch { return; }
    clearInterval(pollTimer);
    pollTimer = setInterval(() => pollAlerts(), FRESH);
    if ('Notification' in window && Notification.permission === 'default' && state.user.internal) {
      document.addEventListener('click', () => Notification.requestPermission(), { once: true });
    }
  }
  if (state.user.must_change_password && name !== 'punch') { mustChangeView(app, () => { state.user = null; route(); }, logout); return; }
  let key = ROUTES[name] ? name : 'dashboard';
  if (ROUTES[key].redirect) { location.replace('#/' + ROUTES[key].redirect); return; }
  if (!canSee(key)) key = canSee('dispatch') ? 'dispatch' : canSee('punch') ? 'punch' : key;
  const menuAt = document.querySelector('.side')?.scrollTop;
  const { page, actions } = layout(key);
  keepMenu(menuAt);
  try { await ROUTES[key].page.render(page, actions, rest); }
  catch (e) { page.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; }
  pollAlerts();
}

window.addEventListener('hashchange', route);
window.addEventListener('bp:toast', e => toast(e.detail, true));
document.addEventListener('click', e => { if (isMobile() && !e.target.closest('.side')) document.querySelector('.side.open')?.classList.remove('open'); });
// 휴대폰 어플은 닫지 않으면 처음 불러온 화면을 며칠씩 계속 씀(12-24 새 메뉴가 안 보임). 다시 열거나 화면을 옮길 때 새 버전이 올라왔는지 보고 새로 불러옴
const VERSION = new URL(import.meta.url).searchParams.get('v');
document.addEventListener('visibilitychange', () => { if (!document.hidden && token()) pollAlerts(); }); // 안 보던 탭으로 돌아오면 바로
let touched = false, checked = Date.now();
async function staleReload() {
  if (!VERSION || Date.now() - checked < 60e3) return false;
  checked = Date.now();
  try {
    const html = await (await fetch('index.html', { cache: 'no-store', signal: AbortSignal.timeout(1500) })).text();
    const now = html.match(/app\.js\?v=(\d+)/)?.[1];
    // 같은 버전으로는 한 번만 (휴대폰이 옛 파일을 계속 주더라도 되풀이하지 않게)
    if (!now || now === VERSION || sessionStorage.getItem('bp_reload') === now) return false;
    sessionStorage.setItem('bp_reload', now);
    location.reload();
    return true;
  } catch { return false; }
}
document.addEventListener('input', () => { touched = true; });
// 사진 고르기·카메라에 다녀오면 다시 열림으로 잡히고, 고른 사진은 돌아온 뒤에야 들어오므로 누르는 순간부터 적던 것으로 봄
document.addEventListener('click', e => { if (e.target.closest?.('input[type=file]')) touched = true; }, true);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && isMobile() && !touched && !document.querySelector('.modal-bg')) staleReload(); // 적던 것이 있으면 화면을 옮길 때
});
// 출퇴근 화면을 켜 둔 채 한참 뒤에 다시 열면 새로 읽음 (승인된 직급·오늘 기록)
let away = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { away = Date.now(); return; }
  if (away && Date.now() - away > 60e3 && token() && location.hash.startsWith('#/punch') && !document.querySelector('.modal-bg')) { state.user = null; route(); }
});
onModeChange(route);
initDateInput();
initTimeInput();
// 적은 이름이 없을 때 그 자리에서 거래처로 등록 (12-31)
setRegister({ can: () => can('master.edit'), open: (name, kind, done) => partners.editPartner({ ...partners.newPartner(), name, [kind === 'customer' ? 'is_customer' : 'is_carrier']: 1 }, { onSaved: async made => { if (made?.id) done(await api(`/transport/partners/${made.id}`)); } }) });
initCombos();
initDropFile();
route();
