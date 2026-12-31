// 고정비 창의 "파레트 맞춰 보기": 붙인 입고·출고 파일과 정산서를 읽어 견줌 (12-31 사용자). 계산은 fixed-pallet.js
import { esc, modal, toast } from '../core.js';
import { drafts, fillQty, groupMoves, mergeMoves, OWN, pairs, prefill } from '../fixed-moves.js';
import { placeBook, placeList } from '../fixed-places.js';
import { checkPallet, FEE_NAME, FEE_RAW, pack, palletRates, parseMoves, parseStatement, textLines, typesOf } from '../fixed-pallet.js';
import { pdfLines } from '../pdf-lines.js';
import { readSheet } from '../xlsx.js';
import { ymText } from './faults.js';
import { openPlaces, placeHtml } from './fixed-places-box.js';
import { comma, liveComma } from './quotes.js';

const MARK = { ok: ['맞음', 'green'], bad: ['다름', 'orange'], part: ['확인 필요', 'orange'], skip: ['비교 못 함', ''] };
const READ = /\.(pdf|xlsx|csv)$/i;

/**
 * @param host 넣을 자리
 * @param o {ym, prev: {stock, yard}|null, data: 저장된 것|null, edit, groups: 견적 묶음, canQuote, sources(): [{name, blob()}], changed(data), fill(stmt), partner: {id, name}, moves(): 저장된 출고 내역과 고객사 기억|null, places(): 이어 둔 센터}
 * @returns {{ reload(): 출고 내역을 다시 가져옴, read(sources): Promise, result(): 맞춘 결과|null, data(): 저장할 것|null }}
 */
