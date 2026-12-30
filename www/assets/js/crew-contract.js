// 설치팀 전자계약 (12-30 사용자): 팀 정보 창에서 계약서를 만들어 링크로 보내고, 상대가 휴대폰에서 서명한 계약서를 봄
import { api, bindBizNo, bindPhone, bizNo, esc, fail, formData, modal, phoneNo, showErrors, toast, today } from './core.js';
import { openOnClick, searchAddress } from './address.js';
import { copyText, shareKakao } from './share.js';
import { contractPdf } from './contract-pdf.js';
import { loadHtml2pdf } from './pages/quotes.js';
import { download } from './xlsx.js';

export const STATE = { none: '미발송', sent: '발송', signed: '완료' };
/** 설치팀 정보 표의 계약 여부 칸 */
export const contractPill = t => `<span class="pill ${{ none: '', sent: t.contract_late ? 'orange' : 'navy', signed: 'green' }[t.contract]}">${STATE[t.contract]}</span>${t.contract_late ? '<div class="sub" style="color:var(--orange)">기한 지남</div>' : ''}`;
const at = s => s ? s.slice(0, 16) : '';
const fileName = r => `용역계약서_${r.name}_${r.on}.pdf`.replace(/[\\/:*?"<>|]/g, ' ');

/** 팀 정보 창의 전자계약 칸. 만들기·보내기는 바로 저장됨. changed = 표를 다시 읽어야 함 */
export function contractBox(box, t) {
  const me = { changed: false };
  let r = null;
  const url = `/crew/teams/${t.id}/contracts`;
  const put = x => { r = { ...r, ...x }; draw(); };
  const line = c => {
    const pill = c.status === 'void' ? '<span class="pill">무효</span>' : c.status === 'signed' ? '<span class="pill green">완료</span>' : c.locked ? '<span class="pill orange">본인 확인 잠김</span>' : c.late ? '<span class="pill orange">기한 지남</span>' : c.sent_at ? '<span class="pill navy">발송</span>' : '<span class="pill">미발송</span>';
    const info = c.outside ? [`계약일 ${c.on}`, c.note || '다른 곳에서 받은 계약'] : [c.no, `계약일 ${c.on}`, c.sent_at && `발송 ${at(c.sent_at)}`, c.status === 'open' && c.opened_at && `열어 봄 ${at(c.opened_at)}`, c.signed_at && `서명 ${at(c.signed_at)}`, c.status === 'open' && `${at(c.expires_at).slice(0, 10)}까지 서명 가능`];
    const tk = c.talk, talk = !tk || c.status === 'void' ? '' : `<div class="sub" style="flex:1 1 100%;${tk.state === 'ok' ? '' : 'color:var(--orange)'}">${tk.kind === 'ask' ? '서명 요청' : '서명 완료'} 카톡 ${esc(at(tk.at))} · ${tk.state === 'ok' ? '보냄' : tk.state === 'fail' ? esc(tk.why) : '보냈는지 확인하지 못했습니다'}</div>`;
    if (c.status === 'void') info.push(`무효: ${c.void_reason}`);
    const live = c.status === 'open' && !c.late && !c.locked;
    return `<div class="row" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:10px 12px;border-top:1px solid var(--line)" data-c="${c.id}">${pill}<span class="sub" style="flex:1 1 calc(100% - 110px);min-width:200px">${info.filter(Boolean).map(esc).join(' · ')}</span>
      ${live ? `<button type="button" class="btn sm kakao" data-do="${r.talk ? 'talk' : 'kakao'}">카톡 보내기</button><button type="button" class="btn sm" data-do="copy">링크 복사</button>` : ''}${c.status === 'open' && !live ? '<button type="button" class="btn sm primary" data-do="renew">새 링크 만들기</button>' : ''}
      ${c.outside ? '' : `<button type="button" class="btn sm" data-do="view">${c.status === 'signed' ? '서명본 보기' : '계약서 보기'}</button>`}${c.status === 'signed' && r.talk && tk?.kind === 'done' && tk.state !== 'ok' ? '<button type="button" class="btn sm kakao" data-do="talk">완료 카톡 다시 보내기</button>' : ''}${c.status === 'void' ? '' : '<button type="button" class="btn sm" data-do="void">무효</button>'}${talk}</div>`;
  };
  function draw() {
    if (!box.isConnected) return;
    const now = r.items.filter(c => c.status !== 'void'), old = r.items.filter(c => c.status === 'void');
    box.innerHTML = `<div class="box"><div class="bh"><span style="flex:1">전자계약</span><button type="button" class="btn sm" data-form>계약서 양식</button><button type="button" class="btn sm" data-talk>카톡 설정</button><button type="button" class="btn sm" data-out>이미 받은 계약 표시</button><button type="button" class="btn sm primary" data-new>계약서 만들기</button></div>
      ${now.map(line).join('') || '<div class="sub" style="padding:12px">아직 만든 계약서가 없습니다.</div>'}${old.length ? `<details><summary class="sub" style="padding:10px 12px;cursor:pointer">무효로 한 계약 ${old.length}건</summary>${old.map(line).join('')}</details>` : ''}</div>`;
    box.querySelector('[data-form]').onclick = () => editForm(() => { r.ready = true; });
    box.querySelector('[data-talk]').onclick = () => editTalk(x => put(x));
    box.querySelector('[data-new]').onclick = () => r.ready ? create() : editForm(() => { r.ready = true; create(); });
    box.querySelector('[data-out]').onclick = outside;
    box.querySelectorAll('[data-do]').forEach(b => { b.onclick = async () => { b.disabled = true; try { await act(b.dataset.do, r.items.find(c => c.id === Number(b.closest('[data-c]').dataset.c))); } catch (e) { fail(e); } b.disabled = false; }; });
  }
  const change = async (c, body) => { put(await api(`/crew/contracts/${c.id}`, { method: 'POST', body })); me.changed = true; };
  async function act(what, c) {
    if (what === 'view') return viewContract(c.id);
    if (what === 'renew') { await change(c, { do: 'renew' }); toast('새 링크를 만들었습니다. 앞 링크는 열리지 않습니다.'); return; }
    if (what === 'void') {
      const reason = prompt(c.status === 'signed' ? '서명까지 끝난 계약입니다. 무효로 하는 까닭을 적어 주세요. 기록은 지워지지 않습니다.' : '무효로 하면 보낸 링크가 열리지 않습니다. 까닭을 적어 주세요.');
      if (reason?.trim()) await change(c, { do: 'void', reason });
      return;
    }
    if (what === 'talk') {
      const again = c.status === 'open' && c.talk && c.talk.state !== 'fail';
      if (!confirm(`${t.name} 대표자 휴대폰(뒤 4자리 ${c.tail || '없음'})으로 ${c.status === 'signed' ? '서명 완료' : '서명 요청'} 카톡을 보냅니다.${again ? ' 이미 한 번 보낸 계약입니다.' : ''} 보낼까요?`)) return;
      const x = await api(`/crew/contracts/${c.id}`, { method: 'POST', body: { do: 'talk' } });
      me.changed = true; put({ items: x.items }); toast(x.sent.message, !x.sent.ok);
      return;
    }
    const text = `[용역계약서 서명 요청]\n${t.full_name || t.name} 대표님, 계약서를 읽고 서명해 주세요.\n서명 기한: ${at(c.expires_at).slice(0, 10)}`;
    if (what === 'copy') { await copyText(`${text}\n${c.url}`); toast('안내 문구와 링크를 복사했습니다. 카톡이나 문자에 붙여 넣으세요.'); }
    else if (!await shareKakao(text, c.url, '계약서 열기')) return;
    if (!c.sent_at) await change(c, { do: 'sent' });
  }
  function create() {
    const v = r.defaults, open = r.items.some(c => c.status === 'open');
    const m = modal(`${t.name} 계약서 만들기`, `<form class="grid g2" novalidate>
        <label class="field">상호<input class="inp" name="name" maxlength="100" autocomplete="off" value="${esc(v.name || '')}"></label>
        <label class="field">사업자등록번호<input class="inp" name="biz_no" inputmode="numeric" autocomplete="off" value="${esc(bizNo(v.biz_no) || '')}"><span class="sub">없으면 비워 두세요</span></label>
        <label class="field">대표자 성명 (서명할 사람)<input class="inp" name="ceo" maxlength="50" autocomplete="off" value="${esc(v.ceo || '')}"></label>
        <label class="field">대표자 생년월일<input class="inp" type="date" name="birth_on" min="1900-01-01" max="${today()}" value="${esc(v.birth_on || '')}"><span class="sub">서명 전 본인 확인에 씁니다. 계약서에는 나오지 않습니다</span></label>
        <label class="field">서명할 사람 휴대폰번호<input class="inp" name="phone" inputmode="tel" autocomplete="off" maxlength="13" value="${esc(/^01/.test(String(v.phone || '').replace(/\D/g, '')) ? phoneNo(v.phone) : '')}"><span class="sub">본인 확인과 카톡 보내기에 씁니다. 전체 번호는 암호로 저장했다가 서명이 끝나면 지웁니다</span></label>
        <div class="field" style="grid-column:1/-1"><span>설치팀 사업장 주소</span><div style="display:flex;gap:6px"><input class="inp" name="address" aria-label="설치팀 사업장 주소" maxlength="200" autocomplete="off" value="${esc(v.address || '')}" style="flex:1"><button type="button" class="btn" data-addr>주소 찾기</button></div><span class="sub">${v.address ? '거래처에 등록된 주소입니다' : v.keep ? '거래처에 등록된 주소가 없습니다. 여기 적으면 거래처에도 저장되어 다음부터 저절로 나옵니다' : '거래처에 등록된 주소가 없습니다'}</span></div>
        <label class="field">계약일<input class="inp" type="date" name="on" value="${today()}"></label></form>
        <div class="notice navy" style="margin-top:12px"><span>상대방은 링크를 열어 <b>생년월일과 휴대폰번호 뒤 4자리</b>를 맞혀야 계약서를 볼 수 있습니다. 서명 기한은 ${r.days}일입니다.</span></div>
        ${open ? '<div class="notice" style="margin-top:8px"><span>서명 전인 계약서가 있습니다. 새로 만들면 앞 계약서는 무효가 되고 링크가 막힙니다.</span></div>' : ''}`,
    { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn" data-see>미리 보기</button><button type="button" class="btn primary" data-ok>만들기</button>' });
    const f = m.el.querySelector('form'), ok = m.el.querySelector('[data-ok]');
    bindBizNo(f.biz_no); bindPhone(f.phone);
    const find = m.el.querySelector('[data-addr]');
    openOnClick(f.address, find);
    find.onclick = async () => { try { const x = await searchAddress(); f.address.focus(); if (x) f.address.value = x.address; } catch (e) { fail(e); } };
    m.el.querySelector('[data-see]').onclick = async () => { try { showDoc('계약서 미리 보기', (await api(url, { method: 'POST', body: { ...formData(f), preview: 1 } })).html); } catch (e) { showErrors(f, e); } };
    const go = async () => {
      if (ok.disabled) return;
      ok.disabled = true;
      try { const x = await api(url, { method: 'POST', body: formData(f) }); me.changed = true; m.close(); put(x); toast('계약서를 만들었습니다. 아직 보내지 않았습니다. [카톡 보내기]나 [링크 복사]로 보내 주세요.'); } catch (e) { ok.disabled = false; showErrors(f, e); }
    };
    ok.onclick = go; f.onsubmit = e => { e.preventDefault(); go(); };
  }
  function outside() {
    const m = modal('이미 받은 계약 표시', `<form class="grid" novalidate><p class="sub" style="margin:0">글로싸인이나 종이로 이미 계약한 팀을 "완료"로 표시합니다. 계약서 파일은 저장하지 않습니다.${r.items.some(c => c.status === 'open') ? ' 서명 전인 전자계약은 무효가 됩니다.' : ''}</p>
      <label class="field">계약일<input class="inp" type="date" name="on" value="${esc(r.defaults.on)}"></label><label class="field">메모<input class="inp" name="note" maxlength="200" autocomplete="off" placeholder="예: 글로싸인"></label></form>`,
    { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>완료로 표시</button>' });
    const f = m.el.querySelector('form'), go = async () => { try { const x = await api(`${url}/outside`, { method: 'POST', body: formData(f) }); me.changed = true; m.close(); put(x); } catch (e) { showErrors(f, e); } };
    m.el.querySelector('[data-ok]').onclick = go; f.onsubmit = e => { e.preventDefault(); go(); };
  }
  box.innerHTML = '<div class="sub">전자계약을 불러오는 중…</div>';
  api(url).then(put).catch(e => { box.innerHTML = `<div class="sub">전자계약: ${esc(e.message)}</div>`; });
  return me;
}

function showDoc(title, html, note = '', footer = '') {
  const m = modal(title, `${note}<div style="max-width:800px;margin:0 auto;padding:28px;border:1px solid var(--line);background:#fff" data-doc>${html}</div>`, { wide: true, footer: `<button type="button" class="btn" data-close>닫기</button>${footer}` });
  m.el.querySelectorAll('[data-doc] input').forEach(x => { x.disabled = true; });
  return m;
}

async function viewContract(id) {
  const r = await api(`/crew/contracts/${id}`);
  const note = r.same ? (r.signed_at ? '<div class="notice navy" style="margin-bottom:12px"><span>저장된 지문과 같습니다. 서명한 뒤 바뀐 내용이 없습니다.</span></div>' : '')
    : '<div class="notice" style="margin-bottom:12px"><span><b>저장된 지문과 다릅니다.</b> 계약서나 서명 기록이 만든 뒤 바뀌었습니다. 상대방이 가진 PDF와 비교해 주세요.</span></div>';
  const m = showDoc(`${r.no} ${r.name}`, r.html, note, '<button type="button" class="btn primary" data-pdf>PDF 저장</button>'), b = m.el.querySelector('[data-pdf]');
  b.onclick = async () => {
    b.disabled = true;
    try { download(await contractPdf(r.html, await loadHtml2pdf(), (n, all) => { b.textContent = `만드는 중 ${n}/${all}`; }), fileName(r)); } catch (e) { fail(e); }
    b.disabled = false; b.textContent = 'PDF 저장';
  };
}

/** 도장 그림을 작은 PNG 로 */
async function toPng(file, max = 240) {
  const img = new Image(), src = URL.createObjectURL(file);
  try {
    img.src = src; await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  } catch { throw new Error('그림 파일을 열 수 없습니다. PNG나 JPG로 올려 주세요.'); } finally { URL.revokeObjectURL(src); }
}

/** 당사(갑) 정보·도장·계약서 내용. 이미 보낸 계약서는 바뀌지 않음 */
async function editForm(saved) {
  let r;
  try { r = await api('/crew/contract-form'); } catch (e) { fail(e); return; }
  const p = r.party, original = r.original.trim();
  let seal = null, drop = false, done = false, first = '';
  const m = modal('계약서 양식', `<form class="grid g2" novalidate>
      <label class="field">당사(갑) 상호<input class="inp" name="name" maxlength="100" autocomplete="off" value="${esc(p.name || '')}" placeholder="계약서에 적힐 정식 이름"></label>
      <label class="field">대표이사<input class="inp" name="ceo" maxlength="50" autocomplete="off" value="${esc(p.ceo || '')}"></label>
      <label class="field">사업자등록번호<input class="inp" name="biz_no" inputmode="numeric" autocomplete="off" value="${esc(bizNo(p.biz_no) || '')}"></label>
      <div class="field">도장 그림<span style="display:flex;gap:10px;align-items:center"><span data-seal style="width:56px;height:56px;border:1px solid var(--line);border-radius:8px;display:grid;place-items:center;background:#fff"></span><label class="btn sm">그림 고르기<input type="file" accept="image/png,image/jpeg" hidden data-file></label><button type="button" class="btn sm" data-seal-del>빼기</button></span><span class="sub">배경이 투명한 PNG가 가장 좋습니다</span></div>
      <label class="field" style="grid-column:1/-1">주소<input class="inp" name="address" maxlength="200" autocomplete="off" value="${esc(p.address || '')}"></label>
      <label class="field" style="grid-column:1/-1">계약서 내용<textarea class="inp" name="body" rows="18" spellcheck="false" style="height:auto;line-height:1.6;font-size:13px">${esc(r.body)}</textarea></label></form>
      <details><summary class="sub" style="cursor:pointer">내용을 고치는 방법</summary><div class="sub" style="line-height:1.8;padding-top:6px"><b># 제목</b> 새 문서의 제목 (새 쪽에서 시작) · <b>## 제목</b> 조 제목 · 줄 끝 <b>[확인]</b> 상대가 하나씩 체크할 곳 · 줄 앞 빈칸 2개 들여쓰기 · <b>---</b> 새 쪽<br><b>[갑]</b> <b>[을]</b> 서명란 · <b>[계약일:이름]</b> <b>[서명:이름]</b> <b>[갑 도장]</b> · <b>{갑상호} {갑대표} {을상호} {을대표} {계약일}</b> 은 저절로 채워집니다</div></details>
      <p class="sub" style="margin:8px 0 0">고친 양식은 다음에 만드는 계약서부터 쓰입니다. 이미 만든 계약서는 바뀌지 않습니다.</p>`,
  { wide: true, footer: '<button type="button" class="btn" data-original>처음 양식으로</button><button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>', canClose: () => done || snap() === first || confirm('저장하지 않은 내용이 있습니다. 닫을까요?') });
  const f = m.el.querySelector('form'), ok = m.el.querySelector('[data-ok]'), pic = m.el.querySelector('[data-seal]');
  const show = () => { const s = seal || (!drop && r.seal && `data:image/png;base64,${r.seal}`); pic.innerHTML = s ? `<img src="${esc(s)}" alt="도장" style="max-width:52px;max-height:52px">` : '<span class="sub">없음</span>'; };
  const snap = () => JSON.stringify([formData(f), seal, drop]);
  bindBizNo(f.biz_no); show(); first = snap();
  m.el.querySelector('[data-file]').onchange = async e => { const x = e.target.files[0]; e.target.value = ''; if (x) try { seal = await toPng(x); drop = false; show(); } catch (err) { fail(err); } };
  m.el.querySelector('[data-seal-del]').onclick = () => { seal = null; drop = true; show(); };
  m.el.querySelector('[data-original]').onclick = () => { if (f.body.value.trim() !== original && confirm('계약서 내용을 처음 올린 계약서와 같게 되돌릴까요? [저장]을 눌러야 바뀝니다.')) f.body.value = original; };
  ok.onclick = async () => {
    if (ok.disabled) return;
    ok.disabled = true;
    try { await api('/crew/contract-form', { method: 'PUT', body: { ...formData(f), seal: seal || '', seal_delete: drop ? 1 : 0 } }); } catch (e) { ok.disabled = false; showErrors(f, e); return; }
    done = true; m.close(); toast('계약서 양식을 저장했습니다.'); saved?.();
  };
  f.onsubmit = e => e.preventDefault();
}

/** 비즈엠 알림톡 설정. 아이디와 키는 저장한 뒤 다시 보이지 않음 */
async function editTalk(saved) {
  let r;
  try { r = await api('/crew/contract-talk'); } catch (e) { fail(e); return; }
  let done = false, first = '';
  const secret = (k, label, max) => `<label class="field">${label}<input class="inp" name="${k}" maxlength="${max + 10}" autocomplete="off" spellcheck="false" placeholder="${r[k] ? '저장됨 (바꿀 때만 적기)' : ''}"></label>`;
  const part = (k, title) => `<div style="grid-column:1/-1;font-weight:700;border-top:1px solid var(--line);padding-top:12px">${title}</div>
      <label class="field">템플릿 코드<input class="inp" name="${k}_code" maxlength="40" autocomplete="off" spellcheck="false" value="${esc(r[k + '_code'])}"></label>
      <label class="field">버튼 이름<input class="inp" name="${k}_button" maxlength="28" autocomplete="off" value="${esc(r[k + '_button'])}"></label>
      <label class="field" style="grid-column:1/-1">승인된 문구<textarea class="inp" name="${k}_body" rows="9" spellcheck="false" style="height:auto;line-height:1.6;font-size:13px">${esc(r[k + '_body'])}</textarea></label>`;
  const m = modal('카톡 설정 (비즈엠 알림톡)', `<form class="grid g2" novalidate>
      ${secret('userid', '비즈엠 아이디', 20)}${secret('profile', '발신프로필 키 (40자)', 40)}
      <label class="field">문의 담당자<input class="inp" name="contact" maxlength="30" autocomplete="off" value="${esc(r.contact)}" placeholder="비우면 보낸 직원"></label>
      <label class="field">문의 연락처<input class="inp" name="contact_phone" maxlength="20" autocomplete="off" value="${esc(r.contact_phone)}" placeholder="비우면 보낸 직원의 번호"></label>
      ${part('ask', '1. 서명 요청')}${part('done', '2. 서명 완료 (상대가 서명하면 저절로 나갑니다)')}
      <div class="field" style="grid-column:1/-1"><span>비즈엠에 등록할 버튼 주소 (웹링크, 모바일과 PC 같게)</span><div style="display:flex;gap:6px"><input class="inp" readonly value="${esc(r.link)}" style="flex:1" aria-label="버튼 주소" data-link><button type="button" class="btn" data-copy>복사</button></div></div></form>
      <p class="sub" style="margin:8px 0 0">문구와 버튼 이름은 비즈엠에서 승인된 것과 글자가 같아야 보내집니다. #{ } 칸은 ERP가 채웁니다. 아이디와 키는 암호로 저장되고 다시 보이지 않습니다.</p>`,
  { wide: true, footer: `${r.userid || r.profile ? '<button type="button" class="btn" data-del>설정 지우기</button>' : ''}<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>`, canClose: () => done || JSON.stringify(formData(f)) === first || confirm('저장하지 않은 내용이 있습니다. 닫을까요?') });
  const f = m.el.querySelector('form'), ok = m.el.querySelector('[data-ok]');
  bindPhone(f.contact_phone); f.contact_phone.placeholder = '비우면 보낸 직원의 번호'; // bindPhone 이 안내를 바꿔서
    first = JSON.stringify(formData(f));
  const send = async (body, text) => {
    if (ok.disabled) return;
    ok.disabled = true;
    let x;
    try { x = await api('/crew/contract-talk', { method: 'PUT', body }); } catch (e) { ok.disabled = false; showErrors(f, e); return; }
    done = true; m.close(); toast(text(x)); saved(x);
  };
  ok.onclick = () => send(formData(f), x => x.talk ? '저장했습니다. 이제 [카톡 보내기]를 누르면 바로 보내집니다.' : '저장했습니다. 아이디, 키, 서명 요청 템플릿 코드를 모두 넣으면 카톡을 보낼 수 있습니다.');
  m.el.querySelector('[data-del]')?.addEventListener('click', () => { if (confirm('비즈엠 정보를 모두 지울까요? 카톡은 링크 복사로 보내게 됩니다.')) send({ delete: 1 }, () => '비즈엠 정보를 지웠습니다.'); });
  m.el.querySelector('[data-copy]').onclick = async () => { await copyText(r.link); toast('버튼 주소를 복사했습니다.'); };
  f.onsubmit = e => e.preventDefault();
}
