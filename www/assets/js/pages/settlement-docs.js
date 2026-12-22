// 정산관리 > 거래명세서·정산서 (12-22 사용자: 출력물이 나오고 메일로 보낼 수 있게)
// 확정한 정산 → 고객사용(계약사 이름) 거래명세서·정산서, 협력사용 정산서. 양식은 사용자 엑셀의 "거래명세서"·"정산서" 시트
import { api, can, esc, fail, icon, modal, nameOptions, pad, state, toast, today, won } from '../core.js';
import { download, makeStyledBook } from '../xlsx.js';
import { eml, loadHtml2pdf } from './quotes.js';

const CATS = { install: '설치비', parcel: '택배비', return: '반품비', transport: '운송비', storage: '보관비', handling: '입출고비', etc: '기타 정산', labor: '도급비' };

const thisMonth = () => today().slice(0, 7);
const lastMonth = () => { const x = new Date(); x.setDate(0); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; };
const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
const errText = e => Object.values(e.fields || {}).join(' ') || e.message;
const LEVEL = l => l === 0 ? '계약사' : `${l}차 협력사`;
const pct = v => v == null ? '' : `${+(v * 100).toFixed(1)}%`;
const link = (ym, d) => `#/settlement-docs/${ym}/${d.role}/${encodeURIComponent(d.customer)}/${encodeURIComponent(d.party)}`;
let ym = '';

export async function render(page, actions, rest) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">거래명세서·정산서를 보려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
  if (/^20\d\d-\d\d$/.test(rest[0] || '')) ym = rest[0];
  if (rest[3]) return detail(page, actions, { ym: rest[0], role: rest[1], customer: decodeURIComponent(rest[2]), party: decodeURIComponent(rest[3]) });
  return list(page, actions);
}

