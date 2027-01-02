// 공통 도우미: API 호출, 이스케이프, 숫자·날짜 표시, 토스트, 모달
const TOKEN_KEY = 'bp_token';
export const state = { user: null, config: {}, lookups: null };

export function token() { return localStorage.getItem(TOKEN_KEY); }
export function setToken(t) { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); }

export class ApiError extends Error {
  constructor(status, body) { super(body?.error || '요청 실패'); this.status = status; this.fields = body?.fields || {}; }
}

export async function api(path, { method = 'GET', body, query, raw, pace } = {}) {
  let url = 'api' + path;
  if (query) {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== '' && v != null));
    if ([...q].length) url += '?' + q;
  }
  const headers = {};
  const t = token();
  if (t) { headers.Authorization = 'Bearer ' + t; headers['X-Auth-Token'] = t; }
  let payload = body;
  if (body instanceof FormData && [...body.values()].reduce((a, v) => a + (v.size ?? 0), 0) > PART) payload = JSON.stringify(await sendFiles(body, pace));
  else if (body && !(body instanceof FormData)) payload = JSON.stringify(body);
  if (typeof payload === 'string') {
    headers['Content-Type'] = 'application/json';
    const bytes = payload.length * 3 > PART ? new TextEncoder().encode(payload) : [];
    if (bytes.length > PART) { headers['X-Parts'] = await sendParts(new Blob([bytes]), pace); payload = null; }
  }
  const res = await fetch(url, { method, headers, body: payload });
  if (raw && res.ok) return res;
  const data = await res.json().catch(() => null);
  if (!data && res.status !== 401) throw new ApiError(res.ok ? 0 : res.status, { error: res.ok ? '서버 응답을 읽을 수 없습니다.' : `서버가 요청을 처리하지 못했습니다. 잠시 뒤 다시 해 주세요. (${res.status})` });
  if (res.status === 401 && path !== '/auth/login') {
    setToken(null);
    location.hash = '#/login';
  }
  if (!res.ok) throw new ApiError(res.status, data);
  if (method !== 'GET') state.savedAt = Date.now(); // 메뉴 숫자 알림을 새로 묻게 (app.js pollAlerts)
  return data;
}

