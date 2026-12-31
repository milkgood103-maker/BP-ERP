// 입출고 관리 (12-29 사용자): 달력에 입고·출고를 색으로 나눠 보여 주고, 차량·컨테이너·파레트와 비용 청구 방식을 적음.
// 입고 현황은 구글 캘린더에서 들어옴 (inout-script.js → Modules/Inout/SyncController.php)
import { api, esc, fail, formData, icon, mdhm, modal, nameOptions, num, pad, showErrors, toast, today, won } from '../core.js';
import { combo } from '../combo.js';
import { calendarScript } from '../inout-script.js';
import { isMobile } from '../mobile.js';
import { liveComma } from './quotes.js';

const KIND = { in: '입고', out: '출고' }, STATUS = { plan: '예정', done: '완료', cancel: '취소' }, WEEK = '일월화수목금토';
const view = { ym: '', span: 'month', mode: 'cal', kind: '', center: '', customer: '', need: '', day: '' };
const dayText = s => { const x = new Date(`${s}T00:00`); return `${x.getMonth() + 1}월 ${x.getDate()}일 (${WEEK[x.getDay()]})`; };
const moveYm = (ym, n) => { const x = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)) - 1 + n, 1); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; };
const ymd = x => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
const addDays = (s, n) => { const x = new Date(`${s}T00:00`); x.setDate(x.getDate() + n); return ymd(x); };
/** 그 날이 든 주의 일요일 (달력과 같게 일요일부터) */
const weekOf = s => addDays(s, -new Date(`${s}T00:00`).getDay());
/** "40ft 컨테이너 2대 · 16파레트" */
const loadText = x => [x.unit && `${x.spec || ''} ${x.unit === 'container' ? '컨테이너' : x.spec ? '' : '차량'}`.trim() + (x.unit_qty > 1 ? ` ${x.unit_qty}대` : ''), x.pallets && `${num(x.pallets)}파레트`, x.boxes && `${num(x.boxes)}박스`, x.handling === 'hand' && '수작업'].filter(Boolean).join(' · ');
const nameOf = x => x.customer_name || x.item || x.g_title || '이름 없음';

const isLate = (x, now = today()) => x.status === 'plan' && x.work_date < now && !x.removed;
function chip(x, i) {
  const sub = [x.customer_name && x.item, loadText(x)].filter(Boolean).join(' · ');
  const tag = i === undefined ? 'span' : 'button';
  return `<${tag}${i === undefined ? '' : ` type="button" data-i="${i}"`} class="io-chip ${x.kind} ${x.status}${isLate(x) ? ' late' : ''}${x.removed ? ' gone' : ''}" title="${esc([KIND[x.kind], STATUS[x.status], x.g_title || [x.customer_name, x.item].filter(Boolean).join(' / '), loadText(x)].filter(Boolean).join(' · '))}"><span class="k">${x.status === 'done' ? '✓' : KIND[x.kind].slice(0, 1)}</span><span class="tx"><span class="a">${x.status === 'cancel' ? '<span class="io-x">취소</span>' : ''}${x.work_time ? `<b>${esc(x.work_time)}</b> ` : ''}${esc(nameOf(x))}</span>${sub ? `<span class="b">${esc(sub)}</span>` : ''}</span></${tag}>`;
}

/**
 * 대시보드 맨 위의 주간 입출고 (12-31 사용자). 제목 옆 한 줄에 이번 주·다음 주 요약, ‹ › 로 앞뒤 주.
 * 누르면 입출고 관리의 그 날이 든 주로 감. 금액은 보이지 않음. {html, bind(root)}
 */
