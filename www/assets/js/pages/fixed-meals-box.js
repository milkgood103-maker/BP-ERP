// 고정비 창의 "식대 맞춰 보기": 식대 정산서(엑셀)의 날짜별 식수를 센터 출근 인원과 견줌 (12-31 사용자). 계산은 fixed-meals.js
import { api, esc, toast } from '../core.js';
import { amounts, blankRule, compareMeals, MEAL, parseMeals } from '../fixed-meals.js';
import { readBook } from '../xlsx.js';
import { ymText } from './faults.js';
import { comma } from './quotes.js';

const EXCEL = /\.xlsx$/i, WEEK = '일월화수목금토';
const GROUP = { eat: '식사 인원', labor: '외국인 임시직', late: '오후에 출근', early: '점심 전에 퇴근' };
const STATE = { ok: ['맞음', 'green'], over: ['정산서가 많음', 'orange'], under: ['정산서가 적음', 'orange'], wait: ['아직 안 옴', ''], none: ['', ''] };

/**
 * @param o {ym, data: 저장된 것|null, rule: 지난달에 쓴 센터·인원|null, on: 식대 업체로 보이는지, edit, sources(): [{name, blob()}], changed(), fill(stmt, asked)}
 * @returns {{ read(sources, quiet), result(): 맞춘 결과|null, data(): 저장할 것|null }}
 */