/* 카페24는 요청 본문이 128KB를 넘으면 502로 막아, 큰 것은 90KB씩 먼저 보내고 서버(Parts.php)가 합침 */
const PART = 90000;
/** 조각을 네 개씩 보냄 → "id:개수". pace(보낼 순번, 모두)가 있으면 조각마다 기다렸다 보냄 (접속이 몰리지 않게) */
async function sendParts(blob, pace) {
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''), count = Math.ceil(blob.size / PART);
  let next = 0;
  const one = async n => {
    await pace?.(n + 1, count);
    for (let left = 2; ; left--) {
      const res = await fetch(`api/parts?id=${id}&n=${n}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Authorization: 'Bearer ' + token(), 'X-Auth-Token': token() }, body: blob.slice(n * PART, (n + 1) * PART) }).catch(e => { if (!left) throw e; });
      if (res?.ok) return;
      if (res && (res.status < 500 || !left)) throw new ApiError(res.status, await res.json().catch(() => ({ error: `서버가 요청을 처리하지 못했습니다. 잠시 뒤 다시 해 주세요. (${res.status})` })));
    }
  };
  await one(next++); // 첫 조각에서 폴더를 만들고 오래된 조각을 지움
  await Promise.all([1, 2, 3, 4].map(async () => { while (next < count) await one(next++); }));
  return `${id}:${count}`;
}
async function sendFiles(form, pace) {
  const out = { _files: {} };
  for (const [k, v] of form) {
    if (!(v instanceof Blob)) { out[k] = v; continue; }
    if (v.size > 15 * 1024 * 1024) throw new ApiError(422, { error: `${v.name}: 15MB 이하만 올릴 수 있습니다.` });
    const [id, count] = (await sendParts(await smallPhoto(v), pace)).split(':');
    (out._files[k.replace('[]', '')] ||= []).push({ id, count: Number(count), name: v.name });
  }
  return out;
}
/** 서버도 긴 변 2000px로 줄여 저장하므로 보내기 전에 미리 줄임. 읽지 못하는 형식(HEIC)은 그대로 */
async function smallPhoto(file) {
  if (!['image/jpeg', 'image/png'].includes(file.type)) return file;
  const img = await createImageBitmap(file).catch(() => null), by = img && 2000 / Math.max(img.width, img.height);
  if (!img || by >= 1) return file;
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * by); c.height = Math.round(img.height * by);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const small = await new Promise(done => c.toBlob(done, file.type, 0.85));
  return small && small.size < file.size ? small : file;
}

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export const won = v => v == null ? '—' : Number(v).toLocaleString('ko-KR');
export const num = v => v == null || v === '' ? '' : Number(v).toLocaleString('ko-KR', { maximumFractionDigits: 1 });
/** 사업자번호 000-00-00000: 숫자만 쳐도 하이픈이 들어감 */
export function bizNo(v) {
  const n = String(v ?? '').replace(/\D/g, '').slice(0, 10);
  return [n.slice(0, 3), n.slice(3, 5), n.slice(5)].filter(Boolean).join('-');
}
/** 전화번호 하이픈: 010-0000-0000, 02-000-0000, 031-000-0000, 1588-0000, 0507-0000-0000. 내선 등 다른 글자가 섞이면 그대로 둠 */
export function phoneNo(v) {
  const s = String(v ?? '');
  if (/[^\d\s-]/.test(s)) return s;
  let n = s.replace(/\D/g, '');
  const cut = (...len) => { let i = 0; return len.map(l => n.slice(i, i += l)).filter(Boolean).join('-'); };
  if (/^1[5-8]/.test(n)) return cut(4, 4);
  if (n.startsWith('050')) return cut(4, 4, 4);
  if (n.startsWith('02')) return n.length > 9 ? cut(2, 4, 4) : cut(2, 3, 4);
  return n.length > 10 || n.startsWith('010') ? cut(3, 4, 4) : cut(3, 3, 4);
}
export function bindBizNo(input) {
  if (input.value.replace(/\D/g, '').length === 10) input.value = bizNo(input.value);
  bindHyphen(input, bizNo);
}
export function bindPhone(input) {
  if (/^\d{9,11}$/.test(input.value.trim())) input.value = phoneNo(input.value);
  bindHyphen(input, phoneNo);
}
function bindHyphen(input, format) {
  input.inputMode = 'numeric';
  input.placeholder = '숫자만 입력';
  input.addEventListener('input', () => {
    const next = format(input.value);
    if (next === input.value) return;
    const before = input.value.slice(0, input.selectionStart).replace(/\D/g, '').length;
    input.value = next;
    let at = 0;
    for (let c = 0; at < input.value.length && c < before; at++) if (input.value[at] !== '-') c++;
    input.setSelectionRange(at, at);
  });
}
export const pad = n => String(n).padStart(2, '0');
export function d(s) { return s ? new Date(String(s).replace(' ', 'T')) : null; }
export function hm(s) { const x = d(s); return x ? `${pad(x.getHours())}:${pad(x.getMinutes())}` : ''; }
export function md(s) { const x = d(s); return x ? `${x.getMonth() + 1}/${x.getDate()}` : ''; }
export function mdhm(s, base) {
  const x = d(s); if (!x) return '';
  return base && String(s).slice(0, 10) === String(base).slice(0, 10) ? hm(s) : `${md(s)} ${hm(s)}`;
}
export function toLocalInput(s) { return s ? String(s).slice(0, 16).replace(' ', 'T') : ''; }
export function today() { const x = new Date(); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; }
export function can(p) {
  const list = state.user?.permissions || [];
  return list.some(x => x === '*' || x === p || (x.endsWith('.*') && p.startsWith(x.slice(0, -1))));
}

export function toast(msg, err = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  el.setAttribute('role', err ? 'alert' : 'status');
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), err ? 4500 : 2600);
}
export function fail(e) { toast(e?.message || String(e), true); }
// 프로그램 오류로 말없이 멈추지 않게 (2027-01-02 사용자 "확인 후 넘어가지 않아"): 아무도 처리하지 않은 오류는 알림으로. 같은 오류는 5초에 한 번
if (typeof window !== 'undefined' && window.addEventListener) {
  let last = '', at = 0;
  const show = e => {
    const why = e?.message || String(e || '');
    if (!why || /ResizeObserver|^Script error|AbortError|aborted|play\(\)/i.test(`${e?.name || ''} ${why}`) || (why === last && Date.now() - at < 5000)) return;
    last = why; at = Date.now();
    toast(e instanceof ApiError ? why : `화면 오류로 처리를 마치지 못했습니다. 이 글을 캡처해 알려 주세요. (${why.slice(0, 120)})`, true);
  };
  window.addEventListener('error', e => { if (e.error) show(e.error); });
  window.addEventListener('unhandledrejection', e => show(e.reason));
}

// 글자를 끌어 선택(복사)하려던 동작은 클릭으로 치지 않음: 목록 줄을 누르면 열리는 창 등이 끌기 끝에 열리지 않게 (모든 메뉴 공통)
{
  let down = null;
  document.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY }; }, true);
  document.addEventListener('click', e => {
    const dragged = down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
    if (dragged && String(window.getSelection?.() || '').trim() && e.target.closest?.('tr, .click, [data-c], [data-id]')) { e.stopPropagation(); e.preventDefault(); }
  }, true);
}

/** 모달 열기. 반환값 close(). canClose: 바깥·×·Esc 로 닫기 전에 물어볼 함수 (false 면 안 닫음). onClose: 닫힌 뒤 할 일 */
export function modal(title, bodyHtml, { wide = false, footer = '', canClose = () => true, onClose } = {}) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="mh"><h2>${esc(title)}</h2><button class="x-btn" data-close aria-label="닫기">×</button></div>
    <div class="mb">${bodyHtml}</div>${footer ? `<div class="mf">${footer}</div>` : ''}</div>`;
  const close = () => { if (!bg.isConnected) return; bg.remove(); document.removeEventListener('keydown', onKey); onClose?.(); };
  // 창이 겹쳐 있으면 맨 위 창만 닫음
  const onKey = e => { if (e.key === 'Escape' && [...document.querySelectorAll('.modal-bg, .lightbox')].pop() === bg && canClose()) close(); };
  // 바깥을 눌러 닫기: 누른 곳과 뗀 곳이 모두 바깥일 때만 (입력 칸에서 글자를 끌어 선택하다 바깥에서 떼도 안 닫힘)
  let downOut = false;
  bg.addEventListener('pointerdown', e => { downOut = e.target === bg; });
  bg.addEventListener('click', e => { if (((e.target === bg && downOut) || e.target.closest('[data-close]')) && canClose()) close(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(bg);
  bg.querySelector('input,select,textarea,button:not(.x-btn)')?.focus();
  return { el: bg.querySelector('.modal'), close };
}

/** 폼 → 객체 */
export function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') o[el.name] = el.checked ? 1 : 0;
    else if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; }
    else o[el.name] = el.value;
  }
  return o;
}
/** 직원 저장: 근태 관리 이름을 바꾸면 기록이 떨어져 나가는 것을 한 번 더 묻고, 저장한 뒤 알릴 말이 있으면 창으로 보여 줌 (12-29) */
export async function saveStaff(path, method, body) {
  const send = () => api(path, { method, body });
  const r = await send().catch(e => {
    if (!e.fields?.name_ok) throw e;
    if (!confirm(`${e.message}\n\n그래도 바꿀까요?`)) throw Object.assign(new Error('저장하지 않았습니다.'), { fields: {} });
    body.name_ok = 1;
    return send();
  });
  if (r?.note) modal('확인해 주세요', `<p style="margin:0;line-height:1.7">${esc(r.note)}</p>`, { footer: '<button type="button" class="btn primary" data-close>확인</button>' });
  return r;
}

export function showErrors(root, e) {
  root.querySelectorAll('.err').forEach(x => x.remove());
  root.querySelectorAll('.has-err').forEach(x => x.classList.remove('has-err'));
  let shown = false;
  for (const [k, msg] of Object.entries(e.fields || {})) {
    const el = root.querySelector(`[name="${CSS.escape(k)}"]`);
    const field = el?.closest('.field');
    if (field) {
      field.classList.add('has-err');
      field.insertAdjacentHTML('beforeend', `<span class="err">${esc(msg)}</span>`);
      shown = true;
    }
  }
  toast(Object.keys(e.fields || {}).length && !shown ? Object.values(e.fields).join(' ') : e.message, true);
}

export function options(list, selected, { empty, label = x => x.name, value = x => x.id } = {}) {
  return (empty != null ? `<option value="">${esc(empty)}</option>` : '') +
    list.map(x => `<option value="${esc(value(x))}"${String(value(x)) === String(selected ?? '') ? ' selected' : ''}>${esc(label(x))}</option>`).join('');
}

/** 이름 목록을 select 로. 목록에서 빠진 예전 값도 고른 상태로 보여 줌 */
export function nameOptions(names, selected, empty) {
  const list = selected && !names.includes(selected) ? [...names, selected] : names;
  return options(list.map(x => ({ id: x, name: x })), selected, { empty });
}

export async function lookups(force = false) {
  // 열려 있는 화면이 들고 있는 목록도 함께 새로워지게 그 자리에 덮어씀
  if (!state.lookups || force) state.lookups = Object.assign(state.lookups || {}, await api('/transport/lookups'));
  return state.lookups;
}

export const STATUS_PILL = { waiting: 'orange', assigned: '', in_transit: 'navy', delivered: 'green', cancelled: '' };

/** 다른 메뉴로 넘어가 그 사람 줄을 보여 주기 (12-28 급여 관리의 직원 구분). 이름은 주소에 적지 않음 */
let focusName = null;
export function goPerson(hash, name) { focusName = name; location.hash = hash; }
/** 넘어온 사람의 줄을 화면 가운데로 옮기고 잠시 표시. 줄이 없으면 알림 */
export function showPerson(rows, nameOf, missing) {
  if (!focusName) return;
  const key = s => String(s || '').replace(/\s/g, '').toLowerCase(), want = focusName;
  focusName = null;
  const row = [...rows].find(r => key(nameOf(r)) === key(want));
  if (!row) { toast(`${want} 직원은 ${missing}`, true); return; }
  row.style.cssText += ';outline:2px solid var(--navy);outline-offset:-2px';
  row.scrollIntoView({ block: 'center' });
  setTimeout(() => { row.style.outline = ''; }, 6000);
}

export const icon = {
  dash: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>',
  truck: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2 6h12v10H2z"/><path d="M14 9h4.5L22 12.5V16h-8z"/><circle cx="6" cy="18" r="1.8"/><circle cx="17.5" cy="18" r="1.8"/></svg>',
  chart: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  doc: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M9 13h8M9 17h5"/></svg>',
  clock: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  bldg: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21V5l8-2v18M12 8h8v13M4 21h18M7 8h2M7 12h2M7 16h2M15 12h2M15 16h2"/></svg>',
  box: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M3 7l9 4 9-4M12 11v10"/></svg>',
  wallet: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="14" rx="2"/><path d="M16 13h2M3 10h18M6 6V4h12v2"/></svg>',
  shield: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/></svg>',
  pin: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/></svg>',
  plus: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 5v14M5 12h14"/></svg>',
  down: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12M7 10l5 5 5-5M4 19h16"/></svg>',
  menu: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
  chat: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3C6.5 3 2 6.6 2 11c0 2.8 1.9 5.3 4.7 6.7l-1 3.6c-.1.3.3.6.6.4l4.2-2.8c.5.1 1 .1 1.5.1 5.5 0 10-3.6 10-8S17.5 3 12 3z"/></svg>',
  sms: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M7 21l3-3M7 9h10M7 13h6"/></svg>',
  link: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/></svg>',
};
