// 창 오른쪽의 사진·파일 칸: 설치팀 정보, 직원 정보, 거래처 정보, 센터 등록이 같이 씀. 계약 화면의 계약서 칸도 씀(창이 아니라 화면 안)
import { api, esc, fail, icon, toast } from './core.js';
import { download } from './xlsx.js';

/** 목록의 "사진 수량" 칸 */
export const photoCount = x => `${x.photos ? `${x.photos}장` : x.files ? '' : '<span class="sub">—</span>'}${x.files ? `<div class="sub">파일 ${x.files}개</div>` : ''}`;

const MAX_PHOTOS = 10, MAX_FILES = 10, MAX_MB = 10;
const PHOTO = ['image/jpeg', 'image/png', 'image/webp'], DOCS = ['pdf', 'xlsx', 'xls', 'docx', 'doc', 'hwp', 'hwpx', 'pptx', 'ppt', 'csv', 'txt']; // 서버 Photos::DOCS 와 같게
const PHOTO_EXT = ['jpg', 'jpeg', 'jfif', 'png', 'webp'], ext = f => f.name.split('.').pop().toLowerCase(); // 컴퓨터에 따라 형식(type)이 비거나 다르게 와서 확장자도 봄
const isPhoto = f => PHOTO.includes(f.type) || (PHOTO_EXT.includes(ext(f)) && !DOCS.some(x => f.type.endsWith(`/${x}`)));
const ACCEPT = [...PHOTO, ...[...PHOTO_EXT, ...DOCS].map(x => `.${x}`)].join(',');
const size = n => n < 1048576 ? `${Math.max(1, Math.round(n / 1024))}KB` : `${(n / 1048576).toFixed(1)}MB`;
/** 카페24가 한 사무실에서 1분 80회 넘게 접속하면 막으므로, 올리는 접속은 최근 1분에 40회까지만. 창을 닫았다 열어도 이어서 셈 */
const sentAt = [];
export async function turn(live, wait) {
  for (;;) {
    if (!live()) throw new Error('그만둠');
    const now = Date.now();
    while (sentAt.length && now - sentAt[0] > 60000) sentAt.shift();
    if (sentAt.length < 40) { sentAt.push(now); return; }
    wait();
    await new Promise(ok => setTimeout(ok, 500));
  }
}
/** 기다리지 않고 보낸 접속도 함께 셈 (정산 줄 올리기). 뒤이어 보내는 원본 파일이 그만큼 천천히 감 */
export const spent = () => { sentAt.push(Date.now()); };
/** 사진을 긴 변 max 로 줄인 JPG 로 */
async function toJpg(file, max, quality) {
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) throw new Error(`${file.name}: 사진을 읽지 못했습니다. JPG·PNG로 바꿔 올려 주세요.`);
  const by = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * by)); c.height = Math.max(1, Math.round(img.height * by));
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
  return { blob: await new Promise(ok => c.toBlob(ok, 'image/jpeg', quality)), url: () => c.toDataURL('image/jpeg', quality) };
}
/**
 * 사진과 파일 (설치팀 12-30, 직원·거래처 12-31 사용자). 사진 10장은 줄여서 작은 그림으로, 파일 10개는 원본 그대로 이름으로 보임. 고르면 바로 저장.
 * at 이 없으면 아직 등록 전(12-31 사용자): 고른 것을 창에 들고 있다가 저장한 뒤 flush(주소)로 올림.
 * begin 이 있으면(정산 영수증) 처음 올릴 때 주소를 만들어 받고 바로 저장함. add = 밖에서 파일 넣기, count = 지금 개수
 * view 가 있으면(기타 정산 창의 영수증 검수, 2027-01-02 사용자) 사진과 PDF 를 눌렀을 때 겹쳐 띄우지 않고 view(줄, 주소 받기)로 넘김. onList = 목록이 바뀔 때마다 부름
 * at = 목록·올리기 주소, one = 사진 하나의 주소. 올리고 지울 수 있는지(edits)는 서버가 알려 줌. 창 오른쪽에서 등록·크게 보기·전체/선택 내려받기. 사진 원본과 파일은 눌렀을 때만 받음
 */
