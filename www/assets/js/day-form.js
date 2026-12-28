// 일자별 현황 표. 보기와 [출퇴근·연장 고치기]가 같은 표를 씀 (12-28 사용자). 급여 관리, 근태 관리, 도급 관리가 함께 씀
import { esc, md, today, toast } from './core.js';
import { askCell, askClicks, workText, workTotal } from './day-status.js';

const wd = s => '일월화수목금토'[new Date(`${s}T00:00:00`).getDay()];
const n = m => String(Math.round(m / 60 * 100) / 100);
const hour = m => m ? `${n(m)}시간` : '—';
const sum = (list, k) => list.reduce((a, x) => a + (x[k] || 0), 0);

/** 고친 날: 원래 기록과 고친 사람 */
function fixed({ in: from, out, was, by, at, reason }) {
  const time = from || out ? `원래 ${was ? `${was.in || '기록 없음'} ~ ${was.out || '기록 없음'}` : '기록 없음'}` : '연장 시간만 고침';
  return `<span class="pill navy">고침</span> <span class="sub">${esc([time, `${by || ''} ${at ? `${md(at.slice(0, 10))} ${at.slice(11, 16)}` : ''}`.trim(), reason].filter(Boolean).join(' · '))}</span>`;
}

/** 기간의 지난 날을 모두. 기록이 없는 날은 빈 줄 */
function spread(rows, from, to, holidays) {
  const by = Object.fromEntries(rows.map(x => [x.date, x])), last = to < today() ? to : today(), list = [];
  for (const x = new Date(`${from}T00:00:00Z`); x.toISOString().slice(0, 10) <= last; x.setUTCDate(x.getUTCDate() + 1)) {
    const date = x.toISOString().slice(0, 10);
    list.push(by[date] || { date, dayOff: [0, 6].includes(x.getUTCDay()) || holidays.includes(date) });
  }
  return list;
}

/**
 * 표를 그림. edit 이면 출근·퇴근·연장(토·휴일이면 토·휴일) 칸만 입력 칸이 되고, 고칠 때마다 preview 로 다시 계산한 값을 보여 줌
 * @param box 표를 그릴 곳
 * @param o.rows () => [{date, shift, in, out, late, ot, off, offText, night, work(분), auto(연장·토휴일 자동 계산 분), dayOff, check, tail(마지막 칸 HTML), asks, survey, over, real, fix}]
 * @param o.late 지각·조퇴를 글로 (기본은 분)
 * @param o.labels {night, tail} 칸 이름
 * @param o.shift 근무조 칸을 보일지
 * @param o.noOff 토·휴일을 시간으로 적지 않음 (도급비는 1일로 셈)
 * @param o.foot (줄들) => 마지막 칸의 합계
 * @param o.ask askClicks 의 {name, leave, stop, note}
 * @param o.fresh 신청을 승인·반려한 뒤 다시 읽기. 끝나면 rows() 가 새 값이어야 함
 * @param o.preview async (items) => 저장했을 때의 줄들
 * @param o.painted (줄들) => 다시 계산한 값으로 표 밖도 바꿀 때
 * @param o.save async ({reason, items}) 실패하면 던질 것
 * @param o.cancel (신청을 처리했는지) => 보기로 돌아가기
 */
