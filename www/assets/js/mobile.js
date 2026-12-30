// 휴대폰 화면 (12-22 사용자: 직원용 앱에서 배차 확인·등록). 안드로이드 앱과 아이폰 홈 화면 앱이 이 화면을 같이 씀.
// 저장·단가·거리 계산은 pages/dispatch.js 를 PC 와 똑같이 쓰고, 여기서는 보이는 모양만 바꿈
import { can, esc, hm, icon, md, mdhm, num, state, STATUS_PILL, today, won } from './core.js';
import { findPlace, joinAddress, roadFirst } from './address.js';

const NARROW = matchMedia('(max-width: 760px), (pointer: coarse) and (max-height: 500px)'); // 가로로 돌린 휴대폰 포함
/** 안드로이드 설치 앱 안에서 열렸는지 (앱이 브라우저 이름 뒤에 붙임) */
export const inAndroidApp = /BPERP-Android/.test(navigator.userAgent);
const isIPhone = /iPhone|iPod/.test(navigator.userAgent);
const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

export const isMobile = () => document.body.classList.contains('m');
/** 화면을 새로 그릴 때마다 부름. 입력 중에 화면을 돌려도 배차 창이 바뀌지 않게 이때만 정함 */
export function syncMobile() { document.body.classList.toggle('m', NARROW.matches); }
export function onModeChange(redraw) {
  NARROW.addEventListener('change', () => { if (!document.querySelector('.modal-bg')) redraw(); });
}

const home = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-8 9 8v10h-6v-6H9v6H3z"/></svg>';
const phoneIcon = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2z"/></svg>';

if (inAndroidApp) window.print = () => { location.href = 'bperp://print'; };

/** 아래쪽 메뉴 */
export function bottomBar(current, canSee) {
  const tab = (href, label, ico, on, extra = '') => `<a href="${href}"${on ? ' aria-current="page"' : ''}>${ico}<span>${label}</span>${extra}</a>`;
  return `<nav class="m-tabs" aria-label="아래 메뉴">
    ${canSee('dashboard') ? tab('#/dashboard', '홈', home, current === 'dashboard') : ''}
    ${canSee('dispatch') ? tab('#/dispatch', '배차', icon.truck, current === 'dispatch', '<i class="badge" data-m-badge hidden></i>') : ''}
    ${state.user.internal && can('transport.dispatch.edit') ? tab('#/dispatch/new', '배차 등록', icon.plus, false) : ''}
    ${canSee('punch') ? tab('#/punch', '출퇴근', icon.clock, current === 'punch') : ''}
    ${canSee('overtime') && !canSee('dispatch') ? tab('#/overtime', '추가 근무', icon.plus, current === 'overtime') : ''}
    ${canSee('supply-arrive') ? tab('#/supply-arrive', '비품 도착', icon.box, current === 'supply-arrive', '<i class="badge" data-arrive-badge hidden></i>') : ''}
    <button type="button" data-m-menu>${icon.menu}<span>전체</span><i class="badge" data-ot-badge hidden></i></button></nav>`;
}

/** 홈 맨 위의 비품 도착 바로가기 (12-24 사용자가 메뉴를 찾지 못함). 건수는 app.js 가 채움 */
export function arriveShortcut() {
  return can('supply.request') ? `<a class="m-go" href="#/supply-arrive">${icon.box}<span><b>비품 도착 등록</b><small data-arrive-text>받은 비품을 사진과 함께 등록</small></span><i aria-hidden="true">›</i></a>` : '';
}

/** 아이폰 사파리로 열었을 때만: 홈 화면에 추가하는 방법 */
export function installHint() {
  if (!isIPhone || standalone() || localStorage.getItem('bp_hint_ios')) return '';
  return `<div class="notice navy" data-ios-hint><span style="flex:1"><b>앱처럼 쓰기</b><br>사파리의 <b>공유 버튼</b>을 누르고 <b>[홈 화면에 추가]</b>를 고르면 아이콘이 생깁니다. 처음 한 번만 다시 로그인하세요.</span><button type="button" class="x-btn" data-ios-x aria-label="안내 닫기">×</button></div>`;
}
document.addEventListener('click', e => {
  if (!e.target.closest?.('[data-ios-x]')) return;
  localStorage.setItem('bp_hint_ios', '1');
  document.querySelector('[data-ios-hint]')?.remove();
});

