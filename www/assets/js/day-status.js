// 일자별 현황의 연장 신청·승인 표시와 근무시간 합계 (12-28 사용자). 급여 관리, 근태 관리, 도급 관리가 함께 씀
import { api, esc, fail, md, mdhm, modal, showErrors, toast } from './core.js';

const STATUS = { wait: ['승인 대기', 'navy'], approved: ['승인', 'green'], rejected: ['반려', 'orange'] };
const dur = m => !m ? '0분' : [Math.floor(m / 60) && `${Math.floor(m / 60)}시간`, m % 60 && `${m % 60}분`].filter(Boolean).join(' ');

/** 근무시간 칸. 출근이나 퇴근이 빈 날은 — */
export const workText = x => x.in && x.out && x.work != null ? dur(x.work) : '—';

/** 표 맨 아래: 근무시간 합계와 빠진 날 수 */
export function workTotal(days) {
  const came = days.filter(x => x.in || x.out), ok = came.filter(x => x.in && x.out && x.work != null);
  return `<b>${dur(ok.reduce((a, x) => a + x.work, 0))}</b>${came.length > ok.length ? `<div class="sub o">${came.length - ok.length}일 빠짐</div>` : ''}`;
}
export const WORK_NOTE = '근무시간은 휴게시간을 뺀 인정 시간이고, 신청하지 않은 연장은 들어가지 않습니다. 출근이나 퇴근이 빈 날은 합계에서 빠집니다.';

/**
 * 신청·승인 칸
 * @param x {date, asks, survey, over(인정하지 않은 분), real(실제로 더 일한 분, 토·휴일은 있던 시간), fix}
 * @param plain 누를 수 없게 (줄 전체를 누르는 표)
 */
export function askCell(x, plain) {
  const asks = x.asks || [], out = [];
  const gap = min => min && x.real != null && x.real !== min ? `신청 ${dur(min)} · 실제 ${dur(x.real)}` : '';
  for (const q of asks) {
    const [label, color] = STATUS[q.status];
    out.push(plain ? `<span class="pill ${color}">${label}</span>` : `<button type="button" class="pill ${color}" data-ask="${x.date}" style="border:0;cursor:pointer;font-family:inherit" title="눌러서 자세히 보기">${label} ›</button>`);
  }
  if (x.survey) out.push('<span class="pill teal">설문 신청</span>');
  if (x.fix && x.fix.ot != null) out.push('<span class="pill navy">직접 고침</span>');
  // 신청이 있으면 그 시간을 넘긴 만큼만
  const rest = asks.length ? Math.min(x.over || 0, (x.real || 0) - asks.reduce((a, q) => a + q.min, 0)) : x.over || 0;
  if (rest > 0 && (!asks.length || rest >= 30)) out.push(`<span class="pill orange">${asks.length || x.survey ? '신청 밖' : '미신청'} ${dur(rest)}</span>`);
  const sub = gap(asks.filter(q => q.status !== 'rejected').reduce((a, q) => a + q.min, 0) || x.survey?.min);
  return out.length ? `<span style="display:inline-flex;gap:4px;flex-wrap:wrap">${out.join('')}</span>${sub ? `<div class="sub">${sub}</div>` : ''}` : '—';
}

/**
 * 표에서 신청을 눌렀을 때의 창. 승인 대기면 바로 승인·반려
 * @param name 직원 이름
 * @param find 날짜 → 그날의 줄
 * @param done 처리한 뒤 다시 읽기
 * @param leave 추가 근무 메뉴로 갈 때 닫을 것
 * @param stop 지금 처리할 수 없는 까닭 (없으면 빈 글자)
 */
export function askClicks(box, { name, find, done, leave, stop = () => '', note = '' }) {
  box.querySelectorAll('[data-ask]').forEach(b => { b.onclick = () => open(find(b.dataset.ask)); });
  function open(x) {
    const why = stop(), wait = x.asks.some(q => q.can);
    const m = modal(`${name} ${md(x.date)} 추가 근무 신청`, `${x.asks.map(q => `<div class="m-card"><span class="m-row"><b>${esc(q.from)} ~ ${esc(q.to)} (${dur(q.min)})</b><span class="pill ${STATUS[q.status][1]}">${STATUS[q.status][0]}</span></span><span>${esc(q.reason)}</span>
      <span class="sub">${esc(mdhm(q.created_at))} 신청${q.at ? ` · ${esc(mdhm(q.at))} ${esc(q.by || '')} ${STATUS[q.status][0]}` : ''}</span>${q.answer ? `<span class="sub o">사유: ${esc(q.answer)}</span>` : ''}
      ${q.can && !why ? `<span class="m-row"><button type="button" class="btn" data-no="${q.id}">반려</button><button type="button" class="btn primary" data-yes="${q.id}">승인</button></span>` : ''}</div>`).join('')}
      ${wait && !why ? '<label class="field">반려할 때 직원이 볼 사유<input class="inp" name="answer" maxlength="300"></label>' : ''}${wait && why ? `<span class="sub o">${esc(why)}</span>` : ''}${note ? `<span class="sub">${esc(note)}</span>` : ''}`,
    { footer: '<a class="btn" href="#/overtime" data-close data-go style="text-decoration:none">추가 근무 메뉴</a><button type="button" class="btn" data-close>닫기</button>' });
    m.el.querySelector('[data-go]').onclick = () => leave?.();
    m.el.querySelectorAll('[data-yes], [data-no]').forEach(b => { b.onclick = async () => {
      const yes = b.dataset.yes, all = m.el.querySelectorAll('[data-yes], [data-no]');
      all.forEach(i => { i.disabled = true; });
      try {
        await api(`/attendance/overtime/${yes || b.dataset.no}`, { method: 'POST', body: yes ? { action: 'approve' } : { action: 'reject', answer: m.el.querySelector('[name=answer]').value } });
      } catch (e) { all.forEach(i => { i.disabled = false; }); return showErrors(m.el, e); }
      m.close(); toast(yes ? '승인했습니다.' : '반려했습니다.'); window.dispatchEvent(new Event('bp:overtime'));
      try { await done(); } catch (e) { fail(e); }
    }; });
  }
}