export function dayTable(box, o) {
  const { edit = false, from, to, holidays = [], labels = {}, noOff = false } = o;
  const late = o.late || (m => m ? `${m}분` : '—'), all = rows => edit ? spread(rows, from, to, holidays) : rows;
  let base = all(o.rows()), now = base, stale = false, turn = 0, timer = 0;
  const old = d => base.find(x => x.date === d);

  const COLS = [['날짜', x => `${md(x.date)}(${wd(x.date)})`], ...(o.shift ? [['근무조', x => x.shift || '—']] : []),
    ['출근', x => esc(x.in || '—'), 'in'], ['퇴근', x => esc(x.out || '—'), 'out'],
    ['지각·조퇴', x => late(x.late), 'r'], ['연장', x => hour(x.ot), 'r ot'], ['신청·승인', x => askCell(x)],
    ['토·휴일', x => x.offText || hour(x.off), 'r off'], [labels.night || '야간', x => hour(x.night), 'r'], ['근무시간', workText, 'r'],
    [labels.tail || '확인할 것', x => `${x.check ? '<span class="pill orange">확인 필요</span> ' : ''}${x.tail || ''}${x.fix ? ` ${fixed(x.fix)}` : ''}`, 'wrap']];
  const cls = c => (c || '').split(' ').filter(k => k === 'r' || k === 'wrap').join(' ');
  /** 이 줄에서 입력 칸이 되는 칸의 이름 */
  const field = (x, c = '') => !edit ? null : c === 'in' || c === 'out' ? c : c.endsWith(' ot') && !x.dayOff || c.endsWith(' off') && x.dayOff && !noOff ? 'ot' : null;
  const typed = x => ({ in: x.in || '', out: x.out || '', ot: x.fix && x.fix.ot != null ? n(x.fix.ot) : '' });
  const hint = (x, k) => k !== 'ot' ? '없음' : x.in || x.out ? n(x.auto || 0) : '자동';
  const input = (x, k) => `<input class="inp sm num" data-k="${k}" value="${esc(typed(x)[k])}" placeholder="${esc(hint(x, k))}" aria-label="${md(x.date)} ${k === 'in' ? '출근' : k === 'out' ? '퇴근' : x.dayOff ? '토·휴일 시간' : '연장 시간'}" style="width:${k === 'ot' ? 66 : 88}px${k === 'ot' ? ';margin-left:auto' : ''}" autocomplete="off"${k === 'ot' ? ' inputmode="decimal"' : ''}>`;

  const totals = list => {
    const came = list.filter(x => x.in || x.out);
    return [`${came.length}일 출근`, late(sum(list, 'late')), hour(sum(list, 'ot')), hour(sum(list, 'off')), hour(sum(list, 'night')), workTotal(list), o.foot?.(list) || ''];
  };
  function foot() {
    const a = totals(now), b = totals(base);
    const cell = (i, c = 'r') => `<td class="${c}">${i === 5 ? a[i] : `<b>${a[i]}</b>`}${a[i] === b[i] ? '' : `<div class="sub" style="color:var(--navy)">전 ${b[i].replace(/<div.*$/, '')}</div>`}</td>`;
    const off = noOff ? `<td class="r">—</td>` : cell(3);
    return `<tr><td><b>합계</b></td>${o.shift ? '<td></td>' : ''}${cell(0, '').replace('<td ', '<td colspan="2" ')}${cell(1)}${cell(2)}<td></td>${off}${cell(4)}${cell(5)}${cell(6, '')}</tr>`;
  }
  const table = `<div class="scroll-x"><table class="t"><thead><tr>${COLS.map(([l, , c]) => `<th class="${cls(c)}">${l}</th>`).join('')}</tr></thead><tbody>${now.map(x => `<tr data-d="${x.date}">${COLS.map(([, f, c], i) => { const k = field(x, c); return `<td class="${cls(c)}" data-c="${i}">${k ? input(x, k) : f(x)}</td>`; }).join('')}</tr>`).join('') || `<tr><td colspan="${COLS.length}" class="empty">출퇴근 기록이 없습니다.</td></tr>`}</tbody><tfoot>${now.length ? foot() : ''}</tfoot></table></div>`;
  const clicks = done => askClicks(box, { ...o.ask, find: d => now.find(x => x.date === d), done });

  if (!edit) {
    box.innerHTML = table;
    return clicks(o.fresh);
  }

  box.innerHTML = `<form><div class="card-b"><span class="sub">흰 칸을 고치면 나머지 칸과 합계가 저장하기 전에 새 값으로 바뀝니다. 시각은 08:00처럼, 자정을 넘긴 퇴근은 익일 02:00처럼 적습니다. 시간 칸은 1시간 30분이면 1.5이고, 비워 두면 출퇴근으로 자동 계산합니다(흐린 숫자). ${o.hint || '토·휴일은 그날 일한 시간 전체를 적습니다.'} 찍힌 원래 기록은 지워지지 않습니다.</span></div>
    ${table}
    <div style="position:sticky;bottom:0;z-index:2;background:var(--card);border-top:1px solid var(--line);padding:12px 20px;display:flex;gap:8px 12px;align-items:center;flex-wrap:wrap;border-radius:0 0 16px 16px"><span data-msg role="status" style="flex:1 1 220px"></span><input class="inp sm" name="reason" maxlength="200" aria-label="고친 이유 (선택)" placeholder="고친 이유 (선택). 예: 퇴근을 찍지 않음, 본인 확인" style="flex:2 1 280px;width:auto"><button type="button" class="btn" data-cancel>취소</button><button class="btn primary">저장하고 다시 계산</button></div></form>`;
  const f = box.querySelector('form'), msg = f.querySelector('[data-msg]'), trs = [...f.querySelectorAll('[data-d]')];
  const say = (text, bad) => { msg.innerHTML = `<span class="${bad ? 'sub o' : 'sub'}">${esc(text)}</span>`; };

  /** 고친 줄만 서버로 보낼 모양으로 */
  const items = () => trs.map(tr => {
    const x = old(tr.dataset.d), was = typed(x), v = { ...was }, reset = tr.querySelector('[data-reset]')?.checked;
    tr.querySelectorAll('[data-k]').forEach(i => { v[i.dataset.k] = i.value.trim(); });
    return reset || Object.keys(was).some(k => v[k] !== was[k]) ? { date: x.date, reset, ...v } : null;
  }).filter(Boolean);

  const resetBox = x => x.fix ? '<label class="sub" style="white-space:nowrap;margin-left:6px"><input type="checkbox" data-reset> 원래대로</label>' : '';
  /** 입력 칸은 그대로 두고 계산한 칸만 바꿈 */
  function paint(changed = items()) {
    const dates = new Set(changed.map(x => x.date)), resets = new Set(changed.filter(x => x.reset).map(x => x.date));
    trs.forEach(tr => {
      const d = tr.dataset.d, x = now.find(y => y.date === d), b = old(d), back = resets.has(d);
      COLS.forEach(([, show, c], i) => {
        const td = tr.children[i], k = field(b, c);
        if (k) {
          const el = td.firstElementChild;
          el.placeholder = hint(x, k);
          if (back) el.value = typed(x)[k];
          return;
        }
        const html = show(x), diff = dates.has(d) && html !== show(b);
        if (i < COLS.length - 1) { td.innerHTML = html; td.style.color = diff && i ? 'var(--navy)' : ''; td.style.fontWeight = diff && i ? 700 : ''; } else {
          const had = tr.querySelector('[data-reset]');
          td.innerHTML = `${dates.has(d) ? '<span class="pill navy">저장 전</span> ' : ''}${back ? x.tail || '' : html}<span data-r></span>`;
          td.querySelector('[data-r]').replaceWith(had ? had.closest('label') : document.createRange().createContextualFragment(resetBox(b)));
        }
      });
      tr.classList.toggle('sel', dates.has(d));
    });
    f.querySelector('tfoot').innerHTML = foot();
    o.painted?.(now);
    clicks(decided);
  }
  async function calc() {
    const mine = ++turn, list = items();
    if (!list.length) { now = base; say('고친 날이 없습니다.'); return paint(list); }
    say('다시 계산하고 있습니다.');
    try {
      const rows = await o.preview(list);
      if (mine !== turn || !f.isConnected) return;
      now = all(rows); paint(list); say(`${list.length}일을 고쳤습니다. 아직 저장하지 않았습니다.`);
    } catch (e) {
      if (mine === turn && f.isConnected) say(e.message, true);
    }
  }
  const later = () => { clearTimeout(timer); turn++; timer = setTimeout(calc, 500); };
  /** 고치는 중에 신청을 승인·반려하면 적던 값은 두고 계산만 새로 */
  async function decided() {
    stale = true;
    await o.fresh();
    base = all(o.rows());
    if (!items().length) now = base;
    await calc();
  }

  paint([]); say('고친 날이 없습니다.');
  f.addEventListener('change', e => {
    const el = e.target;
    if (el.matches('[data-reset]')) {
      el.closest('tr').querySelectorAll('[data-k]').forEach(i => {
        i.disabled = el.checked;
        if (el.checked) i.dataset.typed = i.value; else i.value = i.dataset.typed;
      });
    } else if (!el.matches('[data-k]')) return;
    later();
  });
  f.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing || !e.target.matches('[data-k]')) return;
    e.preventDefault(); // 적다가 저장되지 않게, 같은 칸의 다음 날로
    const list = [...f.querySelectorAll(`[data-k="${e.target.dataset.k}"]:not(:disabled)`)];
    (list[list.indexOf(e.target) + 1] || f.reason).focus();
  });
  f.querySelector('[data-cancel]').onclick = () => { clearTimeout(timer); turn++; o.cancel(stale); };
  f.onsubmit = async ev => {
    ev.preventDefault();
    const list = items();
    if (!list.length) return toast('고친 날이 없습니다.', true);
    clearTimeout(timer); turn++;
    const b = f.querySelector('.primary');
    b.disabled = true;
    try { await o.save({ reason: f.reason.value, items: list }); } catch (err) { say(err.message, true); toast(err.message, true); b.disabled = false; }
  };
}