/** 안드로이드 앱의 뒤로 버튼: 떠 있는 창이 있으면 닫고 true (저장 안 한 내용은 창이 스스로 물어봄) */
window.bpBack = () => {
  const side = document.querySelector('.side.open');
  if (side) { side.classList.remove('open'); return true; }
  const top = [...document.querySelectorAll('.modal-bg, .lightbox')].pop();
  if (!top) return false;
  if (top.classList.contains('lightbox')) top.click(); else (top.querySelector('.x-btn[data-close], .x-btn[data-x]') || top).click();
  return true;
};

// ───────────── 배차 목록 ─────────────
const WEEK = '일월화수목금토';
export function dayTitle(from, to) {
  const f = s => { const x = new Date(`${s}T00:00`); return `${x.getMonth() + 1}/${x.getDate()} (${WEEK[x.getDay()]})`; };
  if (!from && !to) return '전체 기간';
  if (from && from === to) return (from === today() ? '오늘 ' : '') + f(from);
  return `${from ? f(from) : ''} ~ ${to ? f(to) : ''}`;
}

/** 목록 위 조건: 날짜 넘기기 + 검색 + [조건]. 이름(name)과 data-* 는 PC 조건 칸과 같아 같은 코드로 동작함 */
export function filterBar(filters, { ranges, centers, customers, carriers }) {
  const extra = [filters.center_q, filters.customer_q, filters.carrier_q].filter(Boolean).length;
  return `${installHint()}<div class="filters m-filters">
    <div class="m-day"><button type="button" class="btn" data-day="-1" aria-label="하루 전">‹</button><b data-day-title></b><button type="button" class="btn" data-day="1" aria-label="하루 뒤">›</button></div>
    <div class="m-find"><input class="inp" type="search" name="q" placeholder="고객사, 지명, 차량, 기사" aria-label="검색" value="${esc(filters.q)}"><button type="button" class="btn" data-more aria-expanded="false">조건${extra ? ` ${extra}` : ''}</button></div>
    <div class="m-more" data-more-box hidden>
      <div class="seg" role="group" aria-label="상차일 빠른 선택" data-ranges>${ranges}</div>
      <div class="grid g2"><label class="field">상차일 시작<input type="date" class="inp" name="from" value="${esc(filters.from)}"></label><label class="field">상차일 끝<input type="date" class="inp" name="to" value="${esc(filters.to)}"></label></div>
      ${centers}${customers}${carriers}
    </div>
    <div class="seg m-st" role="group" aria-label="상태" data-tabs></div>
  </div><section data-list class="m-list"><div class="empty">불러오는 중…</div></section>`;
}

const when = (d, base) => d.load_now ? `${base === String(d.load_at).slice(0, 10) ? '' : md(d.load_at) + ' '}즉시상차` : mdhm(d.load_at, base);

export function dispatchCards(items, { base, pending }) {
  const showSale = can('transport.amount.sale');
  return items.map(d => {
    const warn = d.no_car ? '지연 우려 · 차량 정보 없음' : d.stuck ? '완료 처리 필요' : d.late_risk ? '도착 지연 우려' : '';
    const due = d.unload_now && d.requested_arrival_at ? '즉시하차' : mdhm(d.eta_at || d.requested_arrival_at, d.load_at);
    const load = [d.vehicle_type, d.body_type].filter(Boolean).join(' ');
    const car = d.carrier_name ? [d.haul_carrier_name || d.carrier_name, d.plate_no, d.driver_name].filter(Boolean).join(' · ') : '협력사 미배정';
    return `<button type="button" class="m-card" data-row="${d.id}">
      <span class="m-row"><b class="m-time">${esc(when(d, base))}</b><span class="m-cust">${esc(d.customer_name)}</span><span class="pill ${STATUS_PILL[d.status]}">${esc(d.status_label)}</span></span>
      <span class="m-path"><span>${esc(d.origin)}</span>${(d.waypoints || []).map(w => `<span class="v">${esc(w)}</span>`).join('')}<span class="e">${esc(d.destination)}</span></span>
      <span class="m-row sub"><span class="m-grow${d.carrier_name ? '' : ' o'}">${esc(car)}</span><span>${esc([load, due && `${due} 하차`].filter(Boolean).join(' · '))}</span></span>
      ${d.dispatch_note ? `<span class="sub m-note">${esc(d.dispatch_note)}</span>` : ''}
      ${warn || pending.some(s => s.id === d.id) || d.is_split || d.billing_type === 'company_fault' || (showSale && d.sale_amount) ? `<span class="m-row m-foot">${warn ? `<span class="tag o">${warn}</span>` : ''}${pending.some(s => s.id === d.id) ? '<span class="tag o">협력사 입력 도착</span>' : ''}${d.is_split ? '<span class="tag">합적</span>' : ''}${d.billing_type === 'company_fault' ? '<span class="tag o">당사 귀책</span>' : ''}<span class="m-grow"></span>${showSale && d.sale_amount ? `<b>${won(d.sale_amount)}원</b>` : ''}</span>` : ''}
    </button>`;
  }).join('');
}

