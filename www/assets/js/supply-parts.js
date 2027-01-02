// 비품 구매(pages/supplies.js)와 휴대폰 비품 도착 등록(pages/supply-arrive.js)이 같이 쓰는 것: 배송 상태, 도착 사진, 구매 사진, 도착 등록 창 (12-24 사용자)
import { readCapture } from './drop-file.js';
import { api, can, esc, fail, formData, icon, md, mdhm, modal, num, showErrors, toast, today } from './core.js';

export const MAX_PHOTOS = 4;
/** 품목 카테고리 (12-28 사용자). goods 만 재고 관리. 서버의 SupplyController::CATEGORIES 와 같음 */
export const CATEGORIES = [{ id: 'welfare', name: '복리후생비' }, { id: 'expendable', name: '소모품비' }, { id: 'goods', name: '비품구매' }];
const LEVELS = [['배송 정보 없음', ''], ['배송 준비', ''], ['집화', 'navy'], ['배송 중', 'navy'], ['지점 도착', 'navy'], ['배송 출발', 'navy'], ['배달 완료', 'green']];
const DONE = 6;
const day = s => s ? md(`${s} 00:00:00`) : '';

// ───────── 배송 ─────────
export const canAsk = (x, tracker) => tracker?.ready && x.track_ask && x.track_level !== DONE && x.status === 'bought';
/** 택배사와 운송장번호. 누르면 택배사 조회 화면 */
export function trackLink(x, carriers, gap = ' ') {
  if (!x.carrier) return '';
  const name = `${esc(carriers.find(c => c.id === x.carrier)?.name.replace(/ \(.*/, '') || '')}${x.tracking_no ? gap + esc(x.tracking_no) : ' 배송'}`;
  return x.track_url ? `<a href="${esc(x.track_url)}" target="_blank" rel="noopener noreferrer" title="택배사 조회 화면 열기">${name}</a>` : name;
}
export function trackPill(x) {
  if (x.track_level == null) return '';
  const [label, color] = LEVELS[x.track_level];
  return `<span class="pill ${color}" title="${esc(`${x.track_text || ''} (조회 ${mdhm(x.track_at)})`)}">${label}</span>`;
}
/** 배송 상태를 새로 물음. 방금 조회했거나 배달 완료면 서버가 저장한 결과를 줌 */
export async function askTrack(x) {
  const r = await api(`/supplies/${x.id}/track`, { method: 'POST', body: {} });
  Object.assign(x, r);
  toast(r.track_level === 0 ? '택배사에 아직 배송 정보가 없습니다.' : `${LEVELS[r.track_level][0]}${r.track_text ? ` · ${r.track_text}` : ''}${r.fresh ? '' : ' (방금 조회한 결과)'}`);
  return r;
}
export function trackLog(r) {
  if (!r.track_at) return '';
  return `<div class="m-box" style="gap:6px;padding:10px 12px"><span class="sub">${mdhm(r.track_at)}에 조회한 배송 내역</span>${[...r.log].reverse().map(l => `<div class="m-row" style="align-items:baseline"><span class="sub" style="flex:none;width:84px">${l.at ? mdhm(l.at) : ''}</span><span class="m-grow">${esc(l.kind)}${l.where ? ` <span class="sub">${esc(l.where)}</span>` : ''}</span></div>`).join('') || '<span>택배사에 아직 배송 정보가 없습니다.</span>'}</div>`;
}

// ───────── 사진 ─────────
const cache = new Map();
export async function photoUrl(id) {
  if (!cache.has(id)) cache.set(id, URL.createObjectURL(await (await api(`/supplies/photos/${id}`, { raw: true })).blob()));
  return cache.get(id);
}
export function zoom(src) {
  const box = document.createElement('div');
  box.className = 'lightbox'; box.innerHTML = `<img src="${src}" alt="사진 크게 보기">`;
  box.onclick = () => box.remove();
  document.body.append(box);
}
const PICK = '<input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden>'; // 아이폰은 HEIC 가 목록에 없으면 JPG 로 바꿔 줌
/** 고른 사진에서 남은 장수만큼 */
function pickMore(input, room, done) {
  input.onchange = () => {
    const all = [...input.files];
    input.value = '';
    const ok = all.filter(f => /^image\/(jpeg|png|webp)$/.test(f.type));
    if (ok.length < all.length) toast('JPG·PNG 사진만 올릴 수 있습니다.', true);
    if (ok.length > room()) toast(`사진은 ${MAX_PHOTOS}장까지 올릴 수 있습니다.`, true);
    if (room() > 0 && ok.length) done(ok.slice(0, room()));
  };
}
/** 아직 안 올린 사진 칸: 고르기, 끌어다 놓기(drop-file.js), 화면 캡처 붙여넣기(Ctrl+V). saved = 이미 저장된 장수.
 *  capture: 캡처를 붙여넣는 큰 상자로 보임 (12-24 사용자: 캡처한 사진을 바로 넣기) */