export function photoBox(box, { name: owner, at: path, one, tip = '', title = '사진·파일', begin = null, view = null, onList = null }, lock) {
  const me = { changed: false, busy: false, waiting: () => path ? 0 : items.length, count: () => items?.length || 0, ready: () => !!items, add: files => send(files), flush, stop: () => { live = false; document.removeEventListener('paste', paste); Object.values(big).forEach(x => URL.revokeObjectURL(x)); } };
  let live = true, items = path ? null : [], hidden = 0, edits = !path, note = '', seq = 0;
  const photos = () => items.filter(p => !p.name), docs = () => items.filter(p => p.name), put = r => { items = r.items; hidden = r.hidden; edits = r.edits; };
  const big = {};
  const picked = new Set();
  const src = async id => {
    if (big[id]) return big[id];
    const p = items.find(x => x.id === id), b = p?.file || await (await api(`${one}/${id}`, { raw: true })).blob();
    return big[id] ||= URL.createObjectURL(p?.name && ext(p) === 'pdf' ? new Blob([b], { type: 'application/pdf' }) : b); // 서버는 파일을 형식 없이 줌
  };
  /** 크게 보기. 옆 사진은 넘길 때 하나씩 받음 */
  const show = async id => {
    const b = document.createElement('div'), list = photos(), many = list.length > 1;
    let at = list.findIndex(p => p.id === id), turn = 0;
    b.className = 'lightbox';
    b.innerHTML = `<img alt="">${many ? '<button type="button" class="lb-go" data-go="-1" aria-label="앞 사진">‹</button><button type="button" class="lb-go" data-go="1" aria-label="다음 사진">›</button>' : ''}<span class="lb-no"></span>`;
    const see = async () => {
      const mine = ++turn;
      b.querySelector('.lb-no').textContent = `${at + 1} / ${list.length} 불러오는 중`;
      try {
        const url = await src(list[at].id);
        if (mine !== turn) return;
        const img = b.querySelector('img');
        img.src = url; img.alt = `${owner} 사진 ${at + 1}`;
        b.querySelector('.lb-no').textContent = `${at + 1} / ${list.length}`;
      } catch (e) { if (mine === turn) { shut(); fail(e); } }
    };
    const go = n => { if (many) { at = (at + n + list.length) % list.length; see(); } };
    const key = e => {
      if (e.key === 'Escape') { e.stopImmediatePropagation(); shut(); }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); go(e.key === 'ArrowLeft' ? -1 : 1); }
    };
    const shut = () => { b.remove(); removeEventListener('keydown', key, true); };
    b.onclick = e => { const x = e.target.closest('[data-go]'); if (x) go(Number(x.dataset.go)); else shut(); };
    addEventListener('keydown', key, true);
    document.body.append(b);
    see();
  };
  /** 하나는 그대로, 여러 장은 압축 파일 하나로 (접속 한 번) */
  const get = async (ids, btn) => {
    btn.disabled = true;
    const name = owner.replace(/[\\/:*?"<>|]/g, ' ');
    try {
      const doc = ids.length === 1 && items.find(p => p.id === ids[0] && p.name);
      if (doc) download(await (await api(`${one}/${doc.id}`, { raw: true })).blob(), doc.name);
      else if (ids.length === 1) {
        const file = await (await fetch(await src(ids[0]))).blob();
        download(file, `${name}_사진${String(photos().findIndex(p => p.id === ids[0]) + 1).padStart(2, '0')}.${{ 'image/png': 'png', 'image/webp': 'webp' }[file.type] || 'jpg'}`);
      } else download(await (await api(`${path}/zip`, { raw: true, query: { ids: ids.join(',') } })).blob(), `${name}_사진파일${ids.length}개.zip`);
      toast(doc ? `${doc.name}을(를) 내려받았습니다.` : `${ids.length}개를 내려받았습니다.`);
    } catch (e) { fail(e); }
    if (live) draw();
  };
  const draw = () => {
    const n = items?.length || 0, P = items ? photos() : [], D = items ? docs() : [], room = P.length < MAX_PHOTOS || D.length < MAX_FILES;
    for (const id of picked) if (!items?.some(p => p.id === id)) picked.delete(id);
    const top = box.querySelector('.cf-list')?.scrollTop || 0;
    box.innerHTML = `<div class="cp-h"><b>${title}</b>${edits && items && room && !me.busy ? `<label class="btn sm primary">${icon.plus}${title} 등록<input type="file" accept="${ACCEPT}" multiple hidden></label>` : ''}</div>
      <div style="display:${path ? 'grid' : 'none'};grid-template-columns:1fr 1fr;gap:8px"><button type="button" class="btn sm" data-get-all${me.busy || !n ? ' disabled' : ''}>${icon.down}전체 다운로드</button><button type="button" class="btn sm" data-get disabled>${icon.down}선택 다운로드</button></div>
      <div style="display:flex;justify-content:space-between;gap:8px"><span class="sub" data-num>${items ? `사진 ${P.length}/${MAX_PHOTOS}장${edits ? ` · 파일 ${D.length}/${MAX_FILES}개` : hidden ? ` · 파일 ${hidden}개` : ''}` : ''}</span>${n && path ? '<label class="ck"><input type="checkbox" data-all> 모두 고르기</label>' : ''}</div>
      ${P.length ? `<div class="cp-list">${P.map((p, i) => `<div class="cp"><button type="button" class="cp-see" data-see="${p.id}" aria-label="사진 ${i + 1} 크게 보기">${p.thumb ? `<img src="data:image/jpeg;base64,${esc(p.thumb)}" alt="">` : '보기'}</button>${path ? `<label class="cp-ck"><input type="checkbox" data-pick="${p.id}" aria-label="사진 ${i + 1} 고르기"${picked.has(p.id) ? ' checked' : ''}></label>` : ''}${me.busy || !edits ? '' : `<button type="button" class="cp-x" data-del="${p.id}" aria-label="사진 ${i + 1} 지우기">×</button>`}</div>`).join('')}</div>` : ''}
      ${D.length ? `<div class="cf-list">${D.map(p => `<div class="cf">${path ? `<input type="checkbox" data-pick="${p.id}" aria-label="${esc(p.name)} 고르기"${picked.has(p.id) ? ' checked' : ''}><button type="button" class="btn link sm" data-doc="${p.id}" title="${esc(p.name)} 내려받기">${esc(p.name)}</button>` : `<span title="${esc(p.name)}" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.name)}</span>`}<span class="sub">${size(p.size)}</span>${me.busy || !edits ? '' : `<button type="button" class="cf-x" data-del="${p.id}" aria-label="${esc(p.name)} 지우기">×</button>`}</div>`).join('')}</div>` : ''}
      ${items && !n ? `<div class="cp-none">${title === '사진·파일' ? '등록한 사진이나 파일이' : `첨부한 ${title}${(title.charCodeAt(title.length - 1) - 0xAC00) % 28 ? '이' : '가'}`} 없습니다</div>` : ''}
      <span class="sub" role="status">${esc(note || (!items ? '불러오는 중' : edits ? `끌어다 놓거나 캡처한 화면을 Ctrl+V로 붙여 넣어도 됩니다. ${path || begin ? '등록하면 바로 저장됩니다.' : '저장할 때 함께 올라갑니다.'} 파일은 PDF·엑셀·워드·한글·파워포인트, 하나에 ${MAX_MB}MB까지입니다.${tip ? ` ${tip}` : ''}` : hidden ? '파일은 등록·수정 권한이 있어야 열 수 있습니다.' : ''))}</span>`;
    if (top) box.querySelector('.cf-list')?.scrollTo(0, top);
    box.querySelectorAll('[data-doc]').forEach(x => { const p = items.find(i => i.id === Number(x.dataset.doc)), see = view && ext(p) === 'pdf'; if (see) x.title = `${p.name} 보기`; x.onclick = () => see ? view(p, () => src(p.id)) : get([p.id], x); });
    box.querySelectorAll('[data-see]').forEach(x => { const id = Number(x.dataset.see); x.onclick = () => view ? view(items.find(p => p.id === id), () => src(id)) : show(id); });
    box.querySelectorAll('[data-del]').forEach(x => { x.onclick = async () => {
      const p = items.find(i => i.id === Number(x.dataset.del));
      if (!path) { items = items.filter(i => i !== p); draw(); return; }
      if (!confirm(`${p.name ? `"${p.name}" 파일을` : '이 사진을'} 지울까요? 되돌릴 수 없습니다.`)) return;
      try { put(await api(`${one}/${p.id}`, { method: 'DELETE' })); me.changed = true; draw(); } catch (e) { fail(e); }
    }; });
    const input = box.querySelector('input[type=file]');
    if (input) input.onchange = () => { const files = [...input.files]; input.value = ''; send(files); };
    if (items) onList?.(items, src);
    if (!n || !path) return;
    const some = box.querySelector('[data-get]'), all = box.querySelector('[data-all]'), whole = box.querySelector('[data-get-all]');
    const sync = () => { some.disabled = !picked.size || me.busy; some.innerHTML = `${icon.down}선택 다운로드${picked.size ? ` (${picked.size})` : ''}`; all.checked = picked.size === n; all.indeterminate = picked.size > 0 && picked.size < n; };
    box.querySelectorAll('[data-pick]').forEach(x => { x.onchange = () => { picked[x.checked ? 'add' : 'delete'](Number(x.dataset.pick)); sync(); }; });
    all.onchange = () => { items.forEach(p => picked[all.checked ? 'add' : 'delete'](p.id)); box.querySelectorAll('[data-pick]').forEach(x => { x.checked = all.checked; }); sync(); };
    some.onclick = () => get(items.map(p => p.id).filter(id => picked.has(id)), some);
    whole.onclick = () => get(items.map(p => p.id), whole);
    sync();
  };
  const send = async files => {
    const bad = [], over = [];
    let p = MAX_PHOTOS - photos().length, d = MAX_FILES - docs().length;
    const list = files.filter(f => {
      const photo = isPhoto(f);
      if (!photo && !DOCS.includes(ext(f))) bad.push(`${f.name}: 올릴 수 없는 형식입니다. 사진(JPG·PNG)이나 PDF·엑셀·워드·한글·파워포인트·CSV·TXT 파일을 올려 주세요.`);
      else if (!photo && f.size > MAX_MB * 1048576) bad.push(`${f.name}: ${size(f.size)}입니다. 파일은 ${MAX_MB}MB까지 올릴 수 있습니다.`);
      else if (!f.size) bad.push(`${f.name}: 빈 파일입니다.`);
      else if ((photo ? p-- : d--) > 0) return true;
      else over.push(f);
      return false;
    });
    if (over.length) bad.push(`사진은 ${MAX_PHOTOS}장, 파일은 ${MAX_FILES}개까지입니다. ${over.length}개는 올리지 않았습니다.`);
    if (bad.length) toast(bad.join(' '), true);
    if (!list.length) return;
    if (!path && begin) { try { path = await begin(); } catch (e) { fail(e); return; } }
    if (!path) { await keep(list); return; }
    const sent = await upload(list);
    if (sent) toast(`${sent}개를 올렸습니다.`);
  };
  /** 등록 전: 창에만 들고 있음. 읽을 수 없는 사진은 여기서 미리 알림 */
  const keep = async list => {
    me.busy = true; lock(true); // 읽는 동안 저장하면 빠지지 않게
    for (const file of list) {
      try {
        const photo = isPhoto(file), item = { id: --seq, name: photo ? null : file.name.normalize('NFC'), size: file.size, file, thumb: photo ? (await toJpg(file, 240, 0.7)).url().split(',')[1] : null };
        items = [...items, item];
      } catch (e) { toast(e.message, true); }
    }
    me.busy = false; lock(false);
    if (live) draw();
  };
  /** 등록한 뒤 들고 있던 것을 올림. 못 올린 개수를 돌려줌 */
  async function flush(at) {
    const list = items.map(p => p.file);
    path = at;
    return list.length ? list.length - await upload(list) : 0;
  }
  const upload = async list => {
    me.busy = true; lock(true);
    let sent = 0;
    for (const [i, file] of list.entries()) {
      if (!live) return sent;
      const photo = isPhoto(file), say = x => { const v = `올리는 중 ${i + 1}/${list.length}${x}`; if (v !== note) { note = v; const el = box.querySelector('[role=status]'); if (el) el.textContent = v; } };
      note = `올리는 중 ${i + 1}/${list.length}`; draw();
      try {
        const body = new FormData();
        if (photo) {
          const { blob } = await toJpg(file, 1800, 0.8);
          body.append('files[]', blob, `${i + 1}.jpg`);
          body.append('thumb', (await toJpg(blob, 240, 0.7)).url().split(',')[1]);
        } else { body.append('files[]', file, file.name.normalize('NFC')); body.append('doc', '1'); }
        let done = '';
        const pace = async (n, all) => { await turn(() => live, () => say(`${done} · 접속이 몰리지 않게 천천히 올립니다. 창을 닫지 마세요`)); done = all > 1 ? ` (${Math.floor(n / all * 100)}%)` : ''; say(done); };
        const r = await api(path, { method: 'POST', body, pace });
        sentAt.push(Date.now());
        put(r); me.changed = true; sent++;
      } catch (e) { if (!live) return sent; toast(e.fields?.files || e.message, true); }
    }
    me.busy = false; lock(false); note = '';
    if (live) draw();
    return sent;
  };
  /** 캡처한 화면이나 복사한 파일 붙여넣기 (12-30 사용자). 글자가 함께 있으면(엑셀 칸 등) 글 붙여넣기로 두고, 위에 다른 창이 떠 있으면 받지 않음 */
  function paste(e) {
    if (!box.isConnected) { if (!me.busy) me.stop(); return; } // 다른 메뉴로 옮겨 간 화면
    const files = [...e.clipboardData?.files || []];
    if (!files.length || e.clipboardData.getData('text/plain').trim() || !edits || [...document.querySelectorAll('.modal-bg, .lightbox')].pop() != box.closest('.modal-bg')) return; // 창 밖(화면 안)이면 둘 다 없음
    e.preventDefault();
    if (!items || me.busy) toast('올리는 중입니다. 끝난 뒤 다시 붙여 넣어 주세요.', true);
    else send(files);
  }
  document.addEventListener('paste', paste);
  draw();
  if (path) api(path).then(r => { put(r); if (live) draw(); }).catch(e => { note = e.message; if (live) draw(); });
  return me;
}