// ───────────── 배차 상세 (읽기) ─────────────
const tel = p => String(p || '').replace(/[^\d+]/g, '');
const call = (name, phone) => tel(phone) ? `<a class="btn sm m-call" href="tel:${tel(phone)}">${phoneIcon}${esc(name || '')} ${esc(phone)}</a>` : name ? `<span class="sub">${esc(name)}</span>` : '';

/** 상세 화면 맨 위 요약. 입력 칸 대신 읽기 좋게 */
export function detailSummary(v, places) {
  const showSale = can('transport.amount.sale'), showBuy = can('transport.amount.purchase');
  const stop = (label, name, address, contact, time) => {
    const p = findPlace(places, name);
    const full = address || (p ? joinAddress(roadFirst(p)[0], p.address_detail) : '');
    const c = contact?.phone || contact?.name ? contact : { name: p?.contact_name, phone: p?.contact_phone };
    return `<div class="m-stop"><span class="sub">${label}${time ? ` · <b>${esc(time)}</b>` : ''}</span><b>${esc(name)}</b>${full ? `<span class="sub">${esc(full)}</span>` : ''}
      <span class="m-acts">${call(c.name, c.phone)}${full ? `<a class="btn sm" target="_blank" rel="noopener noreferrer" href="https://map.naver.com/p/search/${encodeURIComponent(full.replace(/\([^)]*\)/g, '').trim())}">${icon.pin}지도</a>` : ''}</span></div>`;
  };
  const at = (value, now, label) => !value ? '' : now ? `${md(value)} ${label}` : `${md(value)} ${hm(value)}`;
  const kv = (k, val) => val ? `<div><span class="sub">${k}</span><span>${val}</span></div>` : '';
  const extras = Number(showSale ? v.extra_sale : 0), extraBuy = Number(showBuy ? v.extra_purchase : 0);
  return `<div class="m-sum">
    <div class="m-box">${stop('상차', v.origin, v.origin_address, { name: v.origin_contact_name, phone: v.origin_contact_phone }, at(v.load_at, v.load_now, '즉시상차'))}
      ${(v.waypoints || []).map((w, i) => stop('경유', w, v.waypoint_addresses?.[i], v.waypoint_contacts?.[i])).join('')}
      ${stop('하차', v.destination, v.destination_address, { name: v.destination_contact_name, phone: v.destination_contact_phone }, at(v.requested_arrival_at, v.unload_now, '즉시하차'))}</div>
    <div class="m-box m-kv">
      ${kv('차량', esc([v.vehicle_type, v.body_type, v.handling].filter(Boolean).join(' · ')))}
      ${kv('파렛트', esc([v.pallet_type, v.pallets && `${num(v.pallets)}개`].filter(Boolean).join(' ')))}
      ${kv('거리', v.distance_km ? `${num(v.distance_km)} km` : '')}
      ${kv('도착 예정', esc(mdhm(v.eta_at, v.load_at)))}
      ${kv('예상 소요 시간', v.load_now && v.duration_min > 0 ? `${v.duration_min >= 60 ? `${Math.floor(v.duration_min / 60)}시간 ` : ''}${v.duration_min % 60}분` : '')}
      ${kv('실제 도착', esc(mdhm(v.arrived_at)))}
      ${kv('협력사', esc([v.carrier_name, v.haul_carrier_name].filter(Boolean).join(' → ')))}
      ${kv('완료 조건', v.auto_done ? '차량등록시 자동완료' : '')}
      ${kv('차량번호', esc(v.plate_no))}${kv('입차 예정', v.entry_at ? esc(mdhm(v.entry_at)) : '<span class="sub">아직 없음</span>')}
      ${v.driver_name || v.driver_phone ? kv('기사', call(v.driver_name, v.driver_phone)) : ''}
      ${kv('배차 비고', esc(v.dispatch_note))}${kv('차량 비고', esc(v.vehicle_note))}${kv('협력사 비고', esc(v.carrier_note))}${kv('메모', esc(v.memo))}
    </div>
    ${showSale || showBuy ? `<div class="m-box m-kv">
      ${kv('청구처', v.billing_type === 'company_fault' ? `당사 귀책${v.fault_reason ? ` · ${esc(v.fault_reason)}` : ''}` : esc(v.billing_names))}
      ${showSale ? kv('고객사 운임', `<b>${won(v.sale_amount)}원</b>${extras ? ` + 추가비 ${won(extras)}원` : ''}`) : ''}
      ${showBuy ? kv('운임 단가', `<b>${won(v.purchase_amount)}원</b>${extraBuy ? ` + 추가비 ${won(extraBuy)}원` : ''}`) : ''}
      ${showBuy && v.haul_amount ? kv('수송 운임', `${won(v.haul_amount)}원`) : ''}</div>` : ''}
    <div class="m-box" data-m-extras hidden><b class="sec-t">추가비</b></div>
    <div class="m-more-acts" data-m-acts></div></div>`;
}