/* ---------- 목록 ---------- */
async function list(page, actions) {
  ym ||= lastMonth();
  let r = await api('/settlement-docs', { query: { ym } });
  const months = [...new Set([ym, thisMonth(), lastMonth(), ...r.months])].sort().reverse();
  actions.innerHTML = `<select class="inp" data-ym aria-label="정산월" style="width:auto">${months.map(m => `<option value="${m}"${m === ym ? ' selected' : ''}>${ymText(m)}</option>`).join('')}</select>
    ${can('settle.edit') ? `<button type="button" class="btn" data-new title="확정한 정산 없이 항목을 직접 적어 만듭니다">${icon.plus}직접 만들기</button>` : ''}`;
  actions.querySelector('[data-ym]').onchange = async e => { ym = e.target.value; try { r = await api('/settlement-docs', { query: { ym } }); draw(); } catch (err) { fail(err); } };
  actions.querySelector('[data-new]')?.addEventListener('click', create);
  function draw() {
    const missing = Object.entries(r.missing);
    page.innerHTML = `${r.drafts.length ? `<div class="notice">확정하지 않은 정산 ${r.drafts.length}건은 금액에 들어 있지 않습니다: ${r.drafts.map(d => `<a href="#/partner-settlements/${d.id}">${esc(d.customer_list)}${d.category ? ` ${esc(CATS[d.category])}` : ''}</a>`).join(', ')}. 정산검증에서 확정하면 들어갑니다.</div>` : ''}
      ${missing.length ? `<div class="notice">고객사에 청구할 금액을 알 수 없는 주문이 있어 고객사 문서에서 빠졌습니다: ${missing.map(([c, n]) => `${esc(c)} ${won(n)}건`).join(', ')}. 문서를 열어 [항목 추가]로 넣어 주세요.</div>` : ''}
      ${r.items.length ? `<section class="card"><div class="scroll-x"><table class="t"><thead><tr><th>순번</th><th>고객사</th><th>받는 곳</th><th>문서</th><th>공급자</th><th class="r">공급가액</th><th class="r">부가세</th><th class="r">합계</th><th>메일 작성</th></tr></thead><tbody>
      ${r.items.map((d, i) => `<tr class="click" data-i="${i}" tabindex="0"><td>${i + 1}</td><td><b>${esc(d.customer)}</b></td><td>${esc(d.role === 'customer' ? d.customer : d.party)}</td><td>${d.role === 'customer' ? '<span class="pill navy">거래명세서·정산서</span>' : '<span class="pill">협력사 정산서</span>'}</td><td><span class="stack"><span>${esc(d.party)}</span><span class="sub">${esc(d.levels.map(LEVEL).join(', ') || '직접 만듦')}</span></span></td>
        <td class="r">${won(d.supply)}${d.unknown ? `<div class="sub o">금액 모르는 ${won(d.unknown)}건 제외</div>` : ''}</td><td class="r">${won(d.vat)}</td><td class="r"><b>${won(d.total)}</b></td><td>${d.mailed_at ? `${esc(d.mailed_at.slice(5, 16))}${d.mail_changed ? '<div class="sub o">그 뒤 금액이 바뀜</div>' : ''}` : '<span class="sub">없음</span>'}</td></tr>`).join('')}</tbody></table></div></section>`
      : `<section class="card"><div class="empty">${ymText(ym)}에 확정한 정산이 없습니다. 정산검증에서 정산을 확정하면 여기에 문서가 생깁니다.</div></section>`}`;
    page.querySelectorAll('[data-i]').forEach(tr => {
      tr.onclick = () => { location.hash = link(ym, r.items[tr.dataset.i]); };
      tr.onkeydown = e => { if (e.key === 'Enter') tr.onclick(); };
    });
  }
  /** 정산본이 없는 달(보관료·도급비만 청구 등) */
  async function create() {
    try {
      const S = await api('/partner-settlements/setup');
      const m = modal('직접 만들기', `<div class="grid" style="grid-template-columns:1fr"><label class="field">고객사<select class="inp" data-c>${nameOptions(S.customers, '', '선택')}</select></label>
        <label class="field">문서<select class="inp" data-r><option value="customer">고객사에 보낼 거래명세서·정산서</option><option value="partner">협력사에 보낼 정산서</option></select></label>
        <label class="field">공급자 (계약사 또는 협력사)<input class="inp" data-p list="sd-party" maxlength="100"><datalist id="sd-party">${[...new Set([...r.items.map(x => x.party), ...S.partners])].map(n => `<option value="${esc(n)}">`).join('')}</datalist></label></div>`,
      { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>만들기</button>' });
      m.el.querySelector('[data-ok]').onclick = () => {
        const d = { customer: m.el.querySelector('[data-c]').value, role: m.el.querySelector('[data-r]').value, party: m.el.querySelector('[data-p]').value.trim() };
        if (!d.customer || !d.party) { toast('고객사와 공급자를 고르세요.', true); return; }
        m.close(); location.hash = link(ym, d);
      };
    } catch (e) { fail(e); }
  }
  draw();
}

/* ---------- 문서 하나 ---------- */
async function detail(page, actions, key) {
  let d, date = today(), show = { bill: key.role === 'customer', sheet: true };
  const load = async () => { d = await api('/settlement-docs/view', { query: key }); draw(); };
  const base = () => `${d.party}_${ymText(d.ym)} ${d.customer} ${d.role === 'customer' ? '물류비 정산 내역' : '정산서'}`.replace(/[\\/:*?"<>|]/g, ' ');
  const guardDocs = () => { if (!show.bill && !show.sheet) throw new Error('거래명세서나 정산서를 하나 이상 고르세요.'); };

  function draw() {
    actions.innerHTML = `<a class="btn" href="#/settlement-docs/${d.ym}" style="text-decoration:none">목록</a><button type="button" class="btn" data-pdf>${icon.down}PDF</button><button type="button" class="btn" data-xlsx>${icon.down}엑셀</button><button type="button" class="btn" data-print>인쇄</button><button type="button" class="btn primary" data-mail>메일 쓰기</button>`;
    const info = [['사업자번호', 'biz_no'], ['대표자명', 'ceo_name'], ['주소', 'address'], ['업태', 'biz_type'], ['종목', 'biz_item']].filter(([, k]) => !d.from[k]).map(x => x[0]);
    page.innerHTML = `<section class="card no-print"><div class="card-h" style="border-bottom:0"><h2>${esc(d.customer)} · ${ymText(d.ym)}</h2><span class="sub">공급자 ${esc(d.party)}${d.sources.length ? ` · 정산 ${d.sources.map(s => `<a href="#/partner-settlements/${s.id}">${esc(CATS[s.category] || s.file_name || '열기')}</a>`).join(', ')}` : ''}</span></div>
      <div style="padding:0 20px 16px;display:flex;flex-wrap:wrap;gap:16px;align-items:center"><label class="ck"><input type="checkbox" data-show="bill"${show.bill ? ' checked' : ''}> 거래명세서</label><label class="ck"><input type="checkbox" data-show="sheet"${show.sheet ? ' checked' : ''}> 정산서</label><label class="ck">작성일 <input class="inp sm" type="date" data-date value="${date}" style="width:auto"></label><span class="sub">주문별 세부 내역은 엑셀에 시트로 함께 들어갑니다</span></div></section>
      ${d.unknown || d.missing ? `<div class="notice no-print">${[d.unknown && `계약에서 이 공급자의 금액을 알 수 없는 주문 ${won(d.unknown)}건이 빠졌습니다.`, d.missing && `계약 단가가 없어 고객사 금액을 알 수 없는 주문 ${won(d.missing)}건이 빠졌습니다.`].filter(Boolean).join(' ')} 아래 [항목 추가]로 넣거나 정산검증에서 확정을 풀고 계약 단가를 이어 주세요.</div>` : ''}
      ${show.bill && (!d.from.id || info.length) ? `<div class="notice no-print">거래명세서의 공급자 칸이 비어 있습니다. ${d.from.id ? `거래처 관리에서 ${esc(d.party)}의 ${info.join(', ')} 칸을 채워 주세요.` : `거래처 관리에 ${esc(d.party)}이(가) 없습니다. 등록해 주세요.`} <a href="#/partners">거래처 관리</a></div>` : ''}
      <div class="quote-paper" data-docs>${show.bill ? bill() : ''}${show.sheet ? sheet() : ''}${show.bill || show.sheet ? '' : '<section class="card"><div class="empty">보여 줄 문서를 고르세요.</div></section>'}</div>
      ${linesCard()}${logCard()}`;
    bind();
  }

  /** 받는 곳: 고객사 문서는 고객사, 협력사 거래명세서는 돈을 주는 위 단계 업체 */
  const toName = () => d.to.map(x => x.name).join(', ');
  const vat = v => Math.round(v * 1.1);
  /** 거래명세서의 줄: 기타 정산에 도급비를 합침 (엑셀과 같음) */
  /** 거래명세서 보관비 줄의 비고: 센터 이름 (12-22 사용자) */
  const centers = () => [...new Set((d.details.storage || []).map(x => x.center).filter(Boolean))].join(', ');
  const billRows = () => {
    const g = k => d.groups.find(x => x.key === k);
    const list = ['install', 'parcel', 'return', 'transport', 'storage', 'handling', 'etc'].map(k => { const v = g(k).total + (k === 'etc' ? g('labor').total : 0); return [g(k).label, v, vat(v), k === 'storage' ? centers() : '']; });
    // 줄마다 반올림한 합계의 합이 맨 아래 합계와 같도록, 1원 차이는 금액이 가장 큰 줄에서 맞춤
    const big = list.reduce((a, x) => Math.abs(x[1]) > Math.abs(a[1]) ? x : a);
    big[2] += d.total - list.reduce((a, x) => a + x[2], 0);
    return list;
  };
  const amt = v => v ? won(v) : '-';
  function bill() {
    const f = d.from, rows = billRows();
    return `<article class="quote-doc sd-doc"><h1>거 래 명 세 서</h1>
      <table class="sd-t sd-from"><tbody><tr><th rowspan="3" class="sd-v">공<br>급<br>자</th><th>상호</th><td>${esc(f.name)}</td><th>대표</th><td>${esc(f.ceo_name || '')}</td></tr><tr><th>주소</th><td>${esc(f.address || '')}</td><th>등록번호</th><td>${esc(f.biz_no || '')}</td></tr><tr><th>업태</th><td>${esc(f.biz_type || '')}</td><th>종목</th><td>${esc(f.biz_item || '')}</td></tr></tbody></table>
      <div class="sd-two"><table class="sd-t"><tbody><tr><th>공급가액</th><td class="r">${won(d.supply)}</td></tr><tr><th>부가세액</th><td class="r">${won(d.vat)}</td></tr><tr><th>합계금액</th><td class="r"><b>${won(d.total)}</b></td></tr></tbody></table>
        <table class="sd-t"><tbody><tr><th>수신</th><td>${esc(toName())}</td></tr><tr><th>정산월</th><td>${ymText(d.ym)}</td></tr><tr><th>작성일</th><td>${esc(date)}</td></tr></tbody></table></div>
      <p>아래와 같이 청구합니다.</p>
      <table class="sd-t"><thead><tr><th>구분</th><th>단가</th><th>수량</th><th>공급가액</th><th>합계</th><th>비고</th></tr></thead><tbody>${rows.map(([l, v, sum, note]) => `<tr><td>${l}</td><td></td><td>1</td><td class="r">${amt(v)}</td><td class="r">${amt(sum)}</td><td>${esc(note)}</td></tr>`).join('')}
        <tr class="sd-sum"><td>합계</td><td></td><td></td><td class="r">${won(d.supply)}</td><td class="r">${won(d.total)}</td><td></td></tr></tbody></table></article>`;
  }
  const notes = () => d.lines.filter(l => l.note).map(l => `${l.item}: ${l.note}`);
  /** 정산서 왼쪽·오른쪽 표 (엑셀 배치) */
  const COLS = [['install', 'parcel', 'return'], ['transport', 'storage', 'handling', 'etc', 'labor']];
  /** 구분마다 [내역, 금액, 소계인지] */
  const groupRows = g => [...g.items.filter(i => i.amount || !['기타 추가비', '추가비', '기타'].includes(i.name)).map(i => [i.name, i.amount]), ['소계', g.subtotal, 1], ...(g.key === 'install' ? [['착불비', -d.cod], ['합계', g.total, 1]] : [])];
  function sheet() {
    const col = keys => `<table class="sd-t"><thead><tr><th>구분</th><th>내역</th><th>청구금액</th></tr></thead><tbody>${keys.map(k => { const g = d.groups.find(x => x.key === k), rows = groupRows(g); return rows.map(([n, v, sum], i) => `<tr${sum ? ' class="sd-sum"' : ''}>${i ? '' : `<th rowspan="${rows.length}">${g.label}</th>`}<td>${esc(n)}</td><td class="r">${amt(v)}</td></tr>`).join(''); }).join('')}</tbody></table>`;
    return `<article class="quote-doc sd-doc sd-sheet"><h1>대행 수수료 정산서</h1>
      <div class="sd-head"><span>● 고객사 : <b>${esc(d.customer_info.name)}</b></span><span>● 정산월 : <b>${ymText(d.ym)}</b></span><span>● 공급사 : <b>${esc(d.from.name)}</b></span></div>
      <div class="sd-cap"><b>□ 대행 수수료 내역</b><small>[단위 : 원, VAT 별도]</small></div>
      <div class="sd-two">${COLS.map(col).join('')}</div>
      <div class="sd-two sd-foot"><div><div class="sd-cap"><b>□ 요약</b></div><table class="sd-t"><tbody>${d.groups.map(g => `<tr><td>${g.label}</td><td class="r">${amt(g.total)}</td></tr>`).join('')}<tr class="sd-sum"><td>공급가액</td><td class="r">${won(d.supply)}</td></tr><tr><td>부가세</td><td class="r">${won(d.vat)}</td></tr><tr class="sd-sum"><td>총 합계</td><td class="r"><b>${won(d.total)}</b></td></tr></tbody></table></div>
        <div><div class="sd-cap"><b>□ 비고</b></div><div class="sd-note">${notes().map(esc).join('<br>')}</div></div></div></article>`;
  }

  function linesCard() {
    const edit = can('settle.edit');
    if (!edit && !d.lines.length) return '';
    return `<section class="card no-print"><div class="card-h"><h2>직접 추가한 항목</h2><span class="sub">정산에 없는 관리비, 패널티, 도급비 등을 넣습니다. 이 문서에만 들어갑니다</span></div>
      ${d.lines.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>구분</th><th>내역</th><th class="r">공급가액</th><th>비고</th>${edit ? '<th></th>' : ''}</tr></thead><tbody>${d.lines.map(l => `<tr><td>${esc(d.form[l.section]?.label || l.section)}</td><td>${esc(l.item)}</td><td class="r">${won(l.amount)}</td><td class="wrap">${esc(l.note || '')}</td>${edit ? `<td><button type="button" class="btn sm warn" data-del="${l.id}" aria-label="${esc(l.item)} 삭제">삭제</button></td>` : ''}</tr>`).join('')}</tbody></table></div>` : ''}
      ${edit ? `<form data-add class="card-b" style="display:flex;flex-flow:row wrap;gap:10px;align-items:flex-end"><label class="field">구분<select class="inp sm" name="section">${Object.entries(d.form).map(([k, f]) => `<option value="${k}"${k === 'etc' ? ' selected' : ''}>${f.label}</option>`).join('')}</select></label>
        <label class="field">내역<input class="inp sm" name="item" list="sd-items" maxlength="50" required><datalist id="sd-items"></datalist></label><label class="field">공급가액 (빼는 금액은 -)<input class="inp sm" name="amount" inputmode="text" required style="text-align:right"></label>
        <label class="field" style="flex:1 1 200px">비고 (정산서에 나감)<input class="inp sm" name="note" maxlength="200"></label><button class="btn primary">항목 추가</button></form>` : ''}</section>`;
  }
  const logCard = () => !d.logs.length ? '' : `<section class="card no-print"><div class="card-h"><h2>메일 작성 기록</h2><span class="sub">메일 파일을 만든 기록입니다. 실제 발송은 아웃룩의 보낸 편지함에서 확인하세요</span></div><div class="scroll-x"><table class="t"><thead><tr><th>일시</th><th>직원</th><th>받는 사람</th><th>첨부</th><th class="r">공급가액</th></tr></thead><tbody>
    ${d.logs.map(l => `<tr><td>${esc(l.created_at.slice(0, 16))}</td><td>${esc(l.user_name || '')}</td><td class="wrap">${esc(l.mail_to || '(비움)')}</td><td>${esc(l.files)}</td><td class="r">${won(l.supply)}${Number(l.supply) !== d.supply ? '<div class="sub o">지금과 다름</div>' : ''}</td></tr>`).join('')}</tbody></table></div></section>`;

  function bind() {
    page.querySelectorAll('[data-show]').forEach(c => { c.onchange = () => { show[c.dataset.show] = c.checked; draw(); }; });
    page.querySelector('[data-date]').onchange = e => { if (e.target.value) { date = e.target.value; draw(); } };
    const run = async (b, f) => { if (b.disabled) return; b.disabled = true; try { guardDocs(); await f(); } catch (e) { fail(e); } finally { b.disabled = false; } };
    const on = (q, f) => { const b = actions.querySelector(q); b.onclick = () => run(b, f); };
    on('[data-pdf]', async () => download(await pdfBlob(), `${base()}.pdf`));
    on('[data-xlsx]', () => download(xlsxBlob(), `${base()}.xlsx`));
    on('[data-print]', print);
    on('[data-mail]', mail);
    page.querySelectorAll('[data-del]').forEach(b => { b.onclick = async () => {
      if (!confirm('이 항목을 삭제할까요?')) return;
      try { await api(`/settlement-docs/lines/${b.dataset.del}`, { method: 'DELETE' }); await load(); } catch (e) { fail(e); }
    }; });
    const f = page.querySelector('[data-add]');
    if (!f) return;
    const items = () => { page.querySelector('#sd-items').innerHTML = d.form[f.section.value].items.map(n => `<option value="${esc(n)}">`).join(''); };
    items(); f.section.onchange = items;
    f.onsubmit = async e => {
      e.preventDefault();
      const b = f.querySelector('button'); b.disabled = true;
      try { await api('/settlement-docs/lines', { method: 'POST', body: { ...key, section: f.section.value, item: f.item.value, amount: f.amount.value, note: f.note.value } }); await load(); toast('항목을 추가했습니다.'); }
      catch (err) { b.disabled = false; toast(errText(err), true); }
    };
  }

  function print() {
    const old = document.title;
    document.title = base(); // PDF 로 저장할 때 파일 이름
    document.body.classList.add('print-quote');
    window.addEventListener('afterprint', () => { document.title = old; document.body.classList.remove('print-quote'); }, { once: true });
    window.print();
  }
  /** 미리보기 그대로 A4 PDF. 문서마다 새 쪽 */
  async function pdfBlob() {
    const html2pdf = await loadHtml2pdf(), box = page.querySelector('[data-docs]'), docs = [...box.querySelectorAll('.quote-doc')];
    docs.forEach(x => x.classList.add('pdf-out')); box.classList.add('sd-pdf');
    try {
      return await html2pdf().set({ margin: [10, 10, 12, 10], image: { type: 'jpeg', quality: 0.96 }, html2canvas: { scale: 2, backgroundColor: '#ffffff', useCORS: true }, jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }, pagebreak: { mode: ['css', 'legacy'], avoid: ['tr'] } }).from(box).outputPdf('blob');
    } finally { docs.forEach(x => x.classList.remove('pdf-out')); box.classList.remove('sd-pdf'); }
  }

  /* 엑셀: 거래명세서 · 정산서 · 항목별 세부 내역 시트 (사용자 엑셀이 보내는 파일과 같은 순서) */
  const h = v => ({ v, s: 'head' }), t = v => ({ v: v ?? '', s: 'cell' }), n = v => ({ v: v ?? '', s: 'num' });
  function billSheet() {
    const f = d.from, rows = [[null, { v: '거 래 명 세 서', s: 'title' }, ...Array(5).fill({ v: '', s: 'title' })], []], merges = ['B1:G1'];
    for (const [a, b, c, e] of [['상호', f.name, '대표', f.ceo_name], ['주소', f.address, '등록번호', f.biz_no], ['업태', f.biz_type, '종목', f.biz_item]]) { rows.push([null, h(a), t(b), t(), h(c), t(e), t()]); const r = rows.length; merges.push(`C${r}:D${r}`, `F${r}:G${r}`); }
    rows.push([]);
    for (const [a, b, c, e] of [['공급가액', d.supply, '수신', toName()], ['부가세액', d.vat, '정산월', ymText(d.ym)], ['합계금액', d.total, '작성일', date]]) { rows.push([null, h(a), n(b), t(), h(c), t(e), t()]); const r = rows.length; merges.push(`C${r}:D${r}`, `F${r}:G${r}`); }
    rows.push([], [null, '아래와 같이 청구합니다.'], [], [null, ...['구분', '단가', '수량', '공급가액', '합계', '비고'].map(h)]);
    merges.push(`B${rows.length - 2}:G${rows.length - 2}`);
    for (const [l, v, sum, note] of billRows()) rows.push([null, t(l), t(), n(1), n(v), n(sum), t(note)]);
    rows.push([null, h('합계'), t(), t(), n(d.supply), n(d.total), t()]);
    return { sheet: '거래명세서', rows, merges, widths: [3, 14, 18, 12, 16, 18, 18], heights: { 1: 36 } };
  }
  function sheetSheet() {
    const rows = [[null, { v: '대행 수수료 정산서', s: 'title' }, ...Array(6).fill({ v: '', s: 'title' })], [], [null, { v: `● 고객사 : ${d.customer_info.name}`, s: 'bold' }, '', '', { v: `● 정산월 : ${ymText(d.ym)}`, s: 'bold' }, '', { v: `● 공급사 : ${d.from.name}`, s: 'bold' }], [], [null, { v: '□ 대행 수수료 내역', s: 'section' }, '', '', '', '', '', { v: '[단위 : 원, VAT 별도]', s: 'muted' }]];
    const merges = ['B1:H1', 'B3:D3', 'E3:F3', 'G3:H3', 'B5:D5'], top = rows.length + 1, put = (r, c, v) => { while (rows.length < r) rows.push([null]); const line = rows[r - 1]; while (line.length <= c) line.push(null); line[c] = v; };
    COLS.forEach((keys, side) => {
      const c = side ? 5 : 1; let r = top;
      ['구분', '내역', '청구금액'].forEach((x, i) => put(r, c + i, h(x)));
      for (const k of keys) {
        const g = d.groups.find(x => x.key === k), list = groupRows(g), from = r + 1;
        list.forEach(([name, v, sum], i) => { r++; put(r, c, h(i ? '' : g.label)); put(r, c + 1, sum ? h(name) : t(name)); put(r, c + 2, n(v)); });
        if (list.length > 1) merges.push(`${side ? 'F' : 'B'}${from}:${side ? 'F' : 'B'}${r}`);
      }
    });
    rows.push([], [null, { v: '□ 요약', s: 'section' }, '', '', '', { v: '□ 비고', s: 'section' }]);
    const at = rows.length;
    for (const [l, v, sum] of [...d.groups.map(g => [g.label, g.total]), ['공급가액', d.supply, 1], ['부가세', d.vat], ['총 합계', d.total, 1]]) { rows.push([null, sum ? h(l) : t(l), t(), n(v)]); merges.push(`B${rows.length}:C${rows.length}`); }
    notes().forEach((x, i) => { put(at + 1 + i, 5, x); merges.push(`F${at + 1 + i}:H${at + 1 + i}`); });
    return { sheet: '정산서', rows, merges, widths: [3, 14, 16, 16, 4, 14, 16, 16], heights: { 1: 36 } };
  }
  const DETAIL = {
    install: [['배송일', 'date'], ['고객명', 'recipient'], ['주소', 'address'], ['주문번호', 'order_no'], ['등록구분', 'order_type'], ['배송구분', 'status'], ['품목명', x => x.item || x.type], ['권역', 'region'], ['수량', x => x.qty ?? 1, 1], ['청구율', x => pct(x.rate)], ['설치비 단가', 'unit', 1], ['추가비', 'extra', 1], ['착불비', 'cod', 1], ['청구합계', 'amount', 1]],
    parcel: [['일자', 'date'], ['고객명', 'recipient'], ['주소', 'address'], ['운송장번호', 'order_no'], ['품목명', 'item'], ['세변합·운임타입', 'size'], ['수량', x => x.qty ?? 1, 1], ['단가', 'unit', 1], ['청구합계', 'amount', 1]],
    transport: [['상차일', 'date'], ['상차지', 'from'], ['하차지', 'to'], ['톤수', 'ton'], ['대수', x => x.qty ?? 1, 1], ['운반비', x => x.amount - (x.extra || 0), 1], ['추가비', 'extra', 1], ['청구합계', 'amount', 1]],
    storage: [['센터', 'center'], ['품목코드', 'item_code'], ['품목명', 'item'], ['재고', 'stock', 1], ['청구 수량(평·PLT)', x => String(x.charge_qty ?? x.qty ?? '')], ['청구단가', 'unit', 1], ['청구합계', 'amount', 1]],
    handling: [['일자', 'date'], ['품목명', 'item'], ['구분', 'kind'], ['적재기준', 'load'], ['사용기준', 'size'], ['수량', x => x.qty ?? 1, 1], ['단가', 'unit', 1], ['청구합계', 'amount', 1]],
    etc: [['일자', 'date'], ['항목', 'item'], ['수량', x => x.qty ?? 1, 1], ['청구금액', 'amount', 1]],
  };
  DETAIL.return = DETAIL.parcel;
  const detailSheets = () => Object.keys(d.form).filter(k => d.details[k]?.length).map(k => {
    const cols = DETAIL[k] || DETAIL.etc, list = d.details[k], at = cols.length;
    return { sheet: d.form[k].label, landscape: cols.length > 8, widths: [6, ...cols.map(([l]) => ({ 주소: 26, 품목명: 28, 주문번호: 20, 운송장번호: 18 }[l] || 13))],
      rows: [[{ v: `${d.form[k].label} 세부 내역`, s: 'section' }, '', '', ''], [], ['순번', ...cols.map(c => c[0])].map(h),
        ...list.map((x, i) => [n(i + 1), ...cols.map(([, f, num]) => { const v = typeof f === 'function' ? f(x) : x[f]; return num ? n(v == null ? '' : Number(v)) : t(v); })]),
        [h('합계'), ...Array(at - 1).fill(t()), n(list.reduce((a, x) => a + x.amount, 0))]], merges: ['A1:D1'] };
  });
  const xlsxBlob = () => makeStyledBook([...(show.bill ? [billSheet()] : []), ...(show.sheet ? [sheetSheet()] : []), ...detailSheets()]);

  /** 견적서와 같은 방식(12-22 사용자): 받는 사람·제목·본문·첨부가 든 메일 파일(.eml)을 내려받아 아웃룩에서 보냄 */
  function mail() {
    const what = [show.bill && '거래명세서', show.sheet && '정산서'].filter(Boolean).join('·');
    const subject = d.role === 'customer' ? `${ymText(d.ym)} ${d.customer} 물류비 정산 내역 송부의 건` : `${ymText(d.ym)} ${d.customer} 정산서 송부의 건`;
    const m = modal('메일 쓰기', `<div style="display:grid;gap:12px"><div><b>받는 사람</b> <span class="sub">${esc(d.mail_name)} 담당자</span>
        ${d.contacts.length ? d.contacts.map(c => `<label class="ck" style="display:flex;gap:8px;margin-top:6px"><input type="checkbox" data-to value="${esc(c.email)}"${Number(c.recv_email) ? ' checked' : ''}> ${esc([c.name, c.duty].filter(Boolean).join(' · ') || '담당자')} <span class="sub">${esc(c.email)}</span></label>`).join('') : `<div class="notice" style="margin-top:6px">거래처 관리에 ${esc(d.mail_name)} 담당자 이메일이 없습니다. 아래에 직접 적어도 됩니다.</div>`}</div>
      <label class="field">다른 이메일 (여러 개는 쉼표로)<input class="inp" data-more></label>
      <label class="field">제목<input class="inp" data-subject value="${esc(subject)}"></label>
      <label class="field">본문<textarea class="inp" data-text rows="12" style="height:auto">안녕하세요. ${esc(state.user.name)}입니다.\n\n${ymText(d.ym)} ${esc(d.customer)} ${what}를 첨부와 같이 보내 드립니다.\n\n- 정산월 : ${ymText(d.ym)}\n- 공급가액 : ${won(d.supply)}원 (VAT 별도)\n- 합계금액 : ${won(d.total)}원 (VAT 포함)\n\n확인하시고 문의 사항이 있으시면 회신 부탁드립니다.\n감사합니다.</textarea></label>
      <span class="sub">첨부할 파일을 고르면 메일 파일이 내려받아집니다. 열면 아웃룩에 새 메일이 열리고, [보내기]를 눌러야 나갑니다.</span></div>`,
    { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn" data-k="pdf">PDF</button><button type="button" class="btn" data-k="xlsx">엑셀</button><button type="button" class="btn primary" data-k="both">PDF + 엑셀</button>' });
    const $ = q => m.el.querySelector(q), all = m.el.querySelectorAll('[data-k]');
    all.forEach(b => { b.onclick = async () => {
      const more = $('[data-more]').value.split(/[,;\s]+/).filter(Boolean), bad = more.filter(x => !/^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/.test(x));
      if (bad.length) { toast(`이메일 주소를 확인해 주세요: ${bad.join(', ')}`, true); return; }
      const to = [...new Set([...[...m.el.querySelectorAll('[data-to]:checked')].map(x => x.value), ...more])];
      if (!to.length && !confirm('받는 사람이 없습니다. 아웃룩에서 직접 적을까요?')) return;
      all.forEach(x => { x.disabled = true; });
      try {
        const k = b.dataset.k, files = [];
        if (k !== 'xlsx') files.push({ name: `${base()}.pdf`, type: 'application/pdf', blob: await pdfBlob() });
        if (k !== 'pdf') files.push({ name: `${base()}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', blob: xlsxBlob() });
        download(await eml({ to, subject: $('[data-subject]').value.trim() || subject, text: $('[data-text]').value, files }), `${base()}_메일.eml`);
        await api('/settlement-docs/logs', { method: 'POST', body: { ...key, to, files: `${what} ${{ pdf: 'PDF', xlsx: '엑셀', both: 'PDF, 엑셀' }[k]}`, supply: d.supply } });
        m.close(); await load();
        toast('메일 파일을 내려받았습니다. 열면 아웃룩에 첨부된 새 메일이 열립니다.');
      } catch (e) { fail(e); all.forEach(x => { x.disabled = false; }); }
    }; });
  }
  await load();
}
