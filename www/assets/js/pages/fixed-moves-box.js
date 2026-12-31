// 고정비 관리 > 파레트 출고 내역·고객사 청구 (12-31 사용자): 일자별 상차지 → 하차지, 유형별 수량, 줄마다 청구할 고객사. 계산은 fixed-moves.js
import { api, esc, modal, toast, won } from '../core.js';
import { addUp, bill, dayTotals, groupMoves, keyOf, mergeMoves, OWN, prefill, readNote, sortRows, splitRow, total } from '../fixed-moves.js';
import { parseMoves } from '../fixed-pallet.js';
import { readSheet } from '../xlsx.js';
import { ymText } from './faults.js';
import { comma, liveComma } from './quotes.js';

const WEEK = '일월화수목금토', MINE = '당사 부담', KIND = { out: '출고', in: '입고', ret: '반납' };
const words = e => Object.values(e.fields || {}).join(' ') || e.message;
const digits = s => { const v = String(s).replace(/[,\s원]/g, ''); return /^\d{1,7}$/.test(v) ? Number(v) : null; };

export async function openMoves(id, { saved } = {}) {
  let s = await api(`/fixed-costs/${id}/moves`), rows = s.moves, prices = structuredClone(s.prices), parties = { ...s.parties }, dirty = false, busy = false, only = '', together = true;
  const edit = s.can_edit, names = s.customers.map(c => c.name), dis = edit ? '' : 'disabled';
  const m = modal(`${s.name} · ${ymText(s.ym)} 출고 내역·고객사 청구`, `<div class="card-h" style="padding:0;border:0;flex-wrap:wrap;gap:8px"><div class="seg" role="group" aria-label="보기" data-only></div><label class="ck" ${edit ? '' : 'hidden'}><input type="checkbox" data-together checked> 같은 하차지·비고는 한꺼번에 고르기</label><div class="spacer"></div>${edit ? '<button type="button" class="btn sm" data-a="read">붙인 파일 읽기</button>' : ''}</div>
      <div data-list></div><div data-bill></div><datalist id="mv-cust"><option value="${MINE}">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>`,
  { footer: `<button type="button" class="btn" data-close>닫기</button>${edit ? '<button type="button" class="btn primary" data-a="save">저장</button>' : ''}`, canClose: () => busy ? false : !dirty || confirm('저장하지 않은 내용이 있습니다. 닫을까요?') });
  m.el.classList.add('xwide');
  const $ = q => m.el.querySelector(q), now = () => bill(rows, prices, s.quotes);
  const touch = () => { dirty = true; };

  /** 고정비에 붙인 입고·출고 파일을 읽음 */
  async function read(quiet) {
    const got = {}, errs = [];
    for (const f of s.files.filter(x => /\.(xlsx|csv)$/i.test(x.name))) {
      try {
        const blob = await (await api(`/fixed-cost-files/${f.id}`, { raw: true })).blob(), v = parseMoves(await readSheet(new File([blob], f.name)));
        if (v) { const list = groupMoves(v, s.ym); if (list.length) got[v.type] = list; else errs.push(`${f.name}: ${ymText(s.ym)} 내용이 없습니다.`); }
      } catch (e) { errs.push(`${f.name}: 읽지 못했습니다. (${e.message})`); }
    }
    if (errs.length) toast(errs.join('\n'), true);
    if (!got.out && !got.in) { if (!quiet && !errs.length) toast('붙인 파일에 입고·출고 엑셀이 없습니다. 고정비 창에 파일을 붙이고 저장해 주세요.', true); return; }
    const before = JSON.stringify(rows);
    rows = prefill(mergeMoves(rows, [...got.in || [], ...got.out || []], [...(got.in ? ['in', 'ret'] : []), ...(got.out ? ['out'] : [])]), s.memory, s.customers);
    if (JSON.stringify(rows) !== before) touch();
    draw();
    if (!quiet) toast(`${got.out ? '출고' : ''}${got.out && got.in ? '·' : ''}${got.in ? '입고' : ''} 파일을 읽었습니다.`);
  }

  const typesOf = list => [...new Set(list.flatMap(r => Object.keys(r.qty)))].sort();
  const label = c => c === OWN ? MINE : c;
  function draw() { drawList(); drawBill(); }
  function drawList() {
    const outs = rows.filter(r => r.kind === 'out'), blank = outs.filter(r => !r.customer).length, box = $('[data-list]'), keep = box.querySelector('.scroll-x')?.scrollTop || 0;
    $('[data-only]').innerHTML = [['', `전체 ${rows.length}`], ['blank', `고객사 안 고름 ${blank}`], ['note', `비고 있음 ${outs.filter(r => r.note).length}`]].map(([k, l]) => `<button type="button" data-o="${k}" aria-pressed="${only === k}">${l}</button>`).join('');
    if (!rows.length) { box.innerHTML = '<div class="empty">출고 내역이 없습니다. 고정비 창의 [파일 붙이기]로 출고 파일을 붙이고 저장한 뒤 [붙인 파일 읽기]를 누르세요.</div>'; return; }
    const show = rows.map((r, i) => ({ r, i })).filter(({ r }) => !only || (r.kind === 'out' && (only === 'blank' ? !r.customer : r.note))), types = typesOf(rows), days = dayTotals(rows, s.days);
    const list = [...new Set([...show.map(x => x.r.day), ...(only ? [] : Object.keys(days).map(Number))])].sort((a, b) => a - b), mm = Number(s.ym.slice(5));
    const head = d => {
      const x = days[d], w = WEEK[new Date(`${s.ym}-${String(d).padStart(2, '0')}T00:00:00`).getDay()], q = addUp(rows.filter(r => r.day === d && r.kind === 'out')), bits = [];
      if (x.stmt) { if (x.out || x.stmt.out) bits.push(x.ok ? `<span class="vq-g">정산서 출고 ${comma(x.stmt.out)}매와 맞음</span>` : `<b class="vq-o">정산서 출고 ${comma(x.stmt.out)}매와 다름</b>`);
        for (const k of ['in', 'ret']) if (x.stmt[k] && !rows.some(r => r.day === d && r.kind === k)) bits.push(`<b class="vq-o">정산서 ${KIND[k]} ${comma(x.stmt[k])}매가 입고 파일에 없음</b>`); }
      return `<tr style="background:#F4F6FA"><td colspan="2"><b>${mm}/${d} (${w})</b> <span style="margin-left:8px">${bits.join(' · ')}</span></td>${types.map(t => `<td class="r"><b>${q[t] ? comma(q[t]) : ''}</b></td>`).join('')}<td class="r"><b>${x.out ? comma(x.out) : ''}</b></td><td colspan="2"></td></tr>`;
    };
    const line = ({ r, i }) => {
      const out = r.kind === 'out', known = !out && Object.values(r.qty).some(v => v != null), sq = !out && !known && Object.keys(r.qty).length === 1 && rows.filter(x => x.day === r.day && x.kind === r.kind).length === 1 ? s.days?.[r.day]?.[r.kind] : null;
      const num = t => !(t in r.qty) ? '' : r.qty[t] != null ? comma(r.qty[t]) : sq ? `${comma(sq)}<div class="sub">정산서 수량</div>` : '<span class="sub">수량 없음</span>';
      const hints = out && r.note ? readNote(r.note, s.customers).hints.filter(h => h !== r.customer) : [];
      return `<tr data-i="${i}"><td class="wrap" style="min-width:200px">${out ? '' : `<span class="pill">${KIND[r.kind]}</span> `}<span class="sub">${esc(r.from || '상차지 없음')} →</span> <b>${esc(r.to || '하차지 없음')}</b></td><td class="wrap" style="min-width:110px">${r.note ? esc(r.note) : ''}</td>${types.map(t => `<td class="r">${num(t)}</td>`).join('')}<td class="r">${out || known ? comma(total(r)) : sq ? comma(sq) : ''}</td>
        <td style="min-width:160px">${out ? `<input class="inp sm" data-c list="mv-cust" autocomplete="off" value="${esc(label(r.customer))}" placeholder="고객사 고르기" aria-label="${mm}/${r.day} ${esc(r.to)} 고객사" ${dis}>${edit && hints.length ? `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:3px"><span class="sub">비고 참고</span>${hints.map(h => `<button type="button" class="btn sm" data-h="${esc(h)}" style="height:24px;padding:0 8px;font-size:12px">${esc(h)}</button>`).join('')}</div>` : ''}` : ''}</td>
        <td class="act">${out && edit && total(r) > 1 ? '<button type="button" class="btn sm" data-split>나누기</button>' : ''}</td></tr>`;
    };
    box.innerHTML = `<div class="scroll-x" style="max-height:52vh;overflow:auto"><table class="t tight"><thead><tr>${['상차지 → 하차지', '비고', ...types.map(t => [t]), ['합계'], '청구할 고객사', ''].map(h => `<th${Array.isArray(h) ? ' class="r"' : ''} style="position:sticky;top:0;z-index:1;background:#FAFBFC">${esc(String(h))}</th>`).join('')}</tr></thead><tbody>${list.map(d => head(d) + show.filter(x => x.r.day === d).map(line).join('')).join('') || `<tr><td colspan="${types.length + 5}"><div class="empty">해당하는 출고가 없습니다.</div></td></tr>`}</tbody></table></div>`;
    box.querySelector('.scroll-x').scrollTop = keep;
  }
  function drawBill() {
    const x = now(), box = $('[data-bill]'), pct = `${comma(x.out)}매 가운데 고객사 청구 ${comma(x.out - x.own - x.blank)}매, 당사 부담 ${comma(x.own)}매${x.blank ? `, <b class="vq-o">안 고름 ${comma(x.blank)}매</b>` : ''}`;
    if (!x.out) { box.innerHTML = ''; return; }
    const sent = s.sent || { n: 0 }, stale = sent.n && (dirty || sent.won !== x.won);
    box.innerHTML = `<div class="card-h" style="padding:0 0 8px;border:0;flex-wrap:wrap"><h2>고객사별 청구 (전표비)</h2><span class="sub">출고 ${pct}</span><div class="spacer"></div>${s.can_send && x.customers.length ? `<button type="button" class="btn sm primary" data-a="send">${sent.n ? '추가 정산에 다시 넘기기' : '추가 정산으로 넘기기'}</button>` : ''}</div>
      ${!s.can_price ? '<div class="sub">계약 조회 권한이 없어 청구 단가와 금액은 보이지 않습니다.</div>' : !x.customers.length ? '<div class="sub">위에서 고객사를 고르면 고객사마다 유형별 수량과 청구 금액이 나옵니다.</div>' : `<div class="scroll-x"><table class="t tight"><thead><tr><th>고객사</th><th>계약사 (청구하는 곳)</th><th>유형</th><th class="r">수량</th><th class="r">전표비 단가</th><th class="r">청구 금액</th></tr></thead><tbody>${x.customers.map(c => c.lines.map((l, i) => `<tr>${i ? '' : `<td rowspan="${c.lines.length}"><b>${esc(c.name)}</b></td><td rowspan="${c.lines.length}"><select class="inp sm" data-party="${esc(c.name)}" aria-label="${esc(c.name)} 계약사" ${dis}><option value="">선택</option>${[...new Set([...s.contractors, ...(parties[c.name] ? [parties[c.name]] : [])])].map(n => `<option${n === parties[c.name] ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></td>`}
          <td style="padding-left:8px">${esc(l.type)}</td><td class="r">${comma(l.qty)}</td><td class="r" style="min-width:130px"><input class="inp sm num" style="max-width:130px" data-price="${esc(c.name)}" data-type="${esc(l.type)}" inputmode="numeric" value="${l.price == null ? '' : comma(l.price)}" placeholder="청구 단가 없음" aria-label="${esc(`${c.name} ${l.type}`)} 전표비" ${dis}><div class="sub${l.price == null ? ' o' : ''}">${l.quote ? `${esc(l.quote.from)}${l.quote.price === l.price ? '' : ` ${comma(l.quote.price)}원`}` : l.price == null ? '견적에 전표비 없음' : '직접 적음'}</div></td><td class="r"><b>${l.price == null ? '<span class="sub">—</span>' : won(l.amount)}</b></td></tr>`).join('')).join('')}</tbody>
        <tfoot><tr><td colspan="5">고객사 청구 합계${x.missing ? ` <span class="sub o">단가 없는 ${x.missing}줄은 빠짐</span>` : ''}</td><td class="r">${won(x.won)}</td></tr></tfoot></table></div>
      <div class="sub" style="margin-top:6px">${esc(s.name)} 공급가 ${won(s.supply)}원에서 청구 합계를 빼면 ${won(s.supply - x.won)}원입니다. 넘긴 금액은 정산운영 > 추가 정산 관리에서 [정산서에 넣기]를 눌러야 고객사 정산서와 손익에 들어갑니다.</div>`}
      ${sent.n ? `<div class="notice${stale ? '' : ' navy'}" style="margin-top:8px"><div>추가 정산으로 넘긴 전표비 ${sent.n}줄, ${won(sent.won)}원${sent.live ? ` (정산서에 넣은 것 ${sent.live}줄)` : ''}.${stale ? ' 지금 내용과 다를 수 있습니다. 저장한 뒤 다시 넘겨 주세요.' : ''}</div></div>` : ''}`;
  }

  function choose(i, v) {
    const r = rows[i], c = v === MINE ? OWN : v, was = r.customer;
    if (c && c !== OWN && !names.includes(c)) { toast('등록된 고객사가 아닙니다. 목록에서 골라 주세요. 없으면 거래처 관리에서 고객사로 등록하세요.', true); drawList(); return; }
    let n = 0;
    for (const x of rows) if (x === r || (together && x.kind === 'out' && keyOf(x) === keyOf(r) && (!x.customer || x.customer === was))) { x.customer = c; n++; }
    touch(); draw();
    if (n > 1) toast(c ? `${r.to} ${n}줄에 ${label(c)} 적용` : `${r.to} ${n}줄을 비웠습니다.`);
  }
  function split(i) {
    const r = rows[i], ts = Object.entries(r.qty);
    const p = modal('한 줄을 고객사별로 나누기', `<div><b>${esc(r.to)}</b> <span class="sub">${Number(s.ym.slice(5))}/${r.day} 출고 ${comma(total(r))}매${r.note ? ` · 비고 ${esc(r.note)}` : ''}</span></div>
      <label class="field">떼어 낼 고객사<input class="inp" data-c2 list="mv-cust" autocomplete="off" placeholder="고객사 고르기"></label>
      <div class="grid g3">${ts.map(([t, n]) => `<label class="field">${esc(t)} (${comma(n)}매 중)<input class="inp num" data-t="${esc(t)}" inputmode="numeric" value="0"></label>`).join('')}</div>`, { footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>나누기</button>' });
    p.el.querySelector('[data-ok]').onclick = () => {
      const v = p.el.querySelector('[data-c2]').value.trim(), c = v === MINE ? OWN : v, take = Object.fromEntries([...p.el.querySelectorAll('[data-t]')].map(x => [x.dataset.t, digits(x.value) ?? -1]));
      if (c !== OWN && !names.includes(c)) { toast('떼어 낼 고객사를 목록에서 골라 주세요.', true); return; }
      const two = splitRow(r, take, c);
      if (!two) { toast('떼어 낼 수량은 1매 이상, 전체보다 적어야 합니다.', true); return; }
      rows.splice(i, 1, ...two); touch(); p.close(); draw();
    };
  }
  /** 화면에 보인 단가를 저장해, 나중에 견적이 바뀌어도 이 달 청구는 그대로 */
  async function save() {
    const used = {};
    now().customers.forEach(c => c.lines.forEach(l => { if (l.price != null) (used[c.name] ||= {})[l.type] = l.price; }));
    const got = await api(`/fixed-costs/${id}/moves`, { method: 'PUT', body: { version: s.version, moves: rows, prices: used, parties: Object.fromEntries(now().customers.filter(c => parties[c.name]).map(c => [c.name, parties[c.name]])) } });
    s.version = got.version; prices = used; dirty = false; saved?.(got.version);
  }
  async function send() {
    const x = now(), no = x.customers.filter(c => !parties[c.name]).map(c => c.name);
    if (x.missing) throw new Error('청구 단가 없는 줄이 있습니다. 전표비 단가를 적어 주세요. 청구하지 않을 유형은 0으로 적으세요.');
    if (no.length) throw new Error(`${no.join(', ')}: 계약사(청구하는 곳)를 골라 주세요.`);
    if (x.blank && !confirm(`고객사를 고르지 않은 출고가 ${comma(x.blank)}매 있습니다. 이대로 넘길까요?`)) return;
    if (dirty || !s.moves.length) await save();
    const got = await api(`/fixed-costs/${id}/moves/send`, { method: 'POST', body: { version: s.version } });
    s.sent = got.sent;
    toast(`전표비 ${got.count}줄, ${won(got.won)}원을 추가 정산으로 넘겼습니다.`);
  }
  const acts = { read: () => read(false), save: async () => { await save(); toast('저장했습니다. 고른 고객사는 다음 달에도 같은 하차지에 먼저 채워집니다.'); }, send };
  m.el.addEventListener('click', async e => {
    const t = e.target.closest('button');
    if (!t) return;
    const i = Number(t.closest('[data-i]')?.dataset.i);
    if (t.dataset.o !== undefined) { only = t.dataset.o; drawList(); } else if (t.dataset.h) choose(i, t.dataset.h); else if (t.matches('[data-split]')) split(i);
    else if (t.dataset.a && !busy) { busy = true; t.disabled = true; try { await acts[t.dataset.a](); } catch (err) { toast(words(err), true); } finally { busy = false; t.disabled = false; drawBill(); } }
  });
  m.el.addEventListener('change', e => {
    const t = e.target;
    if (t.matches('[data-together]')) together = t.checked;
    if (t.matches('[data-c]')) choose(Number(t.closest('[data-i]').dataset.i), t.value.trim());
    if (t.matches('[data-party]')) { parties[t.dataset.party] = t.value; touch(); }
    if (t.matches('[data-price]')) { const v = digits(t.value), c = prices[t.dataset.price] ||= {}; if (t.value.trim() && v === null) toast('단가를 숫자로 적어 주세요.', true); if (v === null) delete c[t.dataset.type]; else c[t.dataset.type] = v; touch(); drawBill(); }
  });
  m.el.addEventListener('input', e => { if (e.target.matches('[data-price]')) liveComma(e.target); });
  rows = sortRows(rows);
  draw();
  if (!rows.length && edit && s.files.length) await read(true);
}
