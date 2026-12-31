// 고정비 창의 "파레트 맞춰 보기": 붙인 입고·출고 파일과 정산서를 읽어 견줌 (12-31 사용자). 계산은 fixed-pallet.js
import { esc, modal, toast } from '../core.js';
import { checkPallet, FEE_NAME, FEE_RAW, pack, palletRates, parseMoves, parseStatement, textLines, typesOf } from '../fixed-pallet.js';
import { pdfLines } from '../pdf-lines.js';
import { readSheet } from '../xlsx.js';
import { ymText } from './faults.js';
import { comma, liveComma } from './quotes.js';

const MARK = { ok: ['맞음', 'green'], bad: ['다름', 'orange'], part: ['확인 필요', 'orange'], skip: ['비교 못 함', ''] };
const READ = /\.(pdf|xlsx|csv)$/i;

/**
 * @param host 넣을 자리
 * @param o {ym, prev: {stock, yard}|null, data: 저장된 것|null, edit, groups: 견적 묶음, canQuote, sources(): [{name, blob()}], changed(data), fill(stmt)}
 * @returns {{ read(sources): Promise, result(): 맞춘 결과|null, data(): 저장할 것|null }}
 */
export function palletBox(host, o) {
  let data = o.data ? structuredClone(o.data) : { stmt: null, out: null, ins: null, prev: null }, all = true, busy = false, msgs = [];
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
          if (m) { const p = pack(m, o.ym); if (Object.keys(p).length) take(m.type === 'out' ? 'out' : 'ins', p, f.name); else errs.push(`${f.name}: ${ymText(o.ym)} 내용이 없습니다.`); } else { const e = statement(rows, f.name); if (e) errs.push(`${f.name}: 입고·출고 파일이나 정산서가 아닙니다.`); }
        } catch (e) { errs.push(`${f.name}: 읽지 못했습니다. (${e.message})`); }
      }
      if (msgs.length) o.changed();
      if (data.stmt && JSON.stringify(data.stmt) !== had) o.fill(data.stmt, false);
      if (errs.length) toast(errs.join('\n'), true);
      else if (!msgs.length) toast('읽을 파일이 없습니다. 정산서(PDF)와 입고·출고 파일(엑셀)을 먼저 붙여 주세요.', true);
    } finally { busy = false; draw(); }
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
  function drawResult(r = result()) {
    const box = host.querySelector('[data-r]');
    if (!r) { box.innerHTML = ''; return; }
    const odd = r.days.filter(d => d.issues.length), show = all ? r.days : odd, n = v => v ? comma(v) : '<span class="sub">0</span>', mm = Number(o.ym.slice(5));
    box.innerHTML = `<div style="display:grid;grid-template-columns:auto auto 1fr;gap:6px 12px;align-items:center">${r.checks.map(c => `${mark(c.state)}<b style="white-space:nowrap">${esc(c.name)}</b><span>${esc(c.text)}${c.won ? ` <b class="vq-${c.won > 0 ? 'o' : 'g'}">${c.won > 0 ? '+' : '−'}${comma(Math.abs(c.won))}원</b>` : ''}</span>`).join('')}</div>
      ${r.notes.length || !o.canQuote ? `<div class="sub" style="margin-top:8px">${[...r.notes, ...(o.canQuote ? [] : ['견적 단가를 볼 권한이 없어 금액은 비교하지 않았습니다.'])].map(esc).join('<br>')}</div>` : ''}
      <div style="display:flex;gap:12px;align-items:center;margin:10px 0 6px;flex-wrap:wrap"><b>${odd.length ? `확인할 날 ${odd.length}일` : '날짜별로 모두 맞습니다'}</b><label class="ck"><input type="checkbox" data-all ${all ? 'checked' : ''}> 전체일수 확인</label><div class="spacer" style="flex:1"></div>${o.edit ? '<button type="button" class="btn sm" data-p="fill">정산서 금액을 품목에 넣기</button>' : ''}</div>
      ${show.length ? `<div class="scroll-x" style="max-height:44vh;overflow:auto"><table class="t tight"><thead><tr><th>날짜</th><th class="r">입고</th><th class="r">출고</th><th class="r">반납</th><th class="r">재고</th>${['trans', 'yard', 'freight'].map(k => `<th class="r">${FEE_NAME[k]}<div class="sub" style="font-weight:400">${FEE_RAW[k]}</div></th>`).join('')}<th>확인할 내용</th></tr></thead><tbody>${show.map(d => `<tr${d.issues.length ? ' style="background:var(--orange-l, #FFF4EC)"' : ''}><td><b>${mm}/${d.d}</b></td>${['in', 'out', 'ret', 'stock', 'trans', 'yard', 'freight'].map(k => `<td class="r">${n(d[k])}</td>`).join('')}<td class="wrap" style="min-width:240px">${d.issues.map(i => `<div>${esc(i.text)}${i.won ? ` <b class="vq-${i.won > 0 ? 'o' : 'g'}">${i.won > 0 ? '+' : '−'}${comma(Math.abs(i.won))}원</b>` : ''}</div>`).join('') || '<span class="vq-g">맞음</span>'}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  }
  host.addEventListener('click', e => { const k = e.target.closest('[data-p]')?.dataset.p; if (k === 'read') read(o.sources()); if (k === 'paste') paste(); if (k === 'fill') o.fill(data.stmt, true); });
  host.addEventListener('change', e => { if (e.target.matches('[data-all]')) { all = e.target.checked; drawResult(); } });
  host.addEventListener('input', e => { if (!e.target.matches('[data-prev]')) return; liveComma(e.target); const v = e.target.value.replace(/,/g, ''); data.prev = /^\d{1,9}$/.test(v) ? Number(v) : null; o.changed(); drawResult(); });
  draw();
  return { read, result, data: () => has() ? data : null };
}