export async function weekBoard(date) {
  const now = today(), small = isMobile(), SHOW = 3, home = weekOf(date), isNow = home === weekOf(now), got = [];
  // 받은 달의 달력(앞뒤 주까지)에 든 주는 다시 묻지 않음
  const week = async from => {
    const to = addDays(from, 6);
    let r = got.find(g => g.from <= from && g.to >= to);
    if (!r) got.push(r = await api('/inouts', { query: { ym: from.slice(0, 7), leaves: 1 } }));
    const list = r.items.filter(x => x.work_date >= from && x.work_date <= to);
    list.off = (r.leaves || []).filter(x => x.date >= from && x.date <= to); // 승인된 연차·휴가 (12-31 사용자)
    return list;
  };
  const isLive = x => x.status !== 'cancel' && !x.removed, n = (l, k) => l.filter(x => x.kind === k).length;
  const offText = l => l.map(x => `${x.name} ${x.kind}`).join(', ');
  const offRow = l => l.length ? `<span class="io-off" title="승인된 연차·휴가: ${esc(offText(l))}">${l.map(x => `<span><b>${esc(x.name)}</b> ${esc(x.kind)}</span>`).join('')}</span>` : '';
  const go = d => `href="#/inouts/${d}"`;
  const line = (label, from, list, full) => {
    const l = list.filter(isLive), late = k => n(l.filter(x => isLate(x, now)), k), li = late('in'), lo = late('out');
    return `<button type="button" data-week="${from}" title="이 주 보기"><b>${label}</b><span class="in">입고 ${n(l, 'in')}</span><span class="out">출고 ${n(l, 'out')}</span>${full ? `<span>완료 ${l.filter(x => x.status === 'done').length}</span><span${li ? ' class="o"' : ''}>입고 확인 ${li}</span>${lo ? `<span class="o">출고 확인 ${lo}</span>` : ''}` : ''}</button>`;
  };
  const next = addDays(home, 7), sum = line(isNow ? '이번 주' : '이 주', home, await week(home), true) + line(isNow ? '다음 주' : '그다음 주', next, await week(next), false);

  async function draw(from) {
    const to = addDays(from, 6), items = await week(from), days = [...Array(7).keys()].map(i => addDays(from, i)), md = d => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
    // 입출고가 없는 토·일은 좁혀서 평일 칸을 넓힘
    const wide = small ? '' : ` style="grid-template-columns:${days.map((d, i) => i % 6 === 0 && !items.some(x => x.work_date === d) && !items.off.some(x => x.date === d) ? '56px' : 'minmax(0,1fr)').join(' ')}"`;
    const cols = days.map((d, i) => {
      const l = items.filter(x => x.work_date === d), on = l.filter(isLive), cut = l.length > SHOW + 1 ? SHOW : l.length, off = items.off.filter(x => x.date === d);
      const count = ['in', 'out'].filter(k => n(on, k)).map(k => `<span class="io-n ${k}">${small ? '' : KIND[k] + ' '}${n(on, k)}</span>`).join('') + (small && off.length ? `<span class="io-n off">휴 ${off.length}</span>` : '');
      return `<a class="io-day${d === now ? ' today' : ''}" ${go(d)} aria-label="${dayText(d)} 입고 ${n(on, 'in')}건 출고 ${n(on, 'out')}건${off.length ? ` 휴가 ${esc(offText(off))}` : ''}"><span class="io-dh${i === 0 ? ' sun' : i === 6 ? ' sat' : ''}"><b>${small ? Number(d.slice(8)) : md(d)}</b><span>${count}</span></span>${small ? '' : offRow(off) + l.slice(0, cut).map(x => chip(x)).join('') + (l.length > cut ? `<span class="io-more">${l.length - cut}건 더 보기</span>` : l.length || off.length ? '' : '<span class="sub io-none">없음</span>')}</a>`;
    }).join('');
    const day = date >= from && date <= to ? date : days.find(d => items.some(x => x.work_date === d)) || from, on = items.filter(x => x.work_date === day);
    return `<section class="card io-cal io-board${small ? ' small' : ''}" aria-label="주간 입출고 현황"><div class="card-h"><h2>주간 입출고 현황</h2>
      <div class="io-nav"><button type="button" class="btn sm" data-week="${addDays(from, -7)}" aria-label="이전 주">‹</button><span aria-live="polite">${md(from)} ~ ${md(to)}</span><button type="button" class="btn sm" data-week="${addDays(from, 7)}" aria-label="다음 주">›</button>${from === home ? '' : `<button type="button" class="btn sm" data-week="${home}">${isNow ? '이번 주' : '처음 주'}</button>`}</div>
      <div class="io-sum">${sum.replaceAll(`data-week="${from}"`, `data-week="${from}" aria-current="true"`)}</div></div>
      <div class="io-week"${wide}>${[...WEEK].map((w, i) => `<span${i === 0 ? ' class="sun"' : i === 6 ? ' class="sat"' : ''}>${w}</span>`).join('')}</div><div class="io-days"${wide}>${cols}</div>
      ${small ? `<div class="card-b"><b>${dayText(day)}</b>${on.length ? `<div class="io-list" style="margin-top:8px">${on.map(x => `<a ${go(day)}>${chip(x)}</a>`).join('')}</div>` : ' <span class="sub">입출고가 없습니다.</span>'}${items.off.length ? `<div class="io-offs"><b>이 주 연차·휴가</b>${days.map(d => [d, items.off.filter(x => x.date === d)]).filter(([, l]) => l.length).map(([d, l]) => `<div><span>${dayText(d)}</span>${offRow(l)}</div>`).join('')}</div>` : ''}</div>` : ''}</section>`;
  }
  let want = home;
  const bind = root => {
    const el = root.querySelector('.io-board');
    el?.querySelectorAll('[data-week]').forEach(b => { b.onclick = async () => {
      const w = want = b.dataset.week, label = b.getAttribute('aria-label');
      try {
        const html = await draw(w);
        if (w !== want || !el.isConnected) return; // 빨리 여러 번 누르면 마지막 것만
        el.outerHTML = html;
        bind(root);
        if (label) root.querySelector(`.io-nav [aria-label="${label}"]`)?.focus();
      } catch (e) { fail(e); }
    }; });
  };
  return { html: await draw(home), bind };
}