export function palletBox(host, o) {
  let data = o.data ? structuredClone(o.data) : { stmt: null, out: null, ins: null, prev: null }, all = true, busy = false, msgs = [];
  let moves = [], view = 'day', open = true, find = '', waiting = true, find2 = placeBook([]), isDraft = drafts([]), memory = {}, customers = []; // 상차지 → 하차지 내역 (12-31 사용자)
  const prev = () => o.prev?.stock != null ? o.prev : data.prev != null ? { stock: data.prev, yard: null } : null;
  const result = () => data.stmt ? checkPallet(data, palletRates(o.groups, typesOf(data)), prev()) : null;
  const has = () => !!(data.stmt || data.out || data.ins || data.prev != null);

  function take(kind, v, name) { data[kind] = v; msgs.push(`${{ stmt: '정산서', out: '출고 파일', ins: '입고 파일' }[kind]}: ${name}`); }
  function statement(lines, name) {
    const s = parseStatement(lines);
    if (s.error) return s.error;
    if (s.ok.month !== Number(o.ym.slice(5)) || (s.ok.year && s.ok.year !== Number(o.ym.slice(0, 4)))) return `${s.ok.year ? `${s.ok.year}년 ` : ''}${s.ok.month}월 정산서입니다. 이 창은 ${ymText(o.ym)}입니다.`;
    take('stmt', s.ok, name);
    return '';
  }
  async function read(sources) {
    if (busy) return;
    busy = true; draw();
    const errs = [], had = JSON.stringify(data.stmt);
    msgs = [];
    try {
      for (const f of sources.filter(x => READ.test(x.name))) {
        try {
          if (/\.pdf$/i.test(f.name)) { const e = statement(await pdfLines(await f.blob()), f.name); if (e) errs.push(`${f.name}: ${e}`); continue; }
          const rows = await readSheet(new File([await f.blob()], f.name)), m = parseMoves(rows);
          if (m) keep(m);
          if (m) { const p = pack(m, o.ym); if (Object.keys(p).length) take(m.type === 'out' ? 'out' : 'ins', p, f.name); else errs.push(`${f.name}: ${ymText(o.ym)} 내용이 없습니다.`); } else { const e = statement(rows, f.name); if (e) errs.push(`${f.name}: 입고·출고 파일이나 정산서가 아닙니다.`); }
        } catch (e) { errs.push(`${f.name}: 읽지 못했습니다. (${e.message})`); }
      }
      if (msgs.length) o.changed();
      if (data.stmt && JSON.stringify(data.stmt) !== had) o.fill(data.stmt, false);
      if (errs.length) toast(errs.join('\n'), true);
      else if (!msgs.length) toast('읽을 파일이 없습니다. 정산서(PDF)와 입고·출고 파일(엑셀)을 먼저 붙여 주세요.', true);
    } finally { busy = false; draw(); }
  }
  const keep = m => { const list = groupMoves(m, o.ym); if (list.length) moves = prefill(mergeMoves(moves, list, m.type === 'out' ? ['out'] : ['in', 'ret']), memory, customers); };
  /** 저장된 출고 내역, 없으면 붙인 입고·출고 파일을 읽어서 보여 주기만 함 (확정한 달도 그대로 보임) */
  async function reload() {
    try {
      const [s, p] = await Promise.all([o.moves(), o.places().catch(() => [])]), saved = s?.moves || [];
      find2 = placeBook(p); isDraft = drafts(saved); memory = s?.memory || {}; customers = s?.customers || [];
      if (saved.length) moves = saved;
      if (!moves.some(r => r.kind === 'out')) for (const f of o.sources().filter(x => /\.(xlsx|csv)$/i.test(x.name))) {
        try { const m = parseMoves(await readSheet(new File([await f.blob()], f.name))); if (m) keep(m); } catch { /* 다른 파일은 지나감 */ }
      }
    } catch (e) { toast(`상차지·하차지 내역을 가져오지 못했습니다. (${e.message})`, true); }
    waiting = false;
    if (host.isConnected) drawResult();
  }
  function paste() {
    const m = modal('정산서 표 붙여 넣기', `<div class="sub">PDF를 읽지 못할 때 씁니다. 정산서의 표를 전월 줄부터 합계 줄까지 끌어서 복사한 뒤 붙여 넣으세요. 날짜, 입고, 출고, 반납, 재고, 수송용, 구내용, 운반비, 센터이용료, 합계 순서입니다.</div><textarea class="inp" data-t rows="14" aria-label="정산서 표" style="width:100%;height:auto;font-variant-numeric:tabular-nums"></textarea>`, { footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>읽기</button>' });
    m.el.querySelector('[data-ok]').onclick = () => {
      msgs = [];
      const e = statement(textLines(m.el.querySelector('[data-t]').value), '붙여 넣은 표');
      if (e) { toast(e, true); return; }
      o.changed(); o.fill(data.stmt, false); m.close(); draw();
    };
  }
  const mark = s => `<span class="pill ${MARK[s][1]}" style="min-width:64px;justify-content:center">${MARK[s][0]}</span>`;
  function draw() {
    const r = result(), chip = (k, n) => `<span class="pill ${data[k] ? 'green' : ''}">${n} ${data[k] ? '읽음' : '없음'}</span>`;
    host.innerHTML = `<div class="card-h" style="padding:0 0 8px;border:0;flex-wrap:wrap"><h2>파레트 맞춰 보기</h2>${chip('ins', '입고 파일')} ${chip('out', '출고 파일')} ${chip('stmt', '정산서')}<div class="spacer"></div>
      ${o.edit ? `<button type="button" class="btn sm" data-p="paste">정산서 표 붙여 넣기</button><button type="button" class="btn sm" data-p="read" ${busy ? 'disabled' : ''}>${busy ? '읽는 중…' : '붙인 파일 읽기'}</button>` : ''}</div>
      ${r ? '' : `<div class="sub">위의 [파일 붙이기]로 입고 파일, 출고 파일, 최종 정산서를 한 번에 올리면 날짜별로 맞춰 봅니다. 정산서만 있어도 재고와 합계를 확인합니다.</div>`}
      ${o.prev?.stock != null ? '' : `<label style="display:flex;gap:8px;align-items:center;margin:4px 0 8px;flex-wrap:wrap"><span>지난달 말 재고</span><input class="inp sm num" data-prev inputmode="numeric" value="${data.prev == null ? '' : comma(data.prev)}" style="width:110px" ${o.edit ? '' : 'disabled'}><span class="sub">지난달 정산서를 등록하면 저절로 들어옵니다. 없으면 직접 적으세요.</span></label>`}
      <div data-r></div>`;
    drawResult(r);
  }
  const DRAFT = ' <span class="vq-o" style="font-size:11px" title="비고나 지난달 기억으로 미리 채운 것입니다. [출고 내역·고객사 청구]에서 저장해야 정해집니다">저장 전</span>';
  const raw = (n, list) => { const other = list.filter(x => x.replace(/\s+/g, '') !== n.replace(/\s+/g, '')); return other.length ? `<div class="sub" style="font-size:11px" title="업체 파일에 적힌 이름">${esc(other.join(', '))}</div>` : ''; };
  const KIND = { in: '입고', ret: '반납' }, names = l => l.map(c => c === OWN ? '당사 부담' : c).join(', ');
  /** 견적 단가로 확인하지 못한 것은 "맞음"으로 보이지 않게 따로 적음 (12-31) */
  function unsure(d) {
    if (!o.canQuote) return '';
    const by = [...new Set(d.byStmt.flatMap(x => x.types))], un = d.unread.map(k => FEE_NAME[k]);
    return `${d.norate.map(x => `<div class="vq-o">견적에 단가 없음: ${esc(x.types.join('·'))} ${FEE_NAME[x.k]}${x.k === 'yard' ? ' 하루 증감' : ''} ${comma(x.billed)}원 비교 못 함</div>`).join('')}${by.length ? `<div class="sub">${esc(by.join('·'))}은 견적에 단가가 없어 정산서 단가로 확인</div>` : ''}${un.length && !d.issues.length ? `<div class="sub">${un.join(', ')}는 자료가 없어 비교 못 함</div>` : ''}`;
  }
  const qtys = x => Object.entries(x.qty).sort((a, b) => a[0].localeCompare(b[0])).map(([t, n]) => `<span style="white-space:nowrap"><span class="sub">${esc(t)}</span> <b>${n == null ? '?' : comma(n)}</b></span>`).join('');
  function moveRow(x) {
    return `<tr data-mv><td></td><td colspan="8" class="wrap" style="padding-top:5px;padding-bottom:5px"><div style="display:grid;grid-template-columns:minmax(240px,2.2fr) minmax(130px,1.3fr) minmax(120px,1.2fr) minmax(110px,1fr);gap:4px 14px;align-items:center">
      <span>${KIND[x.kind] ? `<span class="pill">${KIND[x.kind]}</span> ` : ''}<span class="sub">${placeHtml(find2, x.fromCode, x.from, { strong: false, none: '상차지 없음' })} →</span> ${placeHtml(find2, x.toCode, x.to, { none: '하차지 없음' })}</span>
      <span style="display:flex;gap:2px 12px;flex-wrap:wrap">${qtys(x)}</span><span>${x.note ? `<span class="sub">비고</span> ${esc(x.note)}` : ''}</span><span>${x.customer ? `<span class="sub">고객사</span> ${esc(names([x.customer]))}${isDraft(x) ? DRAFT : ''}` : ''}</span></div></td></tr>`;
  }
  /** 상차지 → 하차지 짝마다 한 달 합계 */
  function drawPairs(r, list) {
    const box = host.querySelector('[data-pairs]'), mm = Number(o.ym.slice(5)), hit = s => s.replace(/\s+/g, '').toLowerCase(), q = hit(find);
    const every = pairs(list, r.used.trans, { find: find2, isDraft }), show = every.filter(x => !q || hit([x.from, x.to, ...x.raws.from, ...x.raws.to, ...x.notes, names(x.customers)].join('|')).includes(q)), ts = [...new Set(every.flatMap(x => Object.keys(x.qty)))].sort();
    if (!every.length) { box.innerHTML = ''; return; }
    const outs = show.filter(x => x.kind === 'out'), n = outs.reduce((a, x) => a + x.total, 0), known = outs.filter(x => x.fee != null), fee = known.reduce((a, x) => a + x.fee, 0), days = Object.values(data.stmt.days), so = days.reduce((a, d) => a + d.out, 0), sf = days.reduce((a, d) => a + d.trans, 0), num = v => v ? comma(v) : '<span class="sub">0</span>';
    box.innerHTML = `<div class="scroll-x" style="max-height:56vh;overflow:auto"><table class="t tight"><thead><tr><th>상차지 → 하차지</th>${ts.map(t => `<th class="r">${esc(t)}</th>`).join('')}<th class="r">합계</th><th class="r">${FEE_NAME.trans}</th><th>날짜</th><th>비고</th><th>고객사</th></tr></thead><tbody>${show.map(x => `<tr><td class="wrap" style="min-width:220px">${KIND[x.kind] ? `<span class="pill">${KIND[x.kind]}</span> ` : ''}<span class="sub" title="업체 파일에 적힌 이름: ${esc(x.raws.from.join(', '))}">${esc(x.from || '상차지 없음')} →</span> <b>${esc(x.to || '하차지 없음')}</b>${raw(x.to, x.raws.to)}</td>${ts.map(t => `<td class="r">${x.qty[t] ? comma(x.qty[t]) : ''}</td>`).join('')}<td class="r"><b>${num(x.total)}</b></td><td class="r">${x.kind !== 'out' ? '' : x.fee == null ? '<span class="sub">단가 없음</span>' : comma(x.fee)}</td><td class="wrap" style="min-width:120px"><b>${x.days.length}일</b> <span class="sub">${x.days.map(d => `${mm}/${d}`).join(', ')}</span></td><td class="wrap" style="min-width:110px">${esc(x.notes.join(', '))}</td><td class="wrap" style="min-width:110px">${x.kind !== 'out' ? '' : `${esc(names(x.customers.filter(Boolean)))}${x.draft ? DRAFT : ''}${x.customers.includes('') ? `<span class="sub">${x.customers.length > 1 ? ' · 일부 ' : ''}안 정함</span>` : ''}`}</td></tr>`).join('') || `<tr><td colspan="${ts.length + 6}" class="sub">찾는 내용이 없습니다.</td></tr>`}</tbody>
      ${outs.length ? `<tfoot><tr><td><b>출고 ${outs.length}곳 합계</b></td>${ts.map(t => `<td class="r"><b>${num(outs.reduce((a, x) => a + (x.qty[t] || 0), 0))}</b></td>`).join('')}<td class="r"><b>${comma(n)}</b></td><td class="r"><b>${known.length ? comma(fee) : ''}</b></td><td colspan="3" class="wrap">${q ? '' : `<span class="sub">정산서 출고 ${comma(so)}매, ${FEE_NAME.trans} ${comma(sf)}원</span> ${n !== so || known.length === outs.length && fee !== sf ? '<b class="vq-o">다름</b>' : known.length === outs.length ? '<b class="vq-g">맞음</b>' : ''}`}</td></tr></tfoot>` : ''}</table></div>
      ${Object.keys(r.used.trans || {}).length ? `<div class="sub" style="margin-top:6px">${FEE_NAME.trans}는 유형별 단가로 계산했습니다: ${Object.entries(r.used.trans).filter(([t]) => ts.includes(t)).map(([t, v]) => `${esc(t)} ${comma(v)}원`).join(', ')}</div>` : ''}`;
  }
  function drawResult(r = result()) {
    const box = host.querySelector('[data-r]');
    if (!r) { box.innerHTML = ''; return; }
    const odd = r.days.filter(d => d.issues.length), blind = r.days.filter(d => !d.issues.length && d.norate.length), show = all ? r.days : r.days.filter(d => d.issues.length || d.norate.length), list = fillQty(moves, data.stmt.days), left = placeList(moves).filter(x => !find2(x.code, x.name)).length, n = v => v ? comma(v) : '<span class="sub">0</span>', mm = Number(o.ym.slice(5));
    box.innerHTML = `<div style="display:grid;grid-template-columns:auto auto 1fr;gap:6px 12px;align-items:center">${r.checks.map(c => `${mark(c.state)}<b style="white-space:nowrap">${esc(c.name)}</b><span>${esc(c.text)}${c.won ? ` <b class="vq-${c.won > 0 ? 'o' : 'g'}">${c.won > 0 ? '+' : '−'}${comma(Math.abs(c.won))}원</b>` : ''}</span>`).join('')}</div>
      ${r.notes.length || !o.canQuote ? `<div class="sub" style="margin-top:8px">${[...r.notes, ...(o.canQuote ? [] : ['견적 단가를 볼 권한이 없어 금액은 비교하지 않았습니다.'])].map(esc).join('<br>')}</div>` : ''}
      <div style="display:flex;gap:12px;align-items:center;margin:10px 0 6px;flex-wrap:wrap"><div class="seg" role="group" aria-label="보기"><button type="button" data-v="day" aria-pressed="${view === 'day'}">날짜별</button><button type="button" data-v="pair" aria-pressed="${view === 'pair'}">상차지 → 하차지별</button></div>${view === 'day' ? `<b>${odd.length ? `확인할 날 ${odd.length}일` : blind.length ? '다른 날은 없습니다' : '날짜별로 모두 맞습니다'}${blind.length ? `<span class="vq-o">, 견적에 단가 없는 날 ${blind.length}일</span>` : ''}</b><label class="ck"><input type="checkbox" data-all ${all ? 'checked' : ''}> 전체일수 확인</label>${list.length ? `<label class="ck"><input type="checkbox" data-open ${open ? 'checked' : ''}> 상차지·하차지·비고 펼치기</label>` : ''}` : `<input class="inp sm" data-find type="search" value="${esc(find)}" placeholder="상차지, 하차지, 비고, 고객사 찾기" aria-label="상차지·하차지 찾기" style="width:240px">`}<div class="spacer" style="flex:1"></div>${list.length ? `<button type="button" class="btn sm" data-p="places">센터 맞추기${left ? ` <span class="vq-o">${left}곳 남음</span>` : ''}</button>` : ''}${o.edit ? '<button type="button" class="btn sm" data-p="fill">정산서 금액을 품목에 넣기</button>' : ''}</div>
      ${list.length ? '' : `<div class="sub" style="margin-bottom:6px">${waiting ? '상차지·하차지 내역을 가져오는 중입니다…' : '출고 파일이 없어 상차지·하차지·비고를 보여 주지 못합니다. 출고 파일(엑셀)을 붙이면 나옵니다.'}</div>`}
      ${view === 'pair' ? '<div data-pairs></div>' : show.length ? `<div class="scroll-x" style="max-height:56vh;overflow:auto"><table class="t tight"><thead><tr><th>날짜</th><th class="r">입고</th><th class="r">출고</th><th class="r">반납</th><th class="r">재고</th>${['trans', 'yard', 'freight'].map(k => `<th class="r">${FEE_NAME[k]}<div class="sub" style="font-weight:400">${FEE_RAW[k]}</div></th>`).join('')}<th>확인할 내용</th></tr></thead><tbody>${show.map(d => `<tr${d.issues.length ? ' style="background:var(--orange-l, #FFF4EC)"' : ''}><td><b>${mm}/${d.d}</b></td>${['in', 'out', 'ret', 'stock', 'trans', 'yard', 'freight'].map(k => `<td class="r">${n(d[k])}</td>`).join('')}<td class="wrap" style="min-width:240px">${d.issues.map(i => `<div>${esc(i.text)}${i.won ? ` <b class="vq-${i.won > 0 ? 'o' : 'g'}">${i.won > 0 ? '+' : '−'}${comma(Math.abs(i.won))}원</b>` : ''}</div>`).join('') || (d.norate.length ? '' : '<span class="vq-g">맞음</span>')}${unsure(d)}</td></tr>${open ? list.filter(x => x.day === d.d).map(moveRow).join('') : ''}`).join('')}</tbody></table></div>` : ''}`;
    if (view === 'pair') drawPairs(r, list);
  }
  host.addEventListener('click', e => { const k = e.target.closest('[data-p]')?.dataset.p; const v = e.target.closest('[data-v]')?.dataset.v; if (v) { view = v; drawResult(); } if (k === 'read') read(o.sources()); if (k === 'places') openPlaces({ partnerId: o.partner.id, name: o.partner.name, rows: moves, files: o.sources(), onSaved: p => { find2 = placeBook(p); drawResult(); } }).catch(err => toast(err.message, true)); if (k === 'paste') paste(); if (k === 'fill') o.fill(data.stmt, true); });
  host.addEventListener('change', e => { if (e.target.matches('[data-all]')) { all = e.target.checked; drawResult(); } if (e.target.matches('[data-open]')) { open = e.target.checked; drawResult(); } });
  host.addEventListener('input', e => { if (e.target.matches('[data-find]')) { find = e.target.value; const r = result(); drawPairs(r, fillQty(moves, data.stmt.days)); return; } if (!e.target.matches('[data-prev]')) return; liveComma(e.target); const v = e.target.value.replace(/,/g, ''); data.prev = /^\d{1,9}$/.test(v) ? Number(v) : null; o.changed(); drawResult(); });
  draw();
  reload();
  return { reload, read, result, data: () => has() ? data : null };
}