export function mealsBox(host, o) {
  const data = { stmt: null, adj: {}, ...structuredClone(o.data || {}) };
  data.rule = { ...blankRule(), extra: 2, ...(o.data?.rule || o.rule || {}) }; // 근태를 찍지 않는 식사 인원 2명 (12-31 사용자)
  let on = o.on || !!o.data, att = null, touched = !!o.data, all = true, busy = false, seq = 0, why = '';
  const open = new Set();
  const result = () => data.stmt && att ? compareMeals(data, att, o.ym) : null;
  const touch = () => { touched = true; if (o.edit) o.changed(); };

  async function people() {
    const my = ++seq;
    try {
      let got = await api('/fixed-cost-meals', { query: { ym: o.ym, center: data.rule.center } });
      if (!data.rule.center) { data.rule.center = got.centers.find(c => /원삼/.test(c)) || got.centers[0] || ''; if (data.rule.center) got = await api('/fixed-cost-meals', { query: { ym: o.ym, center: data.rule.center } }); }
      if (my === seq) { att = got; why = ''; }
    } catch (e) { if (my === seq) { att = null; why = e.message; } }
    if (my === seq && host.isConnected) draw();
  }
  /** quiet: 다른 고정비 파일일 수 있어 식대 정산서일 때만 나타남 */
  async function read(sources, quiet = false, keep = true) {
    if (busy) return;
    busy = true; if (on) draw();
    const errs = [], had = JSON.stringify(data.stmt);
    let found = false;
    for (const f of sources.filter(x => EXCEL.test(x.name))) {
      try {
        const got = parseMeals(await readBook(new File([await f.blob()], f.name)), o.ym);
        if (got?.ok) { data.stmt = got.ok; found = true; } else if (got?.error) errs.push(`${f.name}: ${got.error} 이 창은 ${ymText(o.ym)}입니다.`); else if (on) errs.push(`${f.name}: 일자와 중식인원 칸이 있는 표를 찾지 못했습니다.`);
      } catch (e) { if (on) errs.push(`${f.name}: 읽지 못했습니다. (${e.message})`); }
    }
    busy = false;
    if (found) { on = true; if (keep) touch(); if (keep && JSON.stringify(data.stmt) !== had) o.fill(data.stmt, false); }
    if (errs.length && !found) toast(errs.join('\n'), true); else if (!found && !quiet) toast('읽을 엑셀 파일이 없습니다. 식대 정산서를 먼저 붙여 주세요.', true);
    if (!on) return;
    if (att) draw(); else await people();
  }

  function draw() {
    if (!on) { host.innerHTML = ''; return; }
    const centers = [...new Set([...(att?.centers || []), ...(data.rule.center ? [data.rule.center] : [])])];
    host.innerHTML = `<div class="card-h" style="padding:0 0 8px;border:0;flex-wrap:wrap"><h2>식대 맞춰 보기</h2><span class="pill ${data.stmt ? 'green' : ''}">정산서 ${data.stmt ? '읽음' : '없음'}</span><div class="spacer"></div>${data.stmt && o.edit ? '<button type="button" class="btn sm" data-m="fill">정산서 식수를 품목에 넣기</button>' : ''}<button type="button" class="btn sm" data-m="read" ${busy ? 'disabled' : ''}>${busy ? '읽는 중…' : '붙인 파일 읽기'}</button></div>
      <div style="display:flex;gap:10px 20px;align-items:flex-end;flex-wrap:wrap;margin-bottom:8px"><label class="field" style="width:190px">근태를 볼 센터<select class="inp sm" data-center aria-label="근태를 볼 센터">${centers.length ? '' : '<option value="">센터 없음</option>'}${centers.map(c => `<option${c === data.rule.center ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
        <label class="field" style="width:190px">근태 없이 식사하는 인원<input class="inp sm num" data-extra inputmode="numeric" value="${data.rule.extra}"></label>
        <label class="ck" style="padding-bottom:7px"><input type="checkbox" data-labor${data.rule.labor ? ' checked' : ''}> 외국인 임시직은 빼기</label></div><div data-r></div>`;
    drawResult();
  }
  function drawResult() {
    const box = host.querySelector('[data-r]'), r = result();
    if (!data.stmt) { box.innerHTML = '<div class="sub">위의 [파일 붙이기]로 식대 정산서(엑셀)를 올리면 날짜별 식수와 출근 인원을 맞춰 봅니다.</div>'; return; }
    if (!r) { box.innerHTML = `<div class="sub">${why ? `근태를 가져오지 못했습니다. (${esc(why)})` : '근태를 가져오는 중입니다…'}</div>`; return; }
    const s = r.sum, a = amounts(data.stmt), n = v => v ? comma(v) : '<span class="sub">0</span>', others = Object.keys(MEAL).filter(k => k !== 'lunch' && r.days.some(d => d.meal[k]));
    const show = r.days.filter(d => !['none', 'wait'].includes(d.state) || Object.values(d.meal).some(Boolean) || d.people.length).filter(d => all || d.diff), wait = r.days.filter(d => d.state === 'wait').length;
    const line = (k, t, bad) => `<span class="pill ${bad ? 'orange' : 'green'}" style="min-width:64px;justify-content:center">${bad ? '확인 필요' : '맞음'}</span><b style="white-space:nowrap">${k}</b><span>${t}</span>`;
    const gap = [s.over ? `정산서가 ${comma(s.over)}식(${comma(s.overWon)}원) 많은 날 ${r.days.filter(d => d.state === 'over').length}일` : '', s.under ? `${comma(s.under)}식(${comma(s.underWon)}원) 적은 날 ${r.days.filter(d => d.state === 'under').length}일` : ''].filter(Boolean).join(', ');
    const row = d => {
      const num = g => d.people.filter(p => p.group === g).length, who = Object.keys(GROUP).filter(num), note = who.filter(g => g !== 'eat').map(g => `${GROUP[g]} ${num(g)}명${g === 'labor' && !data.rule.labor ? ' 포함' : ' 제외'}`).join(', ');
      return `<tr${d.diff && d.state !== 'wait' ? ' class="cur"' : ''}><td style="white-space:nowrap">${Number(o.ym.slice(5))}/${d.d} <span class="${d.off ? 'vq-o' : 'sub'}">${WEEK[new Date(`${o.ym}-${String(d.d).padStart(2, '0')}T00:00`).getDay()]}</span></td><td class="r"><b>${n(d.meal.lunch)}</b></td>${others.map(k => `<td class="r">${n(d.meal[k])}</td>`).join('')}
        <td class="r">${n(d.eat)}</td><td class="r"><input class="inp sm num" data-adj="${d.d}" inputmode="numeric" value="${d.add}" aria-label="${d.d}일 근태 없이 식사하는 인원" style="width:64px${data.adj[d.d] != null ? ';border-color:var(--orange)' : ''}"></td><td class="r"><b>${n(d.want)}</b></td>
        <td class="r">${d.state === 'wait' ? '' : d.diff ? `<b class="vq-o">${d.diff > 0 ? '+' : '−'}${Math.abs(d.diff)}</b>` : '<span class="sub">0</span>'}</td><td class="r">${d.diff && d.state !== 'wait' ? `${d.diff > 0 ? '+' : '−'}${comma(Math.abs(d.diff) * d.price)}` : ''}</td><td class="wrap"><span class="pill ${STATE[d.state][1]}">${STATE[d.state][0] || '식사 없음'}</span>${note ? ` <span class="sub">${note}</span>` : ''}</td><td>${att.names && d.people.length ? `<button type="button" class="btn sm" data-who="${d.d}" aria-expanded="${open.has(d.d)}">명단</button>` : ''}</td></tr>
        ${open.has(d.d) ? `<tr><td></td><td colspan="${8 + others.length}" class="wrap">${who.map(g => `<div style="padding:2px 0"><b>${GROUP[g]} ${num(g)}명</b> ${d.people.filter(p => p.group === g).map(p => `<span style="white-space:nowrap">${esc(p.name)} <span class="sub">${esc(p.in || '출근 없음')}~${esc(p.out || '')}</span></span>`).join(', ')}</div>`).join('')}</td></tr>` : ''}`;
    };
    box.innerHTML = `<div style="display:grid;grid-template-columns:auto auto 1fr;gap:6px 12px;align-items:center">
        ${line('식수', `정산서 중식 ${comma(s.stmt)}식, 근태로 센 식수 ${comma(s.want)}식${gap ? ` · <b class="vq-o">${gap}</b>` : ''}`, s.bad || !r.seen)}
        ${line('금액', `식수 × 단가 ${comma(a.won)}원${data.stmt.supply != null ? `, 정산서 공급가 ${comma(data.stmt.supply)}원` : ''}${data.stmt.vat != null ? `, 부가세 ${comma(data.stmt.vat)}원` : ''}${data.stmt.total != null ? `, 총액 ${comma(data.stmt.total)}원` : ''}${a.ok === null ? ' (정산서에서 합계를 찾지 못했습니다)' : ''}`, a.ok !== true)}</div>
      ${r.seen ? '' : `<div class="notice" style="margin-top:8px"><div>${esc(data.rule.center || '센터')}의 ${ymText(o.ym)} 근태 기록이 없습니다. 센터를 확인해 주세요.</div></div>`}
      <div class="sub" style="margin:8px 0">12시까지 출근해 12시 30분 뒤까지 있던 사람을 점심 인원으로 셉니다. 근태 없이 식사하는 인원은 쉬는 날을 빼고 날마다 더하며, 쉰 날은 표에서 고쳐 적으세요. 고친 칸을 비우면 처음 값으로 돌아갑니다.${wait ? ` 아직 오지 않은 ${wait}일은 비교하지 않았습니다.` : ''}${o.edit ? '' : ' 확정한 달이라 여기서 바꾼 것은 저장되지 않습니다.'}</div>
      <label class="ck" style="margin-bottom:6px"><input type="checkbox" data-all${all ? ' checked' : ''}> 전체일수 확인</label>
      ${show.length ? `<div class="scroll-x" style="max-height:56vh;overflow:auto"><table class="t tight vq-cmp"><thead><tr><th>날짜</th><th class="r">정산서 중식</th>${others.map(k => `<th class="r">정산서 ${MEAL[k]}</th>`).join('')}<th class="r">근태 인원</th><th class="r">근태 없는 인원</th><th class="r">식사할 인원</th><th class="r">차이</th><th class="r">차이 금액</th><th>확인</th><th></th></tr></thead><tbody>${show.map(row).join('')}</tbody></table></div>` : '<div class="sub">다른 날이 없습니다.</div>'}${others.length ? `<div class="sub" style="margin-top:6px">${others.map(k => MEAL[k]).join('·')}은 근태와 맞추지 않고 보여 주기만 합니다.</div>` : ''}`;
  }
  const count = v => { const t = v.replace(/[,\s]/g, ''); return /^\d{1,3}$/.test(t) ? Number(t) : null; };
  host.addEventListener('click', e => { const t = e.target.closest('button'), d = Number(t?.dataset.who); if (d) { if (!open.delete(d)) open.add(d); drawResult(); } if (t?.dataset.m === 'read') read(o.sources(), false, o.edit); if (t?.dataset.m === 'fill') o.fill(data.stmt, true); });
  host.addEventListener('change', e => {
    const t = e.target;
    if (t.matches('select[data-center]')) { if (!t.value || t.value === data.rule.center) return; data.rule.center = t.value; touch(); people(); }
    if (t.matches('[data-extra]')) { const n = count(t.value); if (n === null) t.value = data.rule.extra; else { data.rule.extra = n; touch(); drawResult(); } }
    if (t.matches('[data-labor]')) { data.rule.labor = t.checked ? 1 : 0; touch(); drawResult(); }
    if (t.matches('[data-all]')) { all = t.checked; drawResult(); }
    if (t.matches('[data-adj]')) { const n = count(t.value); if (n === null) delete data.adj[t.dataset.adj]; else data.adj[t.dataset.adj] = n; touch(); drawResult(); }
  });
  draw();
  if (on) { if (!data.stmt && o.sources().some(x => EXCEL.test(x.name))) read(o.sources(), true, false); else people(); }
  return { read, result, data: () => data.stmt || touched ? data : null };
}