/** PC 에서 여러 곳에 흩어진 버튼을 휴대폰 상세에서는 한 곳에 모음 (버튼 자체를 옮겨 동작은 그대로) */
export function arrangeDetail(panel) {
  const acts = panel.querySelector('[data-m-acts]');
  for (const k of ['link', 'extras', 'copy', 'tpl-save', 'restore', 'cancel', 'del']) {
    const b = panel.querySelector(`[data-${k}]`);
    if (b) { b.className = `btn lg${k === 'cancel' || k === 'del' ? ' warn' : ''}`; acts.append(b); }
  }
  const list = panel.querySelector('[data-extra-list]'), box = panel.querySelector('[data-m-extras]');
  if (list) { box.append(list); box.hidden = false; }
  panel.querySelectorAll('.ph .ph-tools').forEach(t => { if (!t.querySelector('button, select, a')) t.remove(); });
  panel.classList.add('m-view');
}

// ───────────── 배차 등록·수정 (3단계) ─────────────
const STEPS = ['구간·일시', '차량·운임', '청구·메모'];
/** @returns {{ showError: () => void }} */
export function bindSteps(panel, form, isNew) {
  // 위쪽 도구(자주쓰는 배차, 거래처 등록 등)는 첫 단계 안으로 옮겨 화면을 넓게 씀
  const tools = document.createElement('div');
  tools.className = 'm-tools'; tools.dataset.step = '1';
  panel.querySelectorAll('.ph .ph-tools').forEach(t => tools.prepend(t));
  form.prepend(tools);
  panel.querySelector('.ph').insertAdjacentHTML('afterend', `<div class="m-steps" role="group" aria-label="입력 단계">${STEPS.map((s, i) => `<button type="button" data-goto="${i + 1}"><i>${i + 1}</i>${s}</button>`).join('')}</div>`);
  const save = panel.querySelector('[data-save]');
  const next = Object.assign(document.createElement('button'), { type: 'button', className: 'btn lg', textContent: '다음' });
  save.before(next);
  let at = 1;
  const go = n => {
    at = n;
    panel.dataset.at = String(n);
    panel.querySelectorAll('[data-goto]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.goto) === n)));
    next.hidden = n === STEPS.length;
    save.hidden = isNew && n === 1; // 새 배차는 차량 단계부터 [등록]
    next.classList.toggle('primary', save.hidden);
    panel.scrollTop = 0;
  };
  panel.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => go(Number(b.dataset.goto))));
  next.addEventListener('click', () => {
    if (at === 1) {
      const miss = [['customer_id', '고객사를 골라 주세요.'], ['origin', '상차지를 넣어 주세요.'], ['destination', '하차지를 넣어 주세요.']].find(([k]) => !form[k].value.trim());
      if (miss) { go(1); form[miss[0]].focus(); window.dispatchEvent(new CustomEvent('bp:toast', { detail: miss[1] })); return; }
    }
    go(at + 1);
  });
  go(1);
  return { showError() { const el = panel.querySelector('.has-err'), s = el?.closest('[data-step]'); if (s) { go(Number(s.dataset.step)); el.scrollIntoView({ block: 'center' }); } } };
}

// ───────────── 작성 중인 새 배차 (카톡을 보러 갔다 오다 앱이 닫혀도 남게) ─────────────
const DRAFT = 'bp_draft_dispatch', DRAFT_HOURS = 12;
export function readDraft() {
  try {
    const x = JSON.parse(localStorage.getItem(DRAFT));
    if (x && x.user === state.user.id && Date.now() - x.at < DRAFT_HOURS * 3600e3) return x;
  } catch {}
  return null;
}
export function saveDraft(data) { try { localStorage.setItem(DRAFT, JSON.stringify({ user: state.user.id, at: Date.now(), data })); } catch {} }
export function clearDraft() { localStorage.removeItem(DRAFT); }