export function stagePhotos(box, { saved, label, onChange, capture }) {
  const files = [], room = () => MAX_PHOTOS - saved() - files.length;
  const pickBtn = cls => `<label class="btn${cls}" data-pick>${icon.plus}<span></span>${PICK}</label>`;
  box.innerHTML = `<div class="files" data-new></div>${capture ? `<div class="drop-box cap-box" data-cap><b>캡처한 뒤 여기에 Ctrl+V</b><span>윈도우 키 + Shift + S로 구매 화면을 캡처하세요</span>
    <div class="m-row"><button type="button" class="btn primary" data-paste>캡처 붙여넣기</button>${pickBtn(' sm')}</div></div>` : pickBtn('')}`;
  const pick = box.querySelector('[data-pick]'), list = box.querySelector('[data-new]');
  const draw = () => {
    list.innerHTML = files.map((p, i) => `<div class="file"><img src="${p.src}" alt="올릴 사진 ${i + 1}"><button type="button" class="x" data-i="${i}" aria-label="사진 빼기">×</button></div>`).join('');
    list.hidden = !files.length;
    list.querySelectorAll('img').forEach(img => { img.onclick = () => zoom(img.src); });
    list.querySelectorAll('[data-i]').forEach(b => { b.onclick = () => { URL.revokeObjectURL(files.splice(Number(b.dataset.i), 1)[0].src); onChange(); draw(); }; });
    (box.querySelector('[data-cap]') || pick).hidden = room() <= 0;
    pick.querySelector('span').textContent = `${label} (${MAX_PHOTOS - room()}/${MAX_PHOTOS})`;
  };
  const input = pick.querySelector('input');
  pickMore(input, room, more => { files.push(...more.map(file => ({ file, src: URL.createObjectURL(file) }))); onChange(); draw(); });
  const paste = e => {
    if (!box.isConnected) { document.removeEventListener('paste', paste); return; }
    const got = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
    // 엑셀 칸을 복사하면 글자와 그림이 같이 옴: 글자 칸에서는 글자를 붙여넣음
    if (!got.length || (e.target.closest?.('input, textarea') && e.clipboardData.getData('text/plain'))) return;
    e.preventDefault();
    put(got);
  };
  const put = got => {
    const data = new DataTransfer();
    got.forEach(f => data.items.add(f));
    input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const button = box.querySelector('[data-paste]');
  if (button) button.onclick = async () => { const got = await readCapture(); if (got.length) put(got); };
  document.addEventListener('paste', paste);
  draw();
  return { files, draw, done: () => { document.removeEventListener('paste', paste); files.forEach(p => URL.revokeObjectURL(p.src)); } };
}
/** 저장된 사진 보기·지우기, add 면 더하기도. key: photos 도착 사진 / buy_photos 구매 사진 */
export function photoGrid(box, x, { manage, add, key = 'photos', onChange }) {
  const draw = () => {
    box.innerHTML = x[key].length || add ? `<div class="files">${x[key].map(p => `<div class="file" data-p="${p.id}"><span>…</span>${manage || p.mine ? `<button type="button" class="x" data-x="${p.id}" aria-label="사진 지우기">×</button>` : ''}</div>`).join('')}</div>
      ${add && x[key].length < MAX_PHOTOS ? `<label class="btn sm" style="align-self:flex-start;margin-top:8px">${icon.plus}사진 추가 (${x[key].length}/${MAX_PHOTOS})${PICK}</label>` : ''}` : '';
    for (const p of x[key]) photoUrl(p.id).then(src => {
      const img = Object.assign(document.createElement('img'), { src, alt: key === 'photos' ? '도착 사진' : '구매 사진' });
      img.onclick = () => zoom(src);
      box.querySelector(`[data-p="${p.id}"] span`)?.replaceWith(img);
    }).catch(() => { const el = box.querySelector(`[data-p="${p.id}"] span`); if (el) el.textContent = '열지 못함'; });
    box.querySelectorAll('[data-x]').forEach(b => { b.onclick = async () => {
      if (!confirm('이 사진을 지울까요? 되돌릴 수 없습니다.')) return;
      try { x[key] = (await api(`/supplies/photos/${b.dataset.x}`, { method: 'DELETE' })).photos; draw(); onChange?.(); } catch (e) { fail(e); }
    }; });
    const input = box.querySelector('input[type=file]');
    if (input) pickMore(input, () => MAX_PHOTOS - x[key].length, async files => {
      const body = new FormData();
      files.forEach(p => body.append('files[]', p, p.name));
      input.closest('label').style.pointerEvents = 'none';
      try { x[key] = (await api(`/supplies/${x.id}/photos`, { method: 'POST', body })).photos; toast('사진을 올렸습니다.'); } catch (e) { fail(e); }
      draw();
    });
  };
  draw();
}

// ───────── 도착 등록 ─────────
/** 도착일·받은 수량·사진. 이미 도착한 줄이면 고치기 */
export function arriveModal(x, { carriers, manage, onDone }) {
  const edit = x.status === 'arrived', force = !edit && can('supply.force');
  let dirty = false;
  const m = modal(edit ? `${x.item} 도착 내용 고치기` : `${x.item} 도착 등록`, `<form style="display:contents">
      <span class="sub">${esc(x.center)} · 신청 ${esc(x.asked_by)}${x.bought_on ? ` · ${day(x.bought_on)} 구매` : ''} ${esc(x.shop || '')}${x.note ? ` · ${esc(x.note)}` : ''}${x.carrier ? `<br>${trackLink(x, carriers)}` : ''}</span>
      <div class="grid g2"><label class="field">도착일<input type="date" class="inp" name="arrived_on" min="${esc(x.bought_on || '')}" max="${today()}" value="${esc(x.arrived_on || today())}"></label>
        <label class="field">받은 수량 (낱개)<input class="inp num" name="arrived_qty" inputmode="numeric" value="${esc(x.arrived_qty ?? x.buy_qty ?? '')}"></label></div>
      <span class="sub" data-diff></span>
      <label class="field">도착 비고<input class="inp" name="arrive_note" maxlength="500" placeholder="예: 1박스 파손, 나머지는 내일 도착" value="${esc(x.arrive_note || '')}"></label>
      <div class="field"><span>사진 (${edit ? '' : '꼭 필요, '}${MAX_PHOTOS}장까지)</span>${edit ? '' : `<span class="sub">사진이 한 장 이상 있어야 완료됩니다.${force ? ' [강제 완료]는 사진 없이 끝내고 이름이 남습니다.' : ''}</span>`}<div data-old style="display:flex;flex-direction:column"></div><div data-stage style="display:flex;flex-direction:column;gap:8px"></div></div></form>`,
  { canClose: () => !dirty || confirm('적은 내용을 저장하지 않고 닫을까요?'), onClose: () => shots.done(),
    footer: `<button type="button" class="btn" data-close>닫기</button>${force ? '<button type="button" class="btn" data-force>강제 완료</button>' : ''}<button type="button" class="btn primary" data-ok>${edit ? '저장' : '도착 등록'}</button>` });
  const form = m.el.querySelector('form'), qty = form.elements.arrived_qty, ok = m.el.querySelector('[data-ok]'), forced = m.el.querySelector('[data-force]');
  // 사진이 있으면 강제로 끝낼 까닭이 없음
  const gate = () => { if (forced) forced.hidden = x.photos.length + files.length > 0; };
  const shots = stagePhotos(m.el.querySelector('[data-stage]'), { saved: () => x.photos.length, label: '사진 찍기 · 고르기', onChange: () => { dirty = true; gate(); } }), { files } = shots;
  const diff = () => {
    const el = m.el.querySelector('[data-diff]'), n = qty.value === '' || x.buy_qty == null ? 0 : Number(qty.value.replace(/\D/g, '')) - x.buy_qty;
    el.classList.toggle('o', !!n);
    el.textContent = x.buy_qty == null ? '' : n ? `구매 수량 ${num(x.buy_qty)}개보다 ${num(Math.abs(n))}개 ${n < 0 ? '적습니다' : '많습니다'}.` : `구매 수량 ${num(x.buy_qty)}개`;
  };
  if (x.photos.length) photoGrid(m.el.querySelector('[data-old]'), x, { manage, onChange: () => { shots.draw(); gate(); } });
  gate();
  form.addEventListener('input', e => { if (e.target.type !== 'file') dirty = true; });
  qty.addEventListener('input', diff);
  diff();
  const send = async (skip = false) => {
    if (ok.disabled) return;
    if (!edit && !skip && !x.photos.length && !files.length) return toast('사진이 있어야 완료할 수 있습니다. 받은 비품의 사진을 한 장 이상 올려 주세요.', true);
    const body = new FormData(), label = ok.textContent;
    for (const [k, v] of Object.entries(formData(form))) if (k) body.append(k, v);
    files.forEach(p => body.append('files[]', p.file, p.file.name));
    if (skip) body.append('force', '1');
    ok.disabled = true; ok.textContent = files.length ? '사진 올리는 중…' : label;
    try {
      await api(`/supplies/${x.id}/arrive`, { method: 'POST', body });
      dirty = false; m.close();
    } catch (e) { ok.disabled = false; ok.textContent = label; showErrors(form, e); return; }
    await onDone(edit ? '도착 내용을 고쳤습니다.' : `${x.item} 도착을 등록했습니다.`);
  };
  ok.onclick = () => send();
  if (forced) forced.onclick = () => { if (confirm('사진 없이 도착 완료로 처리할까요? 강제 완료한 사람으로 이름이 남습니다.')) send(true); };
  form.onsubmit = e => { e.preventDefault(); send(); };
}