export async function render(page, actions, loaded) {
  // 주소에 날짜가 있으면(#/inouts/2026-12-31, 대시보드에서 옴) 그 날이 든 주로 엶
  if (Array.isArray(loaded)) {
    if (/^20\d\d-\d\d-\d\d$/.test(loaded[0] || '')) Object.assign(view, { span: 'week', mode: 'cal', day: loaded[0], kind: '', center: '', customer: '', need: '' });
    loaded = null;
  }
  const now = today();
  view.ym ||= now.slice(0, 7);
  view.day ||= now;
  const week = view.span === 'week';
  if (week) view.ym = view.day.slice(0, 7);
  // 서버는 달의 앞뒤 주까지 온전히 보내므로 어느 주든 그 날이 든 달 하나로 다 보임
  const [from, to] = week ? [weekOf(view.day), addDays(weekOf(view.day), 6)] : [`${view.ym}-01`, `${view.ym}-31`];
  const r = loaded && loaded.from <= from && loaded.to >= to ? loaded : await api('/inouts', { query: { ym: view.ym } });
  const inSpan = x => x.work_date >= from && x.work_date <= to, spanName = week ? '이 주' : '이 달';
  const again = msg => render(page, actions).then(() => msg && toast(msg));
  const late = x => isLate(x, now);
  // 청구 방식이나 단가·수량이 비어 금액을 못 내는 것 (금액을 못 보는 직원은 방식만)
  const unbilled = x => x.status !== 'cancel' && !x.removed && (!x.bill_method || (r.can_amount && x.amount === null));
  const match = x => (!view.kind || x.kind === view.kind) && (!view.center || x.center === view.center) && (!view.customer || x.customer_name === view.customer)
    && (!view.need || (view.need === 'late' ? late(x) : unbilled(x)));

  actions.innerHTML = `${r.can_link && !isMobile() ? `<button type="button" class="btn" data-link>${icon.link}구글 캘린더 연결</button>` : ''}${r.can_edit ? `<button type="button" class="btn io-new in" data-new="in">${icon.plus}입고 등록</button><button type="button" class="btn io-new out" data-new="out">${icon.plus}출고 등록</button>` : ''}`;
  actions.querySelector('[data-link]')?.addEventListener('click', () => connect().catch(fail));
  const newDay = () => week ? (isMobile() || now < from || now > to ? view.day : now) : (view.ym === view.day.slice(0, 7) ? view.day : view.ym === now.slice(0, 7) ? now : `${view.ym}-01`);
  actions.querySelectorAll('[data-new]').forEach(b => { b.onclick = () => edit(null, { kind: b.dataset.new, work_date: week || isMobile() ? newDay() : view.ym === now.slice(0, 7) ? now : `${view.ym}-01` }); });

  const seg = (name, list) => `<div class="seg" role="group">${list.map(([v, l]) => `<button type="button" data-${name}="${v}" aria-pressed="${view[name] === v}">${l}</button>`).join('')}</div>`;
  const out = r.sync.connected && r.sync.out;
  const syncText = !r.sync.import ? '구글에서 가져오기 꺼짐' : r.sync.connected ? (r.sync.at ? `구글 캘린더에서 ${mdhm(r.sync.at, now)}에 받음` : '구글에서 첫 전송을 기다리는 중') : '구글 캘린더와 아직 연결되지 않음';
  page.innerHTML = `
  <div class="io-bar">${seg('span', [['month', '월별'], ['week', '주간']])}<div class="io-month"><button type="button" class="btn sm" data-move="-1" aria-label="이전 ${week ? '주' : '달'}">‹</button><label>${week ? `<input type="date" class="inp" data-wd value="${view.day}" aria-label="이 날짜가 든 주">` : `<input type="month" class="inp" data-ym value="${view.ym}" aria-label="달">`}</label><button type="button" class="btn sm" data-move="1" aria-label="다음 ${week ? '주' : '달'}">›</button><button type="button" class="btn sm" data-now>${week ? '이번 주' : '이번 달'}</button></div>${week ? `<b class="io-range">${dayText(from)} ~ ${dayText(to)}</b>` : ''}
    ${seg('mode', [['cal', '달력'], ['list', '목록']])}${seg('kind', [['', '전체'], ['in', '<i class="io-dot in"></i>입고'], ['out', '<i class="io-dot out"></i>출고']])}
    <select class="inp" data-center aria-label="센터">${nameOptions(r.centers, view.center, '모든 센터')}</select><span class="io-cust"><select class="inp" data-customer aria-label="고객사">${nameOptions(r.customers, view.customer, '모든 고객사')}</select></span>
    <span class="sub${r.sync.stale ? ' o' : ''}">${syncText}${r.sync.stale ? ' · 한 시간 넘게 소식이 없습니다' : ''}${out ? `<br>${out.error ? `<span class="o">${esc(out.customer)} 입고를 구글에 적지 못했습니다: ${esc(out.error)}</span>` : out.at ? `${esc(out.customer)} 입고를 구글로 ${mdhm(out.at, now)}에 맞춤` : `<span class="o">${esc(out.customer)} 입고를 구글로 보내려면 새 연결 코드를 붙여넣어 주세요</span>`}` : ''}</span></div>
  <section class="kpis io-kpis" data-kpis></section><div data-body></div>`;
  const $ = q => page.querySelector(q);
  const jump = () => render(page, actions, r).catch(fail); // 이미 받은 기간 안의 주는 다시 묻지 않음
  $('[data-ym]')?.addEventListener('change', e => { if (e.target.value) { view.ym = e.target.value; again().catch(fail); } });
  $('[data-wd]')?.addEventListener('change', e => { if (e.target.value) { view.day = e.target.value; jump(); } });
  page.querySelectorAll('[data-move]').forEach(b => { b.onclick = () => { const n = Number(b.dataset.move); if (week) { view.day = addDays(from, n * 7); jump(); } else { view.ym = moveYm(view.ym, n); again().catch(fail); } }; });
  $('[data-now]').onclick = () => { view.ym = now.slice(0, 7); view.day = now; again().catch(fail); };
  page.querySelectorAll('[data-span]').forEach(b => { b.onclick = () => {
    if (b.dataset.span === view.span) return;
    // 보던 달의 주로: 보던 날이 그 달에 없으면 이번 달은 오늘, 다른 달은 1일
    if (!week && !view.day.startsWith(view.ym)) view.day = now.startsWith(view.ym) ? now : `${view.ym}-01`;
    view.span = b.dataset.span;
    if (week) again().catch(fail); else jump();
  }; });
  page.querySelectorAll('.seg button:not([data-span])').forEach(b => { b.onclick = () => { const k = Object.keys(b.dataset)[0]; view[k] = b.dataset[k]; b.parentElement.querySelectorAll('button').forEach(o => o.setAttribute('aria-pressed', String(o === b))); draw(); }; });
  $('[data-center]').onchange = e => { view.center = e.target.value; draw(); };
  $('[data-customer]').onchange = e => { view.customer = e.target.value; draw(); };
  combo($('[data-customer]'), { placeholder: '모든 고객사' });
  draw();

  function draw() {
    const items = r.items.filter(match), month = items.filter(inSpan), live = month.filter(x => x.status !== 'cancel' && !x.removed);
    const sum = (list, f) => list.reduce((a, x) => a + (f(x) || 0), 0), of = k => live.filter(x => x.kind === k);
    const box = live.filter(x => x.unit === 'container'), feet = [...new Set(box.map(x => x.spec || '피트 미정'))].sort();
    const base = r.items.filter(inSpan), nLate = base.filter(late).length, nBill = base.filter(unbilled).length;
    const kpi = (k, cls) => { const l = of(k), p = sum(l, x => x.pallets); return `<div class="kpi io-k ${cls}"><span class="l"><i class="io-dot ${k}"></i>${KIND[k]}</span><span class="v">${l.length}<small> 건</small></span><span class="sub">${l.filter(x => x.status === 'done').length}건 완료${p ? ` · ${num(p)}파레트` : ''}</span></div>`; };
    const need = (k, label, n, sub) => `<button type="button" class="kpi${n ? ' warn' : ''}" data-need="${k}" aria-pressed="${view.need === k}"><span class="l">${label}</span><span class="v">${n}<small> 건</small></span><span class="sub">${view.need === k ? '이것만 보는 중 · 누르면 전체' : sub}</span></button>`;
    $('[data-kpis]').innerHTML = `${kpi('in', '')}${kpi('out', '')}<div class="kpi"><span class="l">컨테이너</span><span class="v">${sum(box, x => x.unit_qty)}<small> 대</small></span><span class="sub">${feet.map(f => `${esc(f)} ${sum(box.filter(x => (x.spec || '피트 미정') === f), x => x.unit_qty)}대`).join(' · ') || `${spanName}에 없음`}</span></div>
      ${r.can_amount ? `<div class="kpi dark"><span class="l">청구 금액</span><span class="v">${won(sum(live, x => x.amount))}<small> 원</small></span><span class="sub">부가세 뺀 금액 · 단가를 정한 것만</span></div>` : ''}
      ${need('late', '완료 확인 필요', nLate, '날짜가 지났는데 아직 예정')}${need('bill', '청구 방식 미정', nBill, r.can_amount ? '방식이나 단가가 비어 있음' : '방식이 비어 있음')}`;
    page.querySelectorAll('[data-need]').forEach(b => { b.onclick = () => { view.need = view.need === b.dataset.need ? '' : b.dataset.need; draw(); }; });
    if (view.mode === 'list') list(month); else if (week && isMobile()) agenda(month); else calendar(items);
  }

  function calendar(items) {
    const days = [], small = isMobile();
    for (let d = week ? from : r.from; d <= (week ? to : r.to) && days.length < 42; d = addDays(d, 1)) days.push(d);
    const SHOW = week ? Infinity : 4, on = d => items.filter(x => x.work_date === d);
    $('[data-body]').innerHTML = `<section class="card io-cal${small ? ' small' : week ? ' week' : ''}"><div class="io-week">${[...WEEK].map((w, i) => `<span${i === 0 ? ' class="sun"' : i === 6 ? ' class="sat"' : ''}>${w}</span>`).join('')}</div><div class="io-days">${days.map(d => {
      const l = on(d), live = l.filter(x => x.status !== 'cancel' && !x.removed), n = k => live.filter(x => x.kind === k).length, wd = new Date(`${d}T00:00`).getDay();
      const count = ['in', 'out'].filter(k => n(k)).map(k => `<span class="io-n ${k}">${small ? '' : KIND[k] + ' '}${n(k)}</span>`).join('');
      return `<div class="io-day${week || d.startsWith(view.ym) ? '' : ' other'}${d === now ? ' today' : ''}${small && d === view.day ? ' sel' : ''}" data-d="${d}"><button type="button" class="io-dh${wd === 0 ? ' sun' : wd === 6 ? ' sat' : ''}" aria-label="${dayText(d)} 입고 ${n('in')}건 출고 ${n('out')}건"><b>${week ? `${Number(d.slice(5, 7))}/` : ''}${Number(d.slice(8))}</b><span>${count}</span></button>${small ? '' : l.slice(0, l.length > SHOW + 1 ? SHOW : l.length).map(x => chip(x, r.items.indexOf(x))).join('') + (l.length > SHOW + 1 ? `<button type="button" class="io-more">${l.length - SHOW}건 더 보기</button>` : '')}</div>`;
    }).join('')}</div></section>${small ? '<section class="card" data-day></section>' : ''}`;
    const body = $('[data-body]');
    body.querySelector('.io-days').onclick = e => {
      const c = e.target.closest('[data-i]'), d = e.target.closest('[data-d]')?.dataset.d;
      if (c) return edit(r.items[c.dataset.i]);
      if (!d) return;
      if (!small) return dayModal(d);
      view.day = d;
      body.querySelectorAll('.io-day').forEach(x => x.classList.toggle('sel', x.dataset.d === d));
      showDay();
    };
    const showDay = () => { if (!small) return; if (!days.includes(view.day)) view.day = days.find(d => d.startsWith(view.ym)); const b = body.querySelector('[data-day]'); b.innerHTML = `<div class="card-h"><h2>${dayText(view.day)}</h2></div><div class="card-b">${dayList(on(view.day))}</div>`; bindDay(b); };
    showDay();
  }

  /** 휴대폰의 주간: 날마다 이어서 */
  function agenda(l) {
    const days = [...Array(7).keys()].map(i => addDays(from, i)), body = $('[data-body]');
    body.innerHTML = `<section class="card io-agenda">${days.map(d => { const on = l.filter(x => x.work_date === d); return `<div class="${d === now ? 'today' : ''}"><button type="button" class="io-dh" data-day="${d}"><b>${dayText(d)}</b>${on.length ? '' : '<span class="sub">없음</span>'}</button>${on.length ? dayList(on) : ''}</div>`; }).join('')}</section>`;
    body.querySelectorAll('[data-day]').forEach(b => { b.onclick = () => dayModal(b.dataset.day); });
    bindDay(body);
  }

  function dayList(l) { return l.length ? `<div class="io-list">${l.map(x => { const i = r.items.indexOf(x); return `<div class="io-row">${chip(x, i)}${x.center ? `<span class="sub">${esc(x.center)}</span>` : ''}${r.can_edit && x.status === 'plan' ? `<button type="button" class="btn sm" data-done="${i}">완료</button>` : x.status === 'cancel' ? '' : `<span class="pill${x.status === 'done' ? ' green' : ''}">${STATUS[x.status]}</span>`}</div>`; }).join('')}</div>` : '<div class="empty">입출고가 없습니다.</div>'; }
  function bindDay(root, close = () => {}) {
    root.querySelectorAll('[data-i]').forEach(b => { b.onclick = () => { close(); edit(r.items[b.dataset.i]); }; });
    root.querySelectorAll('[data-done]').forEach(b => { b.onclick = async () => { b.disabled = true; try { await api('/inouts/bulk', { method: 'PUT', body: { ids: [r.items[b.dataset.done].id], set: { status: 'done' } } }); close(); await again('완료로 바꿨습니다.'); } catch (e) { b.disabled = false; fail(e); } }; });
  }
  function dayModal(d) {
    const m = modal(dayText(d), dayList(r.items.filter(x => match(x) && x.work_date === d)), { footer: r.can_edit ? `<button type="button" class="btn io-new in" data-new="in">${icon.plus}입고 등록</button><button type="button" class="btn io-new out" data-new="out">${icon.plus}출고 등록</button>` : '<button type="button" class="btn" data-close>닫기</button>' });
    bindDay(m.el, m.close);
    m.el.querySelectorAll('[data-new]').forEach(b => { b.onclick = () => { m.close(); edit(null, { kind: b.dataset.new, work_date: d }); }; });
  }

  function list(month) {
    const money = r.can_amount, live = month.filter(x => x.status !== 'cancel' && !x.removed);
    const by = {};
    for (const x of live) {
      const g = by[x.customer_name || ''] ||= { in: 0, out: 0, truck: 0, container: 0, pallets: 0, boxes: 0, amount: 0, open: 0 };
      g[x.kind]++; if (x.unit) g[x.unit] += x.unit_qty; g.pallets += x.pallets || 0; g.boxes += x.boxes || 0; g.amount += x.amount || 0; if (unbilled(x)) g.open++;
    }
    const names = Object.keys(by).sort((a, b) => (a === '') - (b === '') || by[b].amount - by[a].amount || a.localeCompare(b, 'ko'));
    const bill = x => x.bill_method ? `${esc(r.methods[x.bill_method].name)}${money && r.methods[x.bill_method].paid ? `<div class="sub">${x.unit_price === null ? '단가 미정' : `${num(x.unit_price)}원`}</div>` : ''}` : '<span class="pill orange">미정</span>';
    $('[data-body]').innerHTML = `${names.length ? `<section class="card" style="margin-bottom:16px"><div class="card-h"><h2>고객사별 합계</h2><span class="sub">취소한 것은 뺐습니다</span></div><div class="scroll-x"><table class="t"><thead><tr><th>고객사</th><th class="r">입고</th><th class="r">출고</th><th class="r">차량</th><th class="r">컨테이너</th><th class="r">파레트</th><th class="r">박스</th><th class="r">청구 미정</th>${money ? '<th class="r">청구 금액</th>' : ''}</tr></thead><tbody>${names.map(n => { const g = by[n], c = v => v ? num(v) : '<span class="sub">0</span>'; return `<tr><td>${n ? `<b>${esc(n)}</b>` : '<span class="pill orange">고객사 미정</span>'}</td>${['in', 'out', 'truck', 'container', 'pallets', 'boxes'].map(k => `<td class="r">${c(g[k])}</td>`).join('')}<td class="r">${g.open ? `<span class="pill orange">${g.open}</span>` : '<span class="sub">0</span>'}</td>${money ? `<td class="r"><b>${won(g.amount)}</b></td>` : ''}</tr>`; }).join('')}</tbody></table></div></section>` : ''}
    <section class="card"><div class="card-h"><h2>입출고 목록</h2><span class="sub">${month.length}건</span></div>${r.can_edit && month.length && !isMobile() ? `<form class="io-bulk" data-bulk><b data-n>고른 줄 0건</b><label class="field">상태<select class="inp" name="status"><option value="">그대로</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label><label class="field">고객사<select class="inp" name="customer_name">${nameOptions(r.customers, '', '그대로')}</select></label><label class="field">센터<select class="inp" name="center">${nameOptions(r.centers, '', '그대로')}</select></label><label class="field">청구 방식<select class="inp" name="bill_method"><option value="">그대로</option>${Object.entries(r.methods).map(([k, v]) => `<option value="${k}">${esc(v.name)}</option>`).join('')}</select></label>${money ? '<label class="field">단가 (원)<input class="inp num" name="unit_price" inputmode="decimal" placeholder="그대로"></label>' : ''}<button class="btn primary" disabled>한꺼번에 바꾸기</button></form>` : ''}
    ${month.length ? `<div class="scroll-x"><table class="t"><thead><tr>${r.can_edit && !isMobile() ? '<th><input type="checkbox" data-all aria-label="모두 고르기"></th>' : ''}<th>날짜</th><th>구분</th><th>상태</th><th>고객사</th><th>품목·내용</th><th>차량·컨테이너</th><th class="r">파레트</th><th>센터</th><th>청구 방식</th>${money ? '<th class="r">청구 금액</th>' : ''}</tr></thead><tbody>${month.map(x => { const i = r.items.indexOf(x); return `<tr class="click" data-i="${i}">${r.can_edit && !isMobile() ? `<td><input type="checkbox" data-ck="${x.id}" aria-label="${esc(nameOf(x))} 고르기"></td>` : ''}<td>${esc(dayText(x.work_date).replace('월 ', '/').replace('일', ''))}${x.work_time ? ` <b>${esc(x.work_time)}</b>` : ''}</td><td><span class="io-n ${x.kind}">${KIND[x.kind]}</span></td><td><span class="pill${x.status === 'done' ? ' green' : late(x) ? ' orange' : x.status === 'cancel' ? ' io-x' : ''}">${late(x) ? '완료 확인' : STATUS[x.status]}</span>${x.removed ? '<div class="sub o">구글에서 지워짐</div>' : ''}</td><td>${x.customer_name ? `<b>${esc(x.customer_name)}</b>` : '<span class="sub o">미정</span>'}</td><td class="wrap">${esc(x.item || '')}${x.memo ? `<div class="sub">${esc(x.memo)}</div>` : ''}</td><td>${esc(loadText({ ...x, pallets: null })) || '<span class="sub">—</span>'}</td><td class="r">${num(x.pallets) || '<span class="sub">—</span>'}</td><td>${esc(x.center || '')}</td><td>${bill(x)}</td>${money ? `<td class="r">${x.amount === null ? '<span class="sub">—</span>' : `<b>${won(x.amount)}</b>`}</td>` : ''}</tr>`; }).join('')}</tbody></table></div>` : `<div class="empty">${spanName}에 맞는 입출고가 없습니다.</div>`}</section>`;
    const body = $('[data-body]'), form = body.querySelector('[data-bulk]'), cks = [...body.querySelectorAll('[data-ck]')];
    body.querySelectorAll('tr[data-i]').forEach(t => { t.onclick = e => { if (!e.target.closest('[data-ck]')) edit(r.items[t.dataset.i]); }; });
    if (!form) return;
    combo(form.elements.customer_name, { placeholder: '그대로' });
    const count = () => { const n = cks.filter(c => c.checked).length; form.querySelector('[data-n]').textContent = `고른 줄 ${n}건`; form.querySelector('.primary').disabled = !n; };
    cks.forEach(c => { c.onchange = count; c.closest('td').onclick = e => { e.stopPropagation(); if (e.target !== c) { c.checked = !c.checked; count(); } }; });
    body.querySelector('[data-all]').onchange = e => { cks.forEach(c => { c.checked = e.target.checked; }); count(); };
    form.elements.unit_price?.addEventListener('input', e => liveComma(e.target));
    form.onsubmit = async e => {
      e.preventDefault();
      const b = form.querySelector('.primary'), f = formData(form), set = Object.fromEntries(['status', 'customer_name', 'center', 'bill_method', 'unit_price'].map(k => [k, f[k]]).filter(([, v]) => v));
      if (!Object.keys(set).length) return toast('바꿀 내용을 골라 주세요.', true);
      b.disabled = true;
      try {
        const res = await api('/inouts/bulk', { method: 'PUT', body: { ids: cks.filter(c => c.checked).map(c => c.dataset.ck), set } });
        await again(`${res.done}건을 바꿨습니다.`);
        if (res.skipped.length) modal('바꾸지 못한 줄', `<p style="margin:0">아래 ${res.skipped.length}건은 그대로 두었습니다.</p><ul style="margin:0;padding-left:20px;line-height:1.8">${res.skipped.map(s => { const x = r.items.find(y => y.id === s.id); return `<li>${esc(dayText(x.work_date))} ${esc(nameOf(x))}: ${esc(s.why)}</li>`; }).join('')}</ul>`, { footer: '<button type="button" class="btn primary" data-close>확인</button>' });
      } catch (err) { b.disabled = false; fail(err); }
    };
  }

  function edit(x, preset = {}) {
    const v = x || { status: 'plan', unit_qty: 1, center: view.center, customer_name: view.customer, ...preset }, ro = !r.can_edit, lock = x?.lock, dis = c => (c ? ' disabled' : '');
    const radio = (name, list, val) => `<div class="seg io-seg" role="radiogroup">${list.map(([k, l]) => `<label><input type="radio" name="${name}" value="${k}"${String(val ?? '') === k ? ' checked' : ''}${dis(ro)}><span>${l}</span></label>`).join('')}</div>`;
    const m = modal(x ? `${KIND[x.kind]} 내용` : '입출고 등록', `<form class="io-form" autocomplete="off">
      ${x?.google ? `<div class="notice${x.removed ? '' : ' navy'}">${icon.link}<div>${x.removed ? '구글 캘린더에서 지워진 일정입니다. 실제로 있었는지 확인해 주세요.' : x.lock ? '구글 캘린더에서 온 일정입니다. 날짜와 시간은 구글에서 고치면 따라 바뀝니다.' : '구글 캘린더에서 받아 둔 일정입니다. 여기서 고쳐도 구글 캘린더는 바뀌지 않습니다.'}<br><b>${esc(x.g_title)}</b>${x.g_note ? `<br>${esc(x.g_note)}` : ''}</div></div>` : x?.outgoing ? `<div class="notice navy">${icon.link}<div>구글 캘린더 "${esc(r.sync.out.calendar)}"에도 올라가는 입고입니다. 고치거나 취소·삭제하면 5분쯤 뒤 캘린더도 바뀝니다. 단가와 메모는 보내지 않습니다.</div></div>` : ''}
      <div class="io-two"><div class="field">구분${radio('kind', [['in', '<i class="io-dot in"></i>입고'], ['out', '<i class="io-dot out"></i>출고']], v.kind)}</div><div class="field">상태${radio('status', Object.entries(STATUS), v.status)}</div></div>
      <div class="grid g3"><label class="field">날짜<input type="date" class="inp" name="work_date" value="${esc(v.work_date || '')}"${dis(ro || lock)}></label><label class="field">시간<input type="time" class="inp" name="work_time" value="${esc(v.work_time || '')}"${dis(ro || lock)}></label><label class="field">센터<select class="inp" name="center"${dis(ro)}>${nameOptions(r.centers, v.center || '', '정하지 않음')}</select></label></div>
      <div class="grid g2"><label class="field"><span>고객사${x?.google ? '' : ' <span class="o">필수</span>'}</span><select class="inp" name="customer_name"${dis(ro)}>${nameOptions(r.customers, v.customer_name || '', '선택')}</select></label><label class="field">품목·내용<input class="inp" name="item" maxlength="200" value="${esc(v.item || '')}" placeholder="예: A4용지"${dis(ro)}></label></div>
      <fieldset class="io-box"><legend>차량·수량</legend>
        ${radio('unit', [['truck', '차량'], ['container', '컨테이너'], ['', '정하지 않음']], v.unit || '')}
        <div data-spec class="io-specs"></div>
        <div class="grid g3"><label class="field"><span data-ql>대수</span><select class="inp" name="unit_qty"${dis(ro)}>${[...new Set([...Array(20).keys()].map(i => i + 1).concat(v.unit_qty || 1))].map(n => `<option${n === (v.unit_qty || 1) ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="field">파레트 수량<input class="inp num" name="pallets" list="io-plt" inputmode="numeric" maxlength="6" value="${num(v.pallets)}" placeholder="고르거나 적기"${dis(ro)}><datalist id="io-plt">${[...Array(40).keys()].map(i => `<option value="${i + 1}">`).join('')}</datalist></label><label class="field">박스 수량<input class="inp num" name="boxes" inputmode="numeric" value="${num(v.boxes)}"${dis(ro)}></label></div>
        <div class="grid g2"><label class="field">상하차 방법<select class="inp" name="handling"${dis(ro)}><option value="">정하지 않음</option>${Object.entries(r.handling).map(([k, l]) => `<option value="${k}"${v.handling === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label><label class="field"><span data-pl>차량번호</span><input class="inp" name="plate_no" maxlength="30" value="${esc(v.plate_no || '')}"${dis(ro)}></label></div></fieldset>
      <fieldset class="io-box"><legend>비용 청구 방식</legend><div class="io-specs">${Object.entries(r.methods).map(([k, t]) => `<label class="io-pick"><input type="radio" name="bill_method" value="${k}"${v.bill_method === k ? ' checked' : ''}${dis(ro)}><span>${esc(t.name)}</span></label>`).join('')}</div>
        ${r.can_amount ? `<div class="io-money" data-money><label class="field"><span>단가 (원, 부가세 별도)</span><input class="inp num" name="unit_price" inputmode="decimal" value="${v.unit_price == null ? '' : num(v.unit_price)}"${dis(ro)}></label><div data-sum></div></div><span class="sub" data-from></span>` : ''}</fieldset>
      <label class="field">메모<input class="inp" name="memo" maxlength="500" value="${esc(v.memo || '')}"${dis(ro)}></label></form>`,
    { wide: true, footer: `${x && r.can_edit && !lock ? '<button type="button" class="btn" data-del style="margin-right:auto">삭제</button>' : ''}<button type="button" class="btn" data-close>닫기</button>${ro ? '' : `${x?.status === 'plan' ? '<button type="button" class="btn" data-finish>저장하고 완료</button>' : ''}<button type="button" class="btn primary" data-ok>저장</button>`}` });
    const f = m.el.querySelector('form'), q = s => m.el.querySelector(s), val = k => formData(f)[k] || '', price = f.elements.unit_price;
    let spec = v.spec || '';
    const drawSpec = () => {
      const u = val('unit'), base = u === 'truck' ? r.trucks : u === 'container' ? r.feet : [], all = spec && u === v.unit && !base.includes(spec) ? [...base, spec] : base;
      if (!all.includes(spec)) spec = '';
      q('[data-spec]').hidden = !u;
      q('[data-spec]').innerHTML = all.map(s => `<label class="io-pick"><input type="radio" name="spec" value="${esc(s)}"${s === spec ? ' checked' : ''}${dis(ro)}><span>${esc(u === 'container' ? s.replace('ft', '피트') : s)}</span></label>`).join('');
      q('[data-ql]').textContent = u === 'container' ? '컨테이너 대수' : '차량 대수';
      q('[data-pl]').textContent = u === 'container' ? '컨테이너 번호' : '차량번호';
    };
    const count = s => { const n = String(s || '').replace(/[,\s]/g, ''); return n === '' ? null : Number(n); };
    const money = () => {
      if (!price) return;
      const t = r.methods[val('bill_method')], p = count(price.value), n = t?.by ? count(val(t.by)) : 1;
      q('[data-money]').hidden = !t?.paid;
      q('[data-sum]').innerHTML = !t?.paid ? '' : t.by && !n ? `<span class="sub o">${t.by === 'pallets' ? '파레트' : '박스'} 수량을 적으면 금액이 나옵니다.</span>` : p === null ? '<span class="sub">단가를 적으면 금액이 나옵니다.</span>' : `<span class="sub">${t.by ? `${num(n)}${{ unit_qty: '대', pallets: '파레트', boxes: '박스' }[t.by]} × ${num(p)}원` : '건당'}</span><b>${won(Math.round(n * p))}원</b>`;
    };
    // 같은 고객사의 지난 방식·단가를 미리 채움. 사람이 적은 단가는 건드리지 않음
    let auto = v.unit_price == null, asked = 0;
    const last = async () => {
      if (!price || !auto || ro || !val('customer_name') || !val('kind')) return;
      const no = ++asked, r2 = await api('/inouts/price', { query: { customer: val('customer_name'), kind: val('kind'), spec: val('spec'), method: val('bill_method') } }).catch(() => null);
      if (no !== asked || !auto || !m.el.isConnected) return;
      const l = r2?.found;
      if (l && !val('bill_method')) f.querySelector(`[name=bill_method][value="${l.bill_method}"]`).checked = true;
      price.value = l?.unit_price == null ? '' : num(l.unit_price);
      q('[data-from]').textContent = l ? `${l.work_date} 같은 고객사 ${KIND[val('kind')]}의 청구 방식${l.unit_price == null ? '' : '과 단가'}를 가져왔습니다.` : '';
      money();
    };
    combo(f.elements.customer_name, { placeholder: '이름을 적어 찾기' });
    drawSpec(); money(); if (!x) last();
    f.addEventListener('change', e => {
      const n = e.target.name;
      if (n === 'unit') drawSpec();
      if (n === 'spec') spec = e.target.value;
      if (['kind', 'customer_name', 'unit', 'spec', 'bill_method'].includes(n)) last();
      money();
    });
    f.addEventListener('input', e => { if (['pallets', 'boxes', 'unit_price'].includes(e.target.name)) liveComma(e.target); if (e.target === price) { auto = false; q('[data-from]').textContent = ''; } money(); });
    let busy = false;
    const go = async done => {
      if (busy || ro) return;
      busy = true;
      const b = formData(f);
      if (done) b.status = 'done';
      try { await api(x ? `/inouts/${x.id}` : '/inouts', { method: x ? 'PUT' : 'POST', body: b }); m.close(); if (!x) { view.ym = b.work_date.slice(0, 7); view.day = b.work_date; } await again('저장했습니다.'); } catch (e) { busy = false; showErrors(f, e); }
    };
    q('[data-ok]')?.addEventListener('click', () => go(false));
    q('[data-finish]')?.addEventListener('click', () => go(true));
    f.onsubmit = e => { e.preventDefault(); go(false); };
    q('[data-del]')?.addEventListener('click', async () => {
      if (!confirm(`${dayText(x.work_date)} ${nameOf(x)} ${KIND[x.kind]}를 지울까요?`)) return;
      try { await api(`/inouts/${x.id}`, { method: 'DELETE' }); m.close(); await again('지웠습니다.'); } catch (e) { fail(e); }
    });
  }

  async function connect() {
    const s = await api('/inouts/sync'), c = s.sync;
    const m = modal('구글 캘린더 연결', `
      <div class="notice navy">${icon.link}<div>${c.connected ? (c.at ? `연결되어 있습니다. 마지막으로 받은 시각 ${esc(mdhm(c.at))}` : '연결 코드를 만들었고, 구글에서 첫 전송을 기다리고 있습니다.') : '이름에 "입고"나 "출고"가 들어 있는 구글 캘린더의 일정이 ERP 달력에 들어옵니다. 캘린더를 공개하지 않아도 되고, 일정이 바뀔 때와 5분마다 맞춰집니다.'}</div></div>
      ${s.calendars.length ? `<form data-c class="io-sync"><section><b>ERP 입고를 구글로 보내기</b><p class="sub" style="margin:4px 0 8px">고른 고객사의 입고를 ERP에서 등록하면 캘린더에도 적습니다. 날짜·시간·품목·차량·수량만 보내고 단가·청구 방식·메모는 보내지 않습니다. 캘린더를 바꾸면 이미 보낸 일정은 앞 캘린더에 남습니다.</p><div class="grid g2"><label class="field">고객사<select class="inp" name="out_customer">${nameOptions(r.customers, c.out?.customer || '', '정하지 않음')}</select></label><label class="field">캘린더<select class="inp" name="out_calendar"><option value="">보내지 않음</option>${s.calendars.filter(k => k.kind === 'in').map(k => `<option value="${esc(k.id)}"${c.out?.id === k.id ? ' selected' : ''}>${esc(k.name)}</option>`).join('')}</select></label></div></section>
      <section><b>구글에서 받는 캘린더</b><p style="margin:6px 0"><label><input type="checkbox" name="import"${c.import ? ' checked' : ''}> 구글에서 가져오기</label> <span class="sub">끄면 새 일정이 들어오지 않고, 이미 받은 입출고는 남아 ERP에서 날짜까지 고칠 수 있습니다</span></p><p class="sub" style="margin:4px 0 8px">한 고객사만 쓰는 캘린더면 고객사를 정해 두세요. 제목에 고객사가 없는 일정에 들어가고, 지금 비어 있는 줄도 채웁니다.</p><div class="io-cals">${s.calendars.map((k, i) => `<div class="io-calrow"><span><span class="io-n ${k.kind}">${KIND[k.kind]}</span> <b>${esc(k.name)}</b> <span class="sub">${k.count}건</span></span><label class="field">기본 고객사<select class="inp" name="customer${i}">${nameOptions(r.customers, k.customer || '', '정하지 않음')}</select></label><label class="field">기본 센터<select class="inp" name="center${i}">${nameOptions(r.centers, k.center || '', '정하지 않음')}</select></label></div>`).join('')}</div></section></form>` : ''}
      <section><b>연결 방법</b> <span class="sub">입고 캘린더를 볼 수 있는 구글 계정으로 한 번만 합니다</span>
        <ol style="margin:8px 0 0;padding-left:20px;line-height:1.9">
          <li><button type="button" class="btn sm primary" data-key>${c.connected ? '새 코드 복사' : '코드 복사'}</button> ${c.connected ? '<span class="sub">새로 만들면 이전 코드는 멈춥니다</span>' : ''}</li>
          <li><a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">구글 Apps Script 새 프로젝트</a>를 엽니다.${c.connected ? ' 전에 만든 프로젝트가 있으면 새로 만들지 말고 <a href="https://script.google.com/home" target="_blank" rel="noopener">그 프로젝트</a>를 엽니다.' : ''}</li>
          <li>적혀 있던 글을 모두 지우고 붙여넣은 뒤 저장합니다. 코드는 <b>const BP_ERP_URL</b>로 시작해야 합니다.</li>
          <li>위쪽 함수 목록에서 <b>bpInoutConnect</b>를 고르고 <b>실행</b>을 누릅니다.</li>
          <li>구글이 권한을 물으면 허용합니다. "확인하지 않은 앱"이 나오면 고급 › 이동을 누릅니다.</li>
        </ol>
        <textarea class="inp" data-code readonly rows="5" hidden style="margin-top:8px;font-family:monospace;font-size:12px" aria-label="연결 코드"></textarea>
        <span class="sub">코드 안에 연결 키가 들어 있습니다. 카톡이나 메일로 보내거나 이 프로젝트를 공유하지 마세요.</span></section>`,
    { wide: true, footer: `${c.connected ? '<button type="button" class="btn warn" data-drop>연결 끊기</button><span class="spacer"></span>' : ''}<button type="button" class="btn" data-close>닫기</button>${s.calendars.length ? '<button type="button" class="btn primary" data-save>캘린더 설정 저장</button>' : ''}` });
    const q = k => m.el.querySelector(k);
    m.el.querySelectorAll('[data-c] [name^=customer], [data-c] [name=out_customer]').forEach(k => combo(k, { placeholder: '정하지 않음' }));
    q('[data-key]').onclick = async () => {
      const code = q('[data-code]');
      // 이 창에서 이미 만들었으면 같은 코드를 다시 복사 (새로 만들면 방금 붙여넣은 코드가 멈춤)
      if (!code.value) {
        if (c.connected && !confirm('새 코드를 만들면 지금 쓰는 코드는 더 이상 보내지 못합니다. 계속할까요?')) return;
        try {
          const { key } = await api('/inouts/key', { method: 'POST' });
          code.value = calendarScript(new URL('api/inouts/push', location.href.split('#')[0]).href, key);
        } catch (e) { return fail(e); }
        q('[data-key]').textContent = '코드 다시 복사';
      }
      code.hidden = false; code.focus(); code.select();
      try { await navigator.clipboard.writeText(code.value); toast('복사했습니다. Apps Script 프로젝트에 붙여넣으세요.'); } catch { toast('코드가 선택되어 있습니다. Ctrl+C로 복사하세요.'); }
    };
    q('[data-drop]')?.addEventListener('click', async () => {
      if (!confirm('구글 캘린더에서 더 이상 일정을 받지 않습니다. 이미 받은 것은 남습니다. 연결을 끊을까요?')) return;
      try { await api('/inouts/key', { method: 'DELETE' }); m.close(); await again('연결을 끊었습니다.'); } catch (e) { fail(e); }
    });
    q('[data-save]')?.addEventListener('click', async () => {
      const v = formData(q('[data-c]')), on = q('[name=import]').checked;
      if (c.import && !on && !confirm('구글에서 새 일정을 가져오지 않습니다. 이미 받은 것은 남습니다. 끌까요?')) return;
      if (!c.import && on && !confirm('다시 켜면 구글에서 온 입출고의 날짜와 시간이 구글 캘린더 내용으로 돌아갑니다. 켤까요?')) return;
      try { const res = await api('/inouts/sync', { method: 'PUT', body: { import: on, out: { calendar: v.out_calendar, customer: v.out_customer }, calendars: Object.fromEntries(s.calendars.map((k, i) => [k.id, { customer: v[`customer${i}`], center: v[`center${i}`] }])) } }); m.close(); await again(res.filled ? `저장했습니다. 비어 있던 ${res.filled}칸을 채웠습니다.` : '저장했습니다.'); } catch (e) { fail(e); }
    });
  }
}
