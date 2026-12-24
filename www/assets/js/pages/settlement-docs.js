// 정산관리 > 정산서 출력 (12-22 사용자: 출력물이 나오고 메일로 보낼 수 있게)
// 확정한 정산 → 고객사용(계약사 이름) 거래명세서·정산서, 협력사용 정산서. 양식은 사용자 엑셀의 "거래명세서"·"정산서" 시트
import { api, can, esc, fail, icon, modal, nameOptions, pad, state, toast, today, won } from '../core.js';
import { download, makeFormBook } from '../xlsx.js';
import { billSheet, detailSheets, forExcel, pages, settleSheet, stockSheet, withVat } from '../settlement-sheets.js';
import { bindSignature, signatureField } from '../signature.js';
import { eml } from './quotes.js';

const CATS = { install: '설치비', parcel: '택배비', return: '반품비', transport: '운송비', storage: '보관비', handling: '입출고비', etc: '기타 정산', labor: '도급비' };

const thisMonth = () => today().slice(0, 7);
const lastMonth = () => { const x = new Date(); x.setDate(0); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; };
const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
const errText = e => Object.values(e.fields || {}).join(' ') || e.message;
const LEVEL = l => l === 0 ? '계약사' : `${l}차 협력사`;
const link = (ym, d) => `#/settlement-docs/${ym}/${d.role}/${encodeURIComponent(d.customer)}/${encodeURIComponent(d.party)}`;
let ym = '';

