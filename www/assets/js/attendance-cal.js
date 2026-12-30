// 근태 관리의 달력 (12-30 사용자: 입출고 화면과 같이 달력 형태로). 모양은 입출고 달력(io-cal)의 것을 함께 씀
import { esc, icon, modal } from './core.js';

const WEEK = '일월화수목금토';
export const LEAVE = { annual: '연차', half: '반차', paid: '유급휴가', unpaid: '무급휴가', leave: '연차', absent: '결근' };
const NEEDS = ['check', 'no_in', 'no_out'];
const wdOf = s => new Date(`${s}T00:00:00Z`).getUTCDay();
export const addDays = (s, n) => { const x = new Date(`${s}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const weekOf = s => addDays(s, -wdOf(s));
const dayText = s => `${Number(s.slice(5, 7))}월 ${Number(s.slice(8))}일 (${WEEK[wdOf(s)]})`;
const dur = m => !m ? '—' : [Math.floor(m / 60) && `${Math.floor(m / 60)}시간`, m % 60 && `${m % 60}분`].filter(Boolean).join(' ');
const has = (x, ...f) => x.flags.some(k => f.includes(k));
const sum = (list, k) => list.reduce((a, x) => a + (x[k] || 0), 0);

/**
 * 날마다 나온 사람과 확인할 것. 화면을 그리지 않으므로 tests/attendance-cal.test.mjs 에서 바로 확인
 * - 기록 없음: 앞 7일 안에 나온 사람이 오늘 전의 평일에 기록도 휴가도 없음. 쉬는 날인지는 알 수 없어 결근이라 하지 않음
 * - 결근: 도급 관리에서 결근으로 고른 날만
 * @param data /attendance 의 응답 (items 는 dates 첫날보다 7일 앞부터 있어야 함)
 * @param match 소속·근무지·직원 고르기 ({key, center, company, worker} 를 받음)
 */
export function dayBook(data, dates, today, match = () => true) {
  const on = {}, off = {}, worked = new Set(), holidays = new Set(data.holidays), last = {};
  for (const x of data.items) { (on[x.date] ||= []).push(x); worked.add(`${x.date}|${x.key}`); last[x.key] = x; }
  // 휴가에는 근무지가 없으므로 가장 최근 기록의 것으로
  for (const x of data.leaves || []) if (x.kind === 'half' || !worked.has(`${x.date}|${x.key}`)) (off[x.date] ||= []).push({ center: last[x.key]?.center ?? null, ...x });
  return Object.fromEntries(dates.map(d => {
    const items = (on[d] || []).filter(match), away = (off[d] || []).filter(match), gone = new Set((off[d] || []).map(x => x.key));
    const dayOff = [0, 6].includes(wdOf(d)) || holidays.has(d), miss = new Map();
    if (!dayOff && d < today && on[d]) {
      for (let i = 7; i > 0; i--) for (const x of on[addDays(d, -i)] || []) if (!worked.has(`${d}|${x.key}`) && !gone.has(x.key)) { miss.delete(x.key); miss.set(x.key, x); }
    }
    const half = items.filter(x => has(x, 'half') && !away.some(y => y.key === x.key));
    return [d, {
      items, dayOff, late: items.filter(x => has(x, 'late')), needs: items.filter(x => has(x, ...NEEDS)), early: items.filter(x => has(x, 'early')), miss: [...miss.values()].filter(match),
      absent: away.filter(x => x.kind === 'absent'), leave: [...away.filter(x => x.kind !== 'absent'), ...half.map(x => ({ ...x, kind: 'half' }))], ot: items.filter(x => x.ot),
    }];
  }));
}

/** 칸에 나오는 차례: [이름, 색, 한 사람을 글로] */
const KIND = {
  needs: ['확인 필요', 'bad', x => x.worker], absent: ['결근', 'bad', x => x.worker], late: ['지각', 'bad', x => `${x.worker} ${x.late}분`], early: ['조기퇴근', 'bad', x => `${x.worker} ${x.early}분`],
  miss: ['기록 없음', 'gray', x => x.worker], leave: ['연차·휴가', 'violet', x => `${x.worker}${x.kind === 'annual' || x.kind === 'leave' ? '' : ` ${LEAVE[x.kind]}`}`], ot: ['추가근무', 'teal', x => `${x.worker} ${dur(x.ot)}`],
};

/**
 * @param o.f 화면의 고른 값 (view cal|week, date, worker, need)
 * @param o.table (줄들) => 그날의 직원별 기록 HTML. 줄마다 data-w
 * @param o.open (직원 키, 날짜) => 그 직원의 일자별 현황
 * @param o.sheet (날짜) => 그날을 표로 보기
 */
export function staffCalendar(box, { data, f, today, small, match, table, open, sheet }) {
  const week = f.view === 'week', ym = f.date.slice(0, 7), days = [];
  const [from, to] = week ? [weekOf(f.date), addDays(weekOf(f.date), 6)] : [`${ym}-01`, addDays(`${addDays(`${ym}-28`, 5).slice(0, 7)}-01`, -1)];
  for (let d = weekOf(from), end = addDays(weekOf(to), 6); d <= end; d = addDays(d, 1)) days.push(d);
  const one = f.worker, book = dayBook(data, days, today, x => match(x) && (!one || x.key === one));
  const span = days.filter(d => d >= from && d <= to).map(d => book[d]), all = k => span.flatMap(x => x[k]), came = span.filter(x => x.items.length), name = week ? '이 주' : `${Number(ym.slice(5))}월`;
  let sel = f.date;

  const kpi = (k, label, unit) => {
    const l = all(k), n = l.length, warn = n && ['late', 'needs', 'absent'].includes(k), people = new Set(l.map(x => x.key)).size;
    const sub = f.need === k ? '이것만 보는 중 · 누르면 전체' : !n ? '없음' : k === 'late' ? `합계 ${dur(sum(l, 'late'))}` : one ? '' : `${people}명`;
    return `<button type="button" class="kpi${warn ? ' warn' : ''}" data-need="${k}" aria-pressed="${f.need === k}"><span class="l">${label}</span><span class="v">${n}<small> ${unit}</small></span><span class="sub">${sub}</span></button>`;
  };
  const total = all('items');
  box.innerHTML = `<section class="kpis io-kpis at-kpis">${one ? `<div class="kpi"><span class="l">출근</span><span class="v">${came.length}<small> 일</small></span><span class="sub">근무 ${dur(sum(total, 'work'))}</span></div>`
    : `<div class="kpi"><span class="l">하루 평균 출근</span><span class="v">${came.length ? Math.round(total.length / came.length * 10) / 10 : 0}<small> 명</small></span><span class="sub">기록이 있는 ${came.length}일 · 연인원 ${total.length}명</span></div>`}
    ${kpi('late', '지각', '건')}${kpi('needs', '확인 필요', '건')}${kpi('early', '조기퇴근', '건')}${kpi('miss', '기록 없음', '건')}${kpi('leave', '연차·휴가', '건')}${all('absent').length ? kpi('absent', '결근', '건') : ''}
    <div class="kpi dark"><span class="l">${name} 추가근무</span><span class="v">${(Math.round(sum(total, 'ot') / 6) / 10).toLocaleString('ko-KR')}<small> 시간</small></span><span class="sub">신청한 시간만</span></div></section>
  <section class="card io-cal at-cal${small ? ' small' : week ? ' week' : ''}"><div class="io-week">${[...WEEK].map((w, i) => `<span${i === 0 ? ' class="sun"' : i === 6 ? ' class="sat"' : ''}>${w}</span>`).join('')}</div><div class="io-days">${days.map(cell).join('')}</div></section>
  ${small ? '<section class="card" data-day></section>' : ''}
  <span class="sub">날짜를 누르면 ${one ? '그 직원의 일자별 현황이' : '그날의 직원별 기록이'} 나옵니다. "기록 없음"은 앞 7일 안에 나왔는데 그 평일에 출퇴근 기록과 휴가가 없는 사람이고, 쉬는 날인 사람도 들어 있을 수 있습니다.</span>`;

  function chip([k, l]) {
    const [label, color, text] = KIND[k], names = l.map(text);
    return `<span class="at-chip ${color}" title="${esc(`${label}: ${names.join(', ')}`)}"><b>${label}${one ? '' : ` ${l.length}`}</b> <span>${esc(one ? (k === 'late' || k === 'early' ? `${l[0][k]}분` : k === 'leave' ? LEAVE[l[0].kind] : k === 'ot' ? dur(l[0].ot) : '') : names.join(', '))}</span></span>`;
  }
  function cell(d) {
    const x = book[d], w = wdOf(d), list = Object.keys(KIND).filter(k => x[k].length && (!f.need || f.need === k)).map(k => [k, x[k]]), bad = list.filter(([k]) => KIND[k][1] === 'bad' || k === 'miss').reduce((a, [, l]) => a + l.length, 0);
    const mine = one && x.items[0], out = !week && !d.startsWith(ym);
    const count = small ? (one ? mine ? `<span class="io-n${bad ? ' at-bad' : ''}">${mine.in || '—'}</span>` : list.length ? `<span class="io-n at-bad">${list[0][0] === 'leave' ? '휴가' : '없음'}</span>` : '' : `${x.items.length ? `<span class="io-n">${x.items.length}</span>` : ''}${bad ? `<span class="io-n at-bad">${bad}</span>` : ''}`)
      : one ? '' : x.items.length ? `<span class="io-n">출근 ${x.items.length}명</span>` : '';
    const body = small ? '' : `${mine ? `<span class="at-time"><b>${esc(mine.in || '—')} ~ ${esc(mine.out || '—')}</b>${mine.work && mine.out ? `<span>${dur(mine.work)}</span>` : ''}${week ? `<span>${esc(mine.center || '')}</span>` : ''}</span>` : ''}${list.map(chip).join('')}`;
    return `<div class="io-day${out ? ' other' : ''}${d === today ? ' today' : ''}${small && d === sel ? ' sel' : ''}" data-d="${d}"><button type="button" class="io-dh${w === 0 || x.dayOff && w !== 6 ? ' sun' : w === 6 ? ' sat' : ''}" aria-label="${dayText(d)} 출근 ${x.items.length}명"><b>${week ? `${Number(d.slice(5, 7))}/` : ''}${Number(d.slice(8))}</b><span>${count}</span></button>${body}</div>`;
  }

  /** 그날의 기록과, 기록이 없는 사람 */
  function detail(d) {
    const x = book[d], line = (label, l, text) => l.length ? `<div><b>${label} ${l.length}명</b> <span class="sub" style="font-size:13px">${esc(l.map(text).join(', '))}</span></div>` : '';
    const rest = `${line('결근', x.absent, y => y.worker)}${line('연차·휴가', x.leave, KIND.leave[2])}${line('기록 없음', x.miss, y => `${y.worker}(${Number(y.date.slice(5, 7))}/${Number(y.date.slice(8))} 마지막)`)}`;
    return `${rest ? `<div style="display:grid;gap:6px">${rest}</div>` : ''}${x.items.length ? table(x.items) : `<div class="empty">${d > today ? '아직 오지 않은 날입니다.' : '출퇴근 기록이 없습니다.'}</div>`}`;
  }
  const bind = (root, d, close = () => {}) => root.querySelectorAll('[data-w]').forEach(b => { b.onclick = () => { close(); open(b.dataset.w, d); }; });
  function show(d) {
    const x = book[d], bad = ['late', 'needs', 'early'].filter(k => x[k].length).map(k => `<span class="pill orange">${KIND[k][0]} ${x[k].length}명</span>`).join('');
    const m = modal(dayText(d), `<div style="display:flex;gap:6px;flex-wrap:wrap"><span class="pill navy">출근 ${x.items.length}명</span>${bad}</div>${detail(d)}`,
      { wide: true, footer: `<button type="button" class="btn" data-sheet style="margin-right:auto">${icon.doc}일별 표로 보기</button><button type="button" class="btn" data-close>닫기</button>` });
    m.el.style.maxWidth = '1200px';
    m.el.querySelector('[data-sheet]').onclick = () => { m.close(); sheet(d); };
    bind(m.el, d, m.close);
  }
  const under = () => {
    const b = box.querySelector('[data-day]');
    b.innerHTML = `<div class="card-h"><h2>${dayText(sel)}</h2><span class="sub">출근 ${book[sel].items.length}명</span></div><div class="card-b">${detail(sel)}</div>`;
    bind(b, sel);
  };
  if (small) { if (!book[sel]) sel = from; under(); }
  box.querySelectorAll('[data-need]').forEach(b => { b.onclick = () => { f.need = f.need === b.dataset.need ? '' : b.dataset.need; staffCalendar(box, { data, f, today, small, match, table, open, sheet }); }; });
  box.querySelector('.io-days').onclick = e => {
    const d = e.target.closest('[data-d]')?.dataset.d;
    if (!d) return;
    if (d.startsWith(ym)) f.date = d; // 일별 표로 바꾸면 보던 날이 나오게
    if (!small) return one && book[d].items.length ? open(one, d) : show(d);
    sel = d;
    box.querySelectorAll('.io-day').forEach(x => x.classList.toggle('sel', x.dataset.d === d));
    under();
  };
}