export async function render(page, actions, rest) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">정산서 출력을 보려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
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
  /** 카테고리별 금액 표 (12-22 사용자). 칸이 많아 그 달에 금액이 없는 카테고리는 빼고 아래에 이름만 적음 */
  function table() {
    const cats = Object.keys(CATS).filter(k => r.items.some(d => d.groups[k])), none = Object.keys(CATS).filter(k => !cats.includes(k));
    const cell = v => `<td class="r">${v ? won(v) : '<span class="sub">—</span>'}</td>`;
    // 고객사 청구와 단계별 지급은 서로 겹치는 돈이라 단계마다 따로 더함
    const sums = new Map();
    for (const d of r.items) {
      const name = d.role === 'customer' ? '고객사 청구' : d.levels.map(LEVEL).join(', ') || '직접 만든 협력사 정산', t = sums.get(name) || { n: 0, order: d.role === 'customer' ? -1 : d.levels[0] ?? 9, groups: {}, supply: 0, vat: 0, total: 0 };
      t.n++; cats.forEach(k => { t.groups[k] = (t.groups[k] || 0) + d.groups[k]; }); ['supply', 'vat', 'total'].forEach(k => { t[k] += d[k]; });
      sums.set(name, t);
    }
    return `<section class="card"><div class="scroll-x"><table class="t sd-list"><thead><tr><th>순번</th><th>고객사 / 공급자</th>${cats.map(k => `<th class="r">${CATS[k]}</th>`).join('')}<th class="r">공급가액</th><th class="r">부가세</th><th class="r">합계</th><th>메일 작성</th></tr></thead><tbody>
      ${r.items.map((d, i) => `<tr class="click" data-i="${i}" tabindex="0"><td>${i + 1}</td><td><span class="stack"><b>${esc(d.customer)}</b><span class="sub">${esc(d.party)} · ${esc(d.levels.map(LEVEL).join(', ') || '직접 만듦')}</span>${d.role === 'customer' ? '<span class="pill navy">거래명세서·정산서</span>' : '<span class="pill">협력사 거래명세서·정산서</span>'}</span></td>${cats.map(k => cell(d.groups[k])).join('')}
        <td class="r">${won(d.supply)}${d.unknown ? `<div class="sub o">금액 모르는 ${won(d.unknown)}건 제외</div>` : ''}</td><td class="r">${won(d.vat)}</td><td class="r"><b>${won(d.total)}</b></td><td>${d.mailed_at ? `${esc(d.mailed_at.slice(5, 16))}${d.mail_changed ? '<div class="sub o">그 뒤 금액이 바뀜</div>' : ''}` : '<span class="sub">없음</span>'}</td></tr>`).join('')}</tbody>
      <tfoot>${[...sums].sort((x, y) => x[1].order - y[1].order).map(([name, t]) => `<tr><td></td><td><span class="stack"><b>${esc(name)} 합계</b><span class="sub">문서 ${t.n}건</span></span></td>${cats.map(k => cell(t.groups[k])).join('')}<td class="r">${won(t.supply)}</td><td class="r">${won(t.vat)}</td><td class="r"><b>${won(t.total)}</b></td><td></td></tr>`).join('')}</tfoot></table></div>
      ${none.length ? `<div class="sub" style="padding:10px 20px 14px">${ymText(ym)}에 금액이 없는 카테고리: ${none.map(k => CATS[k]).join(', ')}</div>` : ''}</section>`;
  }
  function draw() {
    const missing = Object.entries(r.missing);
    page.innerHTML = `${r.drafts.length ? `<div class="notice">확정하지 않은 정산 ${r.drafts.length}건은 금액에 들어 있지 않습니다: ${r.drafts.map(d => `<a href="#/partner-settlements/${d.id}">${esc(d.customer_list)}${d.category ? ` ${esc(CATS[d.category])}` : ''}</a>`).join(', ')}. 정산 검증에서 확정하면 들어갑니다.</div>` : ''}
      ${missing.length ? `<div class="notice">고객사에 청구할 금액을 알 수 없는 주문이 있어 고객사 문서에서 빠졌습니다: ${missing.map(([c, n]) => `${esc(c)} ${won(n)}건`).join(', ')}. 문서를 열어 [항목 추가]로 넣어 주세요.</div>` : ''}
      ${r.items.length ? table()
      : `<section class="card"><div class="empty">${ymText(ym)}에 확정한 정산이 없습니다. 정산 검증에서 정산을 확정하면 여기에 문서가 생깁니다.</div></section>`}`;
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
  let d, date = today(), show = { bill: true, sheet: true, detail: true, stock: true }; // 처음부터 모두 선택 (12-22 사용자)
  const load = async () => { d = await api('/settlement-docs/view', { query: key }); draw(); };
  /** 파일 이름 뒤의 정산 종류 (12-23 사용자): 같은 회사를 약칭별로 따로 뽑으면 상호명이 같아 파일 이름이 겹침 */
  const kinds = () => { const list = d.groups.filter(g => g.items.some(x => x.amount)).map(g => g.label); return list.length ? `_${list.length > 3 ? `${list[0]} 외 ${list.length - 1}` : list.join('·')}` : ''; };
  // 밖으로 나가는 문서·메일·파일 이름은 상호명 (12-23 사용자: 약칭은 내부에서만)
  const base = () => `${d.from.name}_${ymText(d.ym)} ${d.customer_info.name} ${d.role === 'customer' ? '물류비 정산 내역' : '정산서'}${kinds()}`.replace(/[\\/:*?"<>|]/g, ' ');
  const guardDocs = () => { if (!sheets().length) throw new Error('내보낼 문서를 하나 이상 고르세요.'); };

  function draw() {
    actions.innerHTML = `<a class="btn" href="#/settlement-docs/${d.ym}" style="text-decoration:none">목록</a><button type="button" class="btn" data-xlsx>${icon.down}엑셀</button><button type="button" class="btn" data-print>인쇄</button><button type="button" class="btn primary" data-mail>메일 쓰기</button>`;
    const info = [['사업자번호', 'biz_no'], ['대표자명', 'ceo_name'], ['주소', 'address'], ['업태', 'biz_type'], ['종목', 'biz_item']].filter(([, k]) => !d.from[k]).map(x => x[0]);
    page.innerHTML = `<section class="card no-print"><div class="card-h" style="border-bottom:0"><h2>${esc(d.customer)} · ${ymText(d.ym)}</h2><span class="sub">${d.customer_info.name !== d.customer ? `문서에 적히는 상호명 ${esc(d.customer_info.name)} · ` : ''}공급자 ${esc(d.party)}${d.sources.length ? ` · 정산 ${d.sources.map(s => `<a href="#/partner-settlements/${s.id}">${esc(CATS[s.category] || s.file_name || '열기')}</a>`).join(', ')}` : ''}</span></div>
      <div style="padding:0 20px 16px;display:flex;flex-wrap:wrap;gap:16px;align-items:center"><label class="ck"><input type="checkbox" data-show="bill"${show.bill ? ' checked' : ''}> 거래명세서</label><label class="ck"><input type="checkbox" data-show="sheet"${show.sheet ? ' checked' : ''}> 정산서</label><label class="ck"><input type="checkbox" data-show="detail"${show.detail ? ' checked' : ''}> 세부 정산서${details().length ? ` (${esc(details().map(x => x.sheet).join(', '))})` : ''}</label><label class="ck"><input type="checkbox" data-show="stock"${show.stock && d.stock.items.length ? ' checked' : ''}${d.stock.items.length ? '' : ' disabled'}> 재고확인증${d.stock.items.length ? '' : ' <span class="sub">(재고 수량이 있는 보관비가 없음)</span>'}</label><label class="ck">작성일 <input class="inp sm" type="date" data-date value="${date}" style="width:auto"></label><span class="sub">고른 문서가 엑셀·인쇄에 들어갑니다</span></div></section>
      ${d.unknown || d.missing ? `<div class="notice no-print">${[d.unknown && `계약에서 이 공급자의 금액을 알 수 없는 주문 ${won(d.unknown)}건이 빠졌습니다.`, d.missing && `계약 단가가 없어 고객사 금액을 알 수 없는 주문 ${won(d.missing)}건이 빠졌습니다.`].filter(Boolean).join(' ')} 아래 [항목 추가]로 넣거나 정산 검증에서 확정을 풀고 계약 단가를 이어 주세요.</div>` : ''}
      ${show.bill && (!d.from.id || info.length) ? `<div class="notice no-print">거래명세서의 공급자 칸이 비어 있습니다. ${d.from.id ? `거래처 관리에서 ${esc(d.party)}의 ${info.join(', ')} 칸을 채워 주세요.` : `거래처 관리에 ${esc(d.party)}이(가) 없습니다. 등록해 주세요.`} <a href="#/partners">거래처 관리</a></div>` : ''}
      ${d.customer_info.id ? '' : `<div class="notice no-print">거래처 관리에 ${esc(d.customer)}이(가) 없어 문서에 상호명 대신 이 이름이 나갑니다. <a href="#/partners">거래처 관리</a></div>`}
      ${show.stock && d.stock.excluded ? `<div class="notice no-print">정산에서 제외한 재고 ${won(d.stock.excluded)}건은 재고확인증에 들어 있지 않습니다.</div>` : ''}
      ${linesCard()}
      <div class="sf-view" data-docs>${paperHtml(2)}</div>
      ${logCard()}`;
    bind();
  }

  /** 받는 곳: 고객사 문서는 고객사, 협력사 거래명세서는 돈을 주는 위 단계 업체 */
  const toName = () => d.to.map(x => x.name).join(', ');
  /** 거래명세서의 줄: 기타 정산에 도급비를 합침 (엑셀과 같음) */
  /** 거래명세서 보관비 줄의 비고: 센터 이름 (12-22 사용자) */
  const centers = () => [...new Set((d.details.storage || []).map(x => x.center).filter(Boolean))].join(', ');
  const billRows = () => {
    const g = k => d.groups.find(x => x.key === k);
    const list = ['install', 'parcel', 'return', 'transport', 'storage', 'handling', 'etc'].map(k => { const v = g(k).total + (k === 'etc' ? g('labor').total : 0); return [g(k).label, v, withVat(v), k === 'storage' ? centers() : '']; });
    // 줄마다 반올림한 합계의 합이 맨 아래 합계와 같도록, 1원 차이는 금액이 가장 큰 줄에서 맞춤
    const big = list.reduce((a, x) => Math.abs(x[1]) > Math.abs(a[1]) ? x : a);
    big[2] += d.total - list.reduce((a, x) => a + x[2], 0);
    return list;
  };
  /** 화면·인쇄·엑셀이 함께 쓰는 시트 목록 */
  const sheets = () => [
    ...(show.bill ? [billSheet({ from: d.from, to: toName(), ym: d.ym, date, supply: d.supply, vat: d.vat, total: d.total, rows: billRows(), linked: show.sheet })] : []),
    ...(show.sheet ? [settleSheet({ customer: d.customer_info.name, from: d.from.name, ym: d.ym, groups: d.groups, cod: d.cod, supply: d.supply, vat: d.vat, total: d.total, notes: notes() })] : []),
    ...(show.detail ? details() : []),
    ...(show.stock && d.stock.items.length ? [stockSheet({ from: d.from, ym: d.ym, items: d.stock.items })] : []),
  ];
  /** 카테고리별 세부 정산서. 직접 추가한 항목도 넣어 정산서의 소계와 맞음 */
  function details() {
    return Object.keys(d.form).flatMap(k => {
      const list = [...(d.details[k] || []), ...d.lines.filter(l => l.section === k).map(l => ({ manual: 1, form: l.item, item: l.item, note: l.note, amount: l.amount, items: { [l.item]: l.amount } }))];
      return list.length ? detailSheets(k, k === 'etc' ? '기타청구' : d.form[k].label, list) : [];
    });
  }
  /** limit = 시트마다 보일 쪽 수 */
  const paperHtml = limit => sheets().map(sh => {
    const list = pages(sh, limit);
    return (sh.source ? `<div class="sub sf-more no-print"><b>${esc(sh.sheet)}</b> · 원래 시트: ${esc(sh.source)} (화면에만 보입니다)</div>` : '')
      + list.map(p => `<div class="sf-page${p.landscape ? ' land' : ''}"><div style="zoom:${p.scale.toFixed(4)}">${p.html}</div></div>`).join('')
      + (list.total > list.length ? `<div class="sub sf-more no-print">${esc(sh.sheet)} ${won(list.total)}쪽 가운데 ${list.length}쪽만 보입니다. 엑셀·인쇄에는 모두 들어갑니다.</div>` : '');
  }).join('') || '<section class="card no-print"><div class="empty">보여 줄 문서를 고르세요.</div></section>';
  /** 정산서 비고: 보관 센터(12-22 사용자)와 직접 추가한 항목의 비고 */
  const notes = () => {
    const by = {};
    for (const x of d.details.storage || []) if (x.center) by[x.center] = (by[x.center] || 0) + x.amount;
    const list = Object.entries(by);
    return [...list.map(([c, v]) => list.length > 1 ? `보관료 ${c}: ${won(v)}원` : `보관 센터: ${c}`), ...d.lines.filter(l => l.note).map(l => `${l.item}: ${l.note}`)];
  };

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
    const old = document.title, box = page.querySelector('[data-docs]');
    box.innerHTML = paperHtml(Infinity);
    document.title = base(); // 인쇄 창에서 파일로 저장할 때 이름
    document.body.classList.add('print-quote');
    window.addEventListener('afterprint', () => { document.title = old; document.body.classList.remove('print-quote'); box.innerHTML = paperHtml(2); }, { once: true });
    window.print();
  }
  const xlsxBlob = () => makeFormBook(sheets().map(forExcel));

  /** 견적서와 같은 방식(12-22 사용자): 받는 사람·제목·본문·첨부가 든 메일 파일(.eml)을 내려받아 아웃룩에서 보냄 */
  function mail() {
    const what = [show.bill && '거래명세서', show.sheet && '정산서', show.detail && details().length && '세부 정산서', show.stock && d.stock.items.length && '재고확인증'].filter(Boolean).join('·');
    const subject = d.role === 'customer' ? `${ymText(d.ym)} ${d.customer_info.name} 물류비 정산 내역 송부의 건` : `${ymText(d.ym)} ${d.customer_info.name} 정산서 송부의 건`;
    const m = modal('메일 쓰기', `<div style="display:grid;gap:12px"><div><b>받는 사람</b> <span class="sub">${esc(d.mail_name)} 담당자</span>
        ${d.contacts.length ? d.contacts.map(c => `<label class="ck" style="display:flex;gap:8px;margin-top:6px"><input type="checkbox" data-to value="${esc(c.email)}"${Number(c.recv_email) ? ' checked' : ''}> ${esc([c.name, c.duty].filter(Boolean).join(' · ') || '담당자')} <span class="sub">${esc(c.email)}</span></label>`).join('') : `<div class="notice" style="margin-top:6px">거래처 관리에 ${esc(d.mail_name)} 담당자 이메일이 없습니다. 아래에 직접 적어도 됩니다.</div>`}</div>
      <label class="field">다른 이메일 (여러 개는 쉼표로)<input class="inp" data-more></label>
      <label class="field">제목<input class="inp" data-subject value="${esc(subject)}"></label>
      <label class="field">본문<textarea class="inp" data-text rows="12" style="height:auto">안녕하세요. ${esc(state.user.name)}입니다.\n\n${ymText(d.ym)} ${esc(d.customer_info.name)} ${what}를 첨부와 같이 보내 드립니다.\n\n- 정산월 : ${ymText(d.ym)}\n- 공급가액 : ${won(d.supply)}원 (VAT 별도)\n- 합계금액 : ${won(d.total)}원 (VAT 포함)\n\n확인하시고 문의 사항이 있으시면 회신 부탁드립니다.\n감사합니다.</textarea></label>
      ${signatureField}
      <span class="sub">[메일 만들기]를 누르면 엑셀이 첨부된 메일 파일이 내려받아집니다. 열면 아웃룩에 새 메일이 열리고, [보내기]를 눌러야 나갑니다.</span></div>`,
    { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>메일 만들기</button>' });
    const signed = bindSignature(m.el);
    const $ = q => m.el.querySelector(q), ok = $('[data-ok]');
    ok.onclick = async () => {
      const more = $('[data-more]').value.split(/[,;\s]+/).filter(Boolean), bad = more.filter(x => !/^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/.test(x));
      if (bad.length) { toast(`이메일 주소를 확인해 주세요: ${bad.join(', ')}`, true); return; }
      const to = [...new Set([...[...m.el.querySelectorAll('[data-to]:checked')].map(x => x.value), ...more])];
      if (!to.length && !confirm('받는 사람이 없습니다. 아웃룩에서 직접 적을까요?')) return;
      ok.disabled = true;
      try {
        // 거래명세서·정산서는 엑셀만 첨부, PDF 는 쓰지 않음 (12-22 사용자 "안써", "필요없어")
        const files = [{ name: `${base()}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', blob: xlsxBlob() }];
        download(await eml({ to, subject: $('[data-subject]').value.trim() || subject, text: await signed($('[data-text]').value), files }), `${base()}_메일.eml`);
        await api('/settlement-docs/logs', { method: 'POST', body: { ...key, to, files: `${what} 엑셀`, supply: d.supply } });
        m.close(); await load();
        toast('메일 파일을 내려받았습니다. 열면 아웃룩에 첨부된 새 메일이 열립니다.');
      } catch (e) { fail(e); ok.disabled = false; }
    };
  }
  await load();
}
