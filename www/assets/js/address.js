// 주소 입력: 카카오(다음) 우편번호 검색 + 등록된 센터 선택 → 시도 / 시군구 / 읍면동
import { api, bindPhone, can, esc, fail } from './core.js';

const POSTCODE_SDK = 'https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
let sdk = null;
function loadSdk() {
  if (window.daum?.Postcode) return Promise.resolve();
  sdk ??= new Promise((res, rej) => { const s = document.createElement('script'); s.src = POSTCODE_SDK; s.onload = res; s.onerror = () => { sdk = null; rej(new Error('주소 검색을 불러오지 못했습니다.')); }; document.head.appendChild(s); });
  return sdk;
}

/**
 * 주소 검색 → { address, sido, sigungu, dong }, 닫으면 null
 * 새 창(팝업)은 브라우저가 막을 수 있어 화면 안의 창에 띄웁니다.
 */
export async function searchAddress(q = '') {
  await loadSdk();
  return new Promise(resolve => {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="주소 검색">
      <div class="mh"><h2>주소 검색</h2><button type="button" class="x-btn" data-x aria-label="닫기">×</button></div>
      <div data-post style="height:min(480px,70vh)"></div></div>`;
    const done = v => { bg.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
    // 아래에 깔린 입력 창까지 같이 닫히지 않도록 여기서 멈춤
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
    let downOut = false; // 바깥에서 누르고 바깥에서 뗐을 때만 닫음
    bg.addEventListener('pointerdown', e => { downOut = e.target === bg; });
    bg.addEventListener('click', e => { if ((e.target === bg && downOut) || e.target.closest('[data-x]')) done(null); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(bg);
    new window.daum.Postcode({
      width: '100%',
      height: '100%',
      oncomplete(r) {
        // 도로명 주소를 고르면 검색 화면처럼 건물명을 괄호로 붙임 (예: 서울 송파구 송파대로 55 (서울복합물류))
        const road = r.userSelectedType !== 'J' && r.roadAddress;
        const address = road ? road + (r.buildingName ? ` (${r.buildingName})` : '') : r.jibunAddress || r.address;
        done({ address, alt: (road ? (r.autoJibunAddress || r.jibunAddress) : (r.roadAddress || r.autoRoadAddress)) || '', sido: r.sido, sigungu: r.sigungu || '', dong: r.bname1 || r.bname || '' });
      },
    }).embed(bg.querySelector('[data-post]'), { autoClose: false, ...(q ? { q } : {}) });
  });
}
/** 빈 주소 칸을 누르면 바로 검색 창을 띄움. 주소가 있으면 상세 주소를 이어 적도록 띄우지 않음 */
export function openOnClick(input, button) {
  if (!button) return;
  input.placeholder = '누르면 주소 검색 창이 뜹니다';
  input.addEventListener('click', () => { if (!input.value.trim()) button.click(); });
}
export const regionLabel = (s, g, d) => [s, g, d].filter(Boolean).join(' › ');

/**
 * 배차 폼의 상차지/하차지 칸
 * @param side 'origin' | 'dest' ; 텍스트 칸 이름은 origin / destination
 */
export function addrField(side, label, v, places, dis, noContactEdit = false) {
  const text = side === 'origin' ? 'origin' : 'destination';
  const s = v[`${side}_sido`] || '', g = v[`${side}_sigungu`] || '', d = v[`${side}_dong`] || '';
  return `<div class="field" data-addr="${side}">
    <span>${label} 센터명</span>
    <div style="display:flex;gap:6px">
      <input class="inp" name="${text}" data-pl-name value="${esc(v[text])}" placeholder="센터명 또는 주소" autocomplete="off" ${dis} style="flex:1">
      <button type="button" class="btn sm" data-addr-search style="height:40px" ${dis}>주소 검색</button>
    </div>
    <input type="hidden" name="${side}_sido" value="${esc(s)}"><input type="hidden" name="${side}_sigungu" value="${esc(g)}"><input type="hidden" name="${side}_dong" value="${esc(d)}">
    ${addressRow(places, v[text], v[`${text}_address`], dis, `${text}_address`, { name: v[`${text}_contact_name`], phone: v[`${text}_contact_phone`] }, noContactEdit)}
    <span class="sub" data-region>${s ? '주소구분: ' + esc(regionLabel(s, g, d)) : '주소 검색 또는 등록된 센터를 고르면 주소구분이 잡힙니다'}</span>
  </div>`;
}

export function bindAddr(root, side, places, onChange) {
  const box = root.querySelector(`[data-addr="${side}"]`);
  if (!box) return;
  const [hs, hg, hd] = box.querySelectorAll('input[type=hidden]');
  const chip = box.querySelector('[data-region]');
  bindPlace(box, places, { onChange, region: () => [hs.value, hg.value], onRegion: (s, g, d, note = '') => {
    hs.value = s || ''; hg.value = g || ''; hd.value = d || '';
    chip.textContent = s ? `주소구분: ${regionLabel(s, g, d)}${note}` : '지역을 알 수 없습니다. 주소 검색을 눌러 주세요.';
    chip.className = s ? 'sub' : 'sub o';
  } });
}

// 센터명 칸에 주소를 적었는지(도로명·지번 + 번호), 자동으로 넣은 지역 이름인지(예: 경기 이천시 부발읍)
const IS_ADDRESS = /(로|길|읍|면|동|리|가)\s*(산\s*)?\d/;
const IS_REGION = /^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)( \S+(시|군|구|읍|면|동|가|리))*$/;
const regionName = r => [r.sido, r.sigungu, r.dong].filter(Boolean).join(' ');

/** 센터명 아래 칸: 등록 센터면 주소·담당자 상자, 아니면 따로 저장하는 주소 칸 */
export function addressRow(places, name, address, dis, inputName = '', contact = {}, noContactEdit = false) {
  const known = findPlace(places, name);
  const [road, detail] = known ? ['', ''] : splitAddress(address);
  const base = inputName.replace(/_address$/, ''); // origin / destination (경유지는 이름 없음)
  const nm = k => base ? `name="${base}_contact_${k}"` : '';
  return `<div data-place>${placeBox(places, name, !dis && !noContactEdit)}</div>
    <div class="grid g2" data-pl-ad ${known || !address ? 'hidden' : ''}>
      <label class="field">주소<input class="inp" ${inputName ? `name="${inputName}"` : ''} maxlength="200" value="${esc(road)}" ${dis}></label>
      <label class="field">상세 주소<input class="inp" data-pl-detail maxlength="100" value="${esc(detail)}" placeholder="동·층·호수 등" ${dis}></label>
      <label class="field">현장 담당자<input class="inp" data-pl-cname ${nm('name')} maxlength="50" value="${esc(known ? '' : contact.name || '')}" placeholder="이름" ${dis}></label>
      <label class="field">현장 연락처<input class="inp" data-pl-cphone ${nm('phone')} maxlength="30" inputmode="tel" value="${esc(known ? '' : contact.phone || '')}" placeholder="숫자만 입력" ${dis}></label>
    </div>`;
}
/** 센터명 칸 묶음(box)의 일회성 장소 [담당자, 연락처] (등록 센터면 빈 값) */
export function boxContact(box) {
  const wrap = box.querySelector('[data-pl-ad]');
  if (!wrap || wrap.hidden) return ['', ''];
  return [wrap.querySelector('[data-pl-cname]')?.value.trim() || '', wrap.querySelector('[data-pl-cphone]')?.value.trim() || ''];
}

/** 주소 + 상세 주소 → 한 줄 */
export const joinAddress = (address, detail) => [address, detail].map(x => String(x ?? '').trim()).filter(Boolean).join(' ');
/** 저장된 한 줄 주소를 [도로명 주소(건물번호까지), 상세 주소] 로 나눔. 못 나누면 통째로 주소 */
export function splitAddress(s) {
  s = String(s ?? '').trim();
  // 도로명(…로·길 + 건물번호) 또는 지번(…동·리·가 + 번지)까지가 주소, 나머지는 상세 주소. 건물명 괄호는 주소 쪽
  const m = s.match(/^(.*?\S(?:로|길|동|리|가)\s*(?:산\s*)?\d+(?:-\d+)?(?:\s*\([^)]*\))?)(?=$|[\s,(])[\s,]*(.*)$/);
  return m ? [m[1], m[2].trim()] : [s, ''];
}
/** 센터명 칸 묶음(box)의 [주소, 상세 주소를 붙인 주소] */
export function boxAddress(box) {
  const wrap = box.querySelector('[data-pl-ad]');
  const road = wrap?.querySelector('input:not([data-pl-detail])')?.value.trim() || '';
  return [road, joinAddress(road, wrap?.querySelector('[data-pl-detail]')?.value)];
}

/**
 * 센터명 칸 하나의 동작 (상차지·경유지·하차지 공통)
 * 등록된 센터가 아닌 주소를 넣으면 센터명에는 지역(시도 시군구 읍면동)을, 전체 주소는 아래 주소 칸에 넣음
 */
export function bindPlace(box, places, { onChange, onRegion, region } = {}) {
  const text = box.querySelector('[data-pl-name]'), adWrap = box.querySelector('[data-pl-ad]'), ad = adWrap.querySelector('input:not([data-pl-detail])'), det = adWrap.querySelector('[data-pl-detail]');
  const cn = adWrap.querySelector('[data-pl-cname]'), cp = adWrap.querySelector('[data-pl-cphone]');
  if (!cp.disabled) bindPhone(cp);
  box.querySelectorAll('[data-pc-k=contact_phone]').forEach(bindPhone); // 등록 센터 상자의 연락처 칸
  const show = () => {
    const p = findPlace(places, text.value);
    if (p) { ad.value = ''; det.value = ''; cn.value = ''; cp.value = ''; }
    box.querySelector('[data-place]').innerHTML = placeBox(places, text.value, !text.disabled && !box.closest('[data-no-contact-edit]')); // 수송 단가 창은 담당자 수정 없음
    box.querySelectorAll('[data-pc-k=contact_phone]').forEach(bindPhone);
    adWrap.hidden = !!p || !ad.value.trim();
  };
  const set = (r, note) => { show(); onRegion?.(r.sido, r.sigungu, r.dong, note); onChange?.(); };
  const parse = address => api('/transport/address/parse', { query: { address } }).catch(() => ({}));
  const autoName = () => { const n = text.value.trim(); return !n || IS_REGION.test(n) || IS_ADDRESS.test(n); };
  let t;
  bindSuggest(text, places);
  box.querySelector('[data-addr-search]')?.addEventListener('click', async () => {
    try {
      const r = await searchAddress();
      if (!r || !box.isConnected) return;
      clearTimeout(t);
      const p = findPlace(places, text.value);
      // 주소가 없는 등록 센터는 이름을 두고 지역만 잡음. 직접 지은 이름(예: 홍길동 창고)도 그대로 둠
      if (!p || p.address) {
        if (p || autoName()) text.value = regionName(r) || r.address;
        ad.value = r.address; det.value = '';
      }
      set(r);
      if (!adWrap.hidden) det.focus(); // 검색한 주소 뒤에 동·호수를 바로 적도록
    } catch (e) { fail(e); }
  });
  text.addEventListener('input', () => {
    clearTimeout(t); show();
    const p = findPlace(places, text.value);
    if (p) { set(p, p.memo ? ` · ${p.memo}` : ''); return; }
    if (!text.value.trim()) { ad.value = ''; det.value = ''; set({}); return; }
    if (ad.value.trim()) return; // 주소는 그대로 두고 이름만 고침
    t = setTimeout(async () => {
      const n = text.value, r = onRegion ? await parse(n) : {};
      if (box.isConnected && text.value === n) set(r);
    }, 400);
  });
  text.addEventListener('change', async () => {
    const p = findPlace(places, text.value);
    if (p) { text.value = p.name; return; } // 띄어쓰기만 다르게 적었으면 등록된 센터명으로 맞춤
    const full = text.value.trim();
    if (!IS_ADDRESS.test(full)) return;
    const r = await parse(full);
    if (!box.isConnected || text.value.trim() !== full || !r.sido) return;
    clearTimeout(t);
    [ad.value, det.value] = splitAddress(full); text.value = regionName(r); // "…로 9 2층"처럼 한 번에 적으면 2층은 상세 주소로
    set(r);
  });
  ad.addEventListener('change', async () => {
    const full = ad.value.trim();
    const r = full ? await parse(full) : {};
    if (!box.isConnected || ad.value.trim() !== full) return;
    // 다른 지역 주소로 고쳤으면 지역도 바꿈. 상세 주소만 덧붙였으면 그대로
    const cur = region?.();
    if (r.sido && (!cur || r.sido !== cur[0] || (r.sigungu || '') !== (cur[1] || ''))) {
      if (cur && autoName()) text.value = regionName(r);
      set(r);
    } else { show(); onChange?.(); }
  });
}

/** 등록 센터 찾기: 이름이 같은 곳, 없으면 띄어쓰기·대소문자만 다른 곳 */
/**
 * 센터명 칸 조회 목록: 적은 글자와 비슷한 센터를 "센터명 · 운영사 · 주소"로 보여 주고 골라 넣음 (12-21 사용자 요청)
 * 띄어쓰기·대소문자 무시, 여러 낱말은 모두 들어간 센터만(센터명·운영사·주소·메모에서 찾음). 센터명 앞부분이 맞는 순으로
 */
// 조회용 글자 맞추기: "경기도"·"서울특별시"처럼 시도를 길게 적어도 짧은 이름("경기")과 같게 봄 (12-21 사용자 요청)
const SIDO_LONG = { 서울특별시: '서울', 서울시: '서울', 부산광역시: '부산', 대구광역시: '대구', 인천광역시: '인천', 광주광역시: '광주', 대전광역시: '대전', 울산광역시: '울산', 세종특별자치시: '세종', 경기도: '경기', 강원특별자치도: '강원', 강원도: '강원', 충청북도: '충북', 충청남도: '충남', 전북특별자치도: '전북', 전라북도: '전북', 전라남도: '전남', 경상북도: '경북', 경상남도: '경남', 제주특별자치도: '제주', 제주도: '제주', 부산시: '부산', 대구시: '대구', 인천시: '인천', 대전시: '대전', 울산시: '울산', 세종시: '세종' }; // 광주시는 경기 광주시와 겹쳐 뺌
// 광주·전남 통합특별시 주소는 광주의 5개 구면 광주, 나머지는 전남으로 맞춤 (저장된 주소구분·단가표가 광주/전남)
const mergedGwangju = s => s.replace(/(?:전남광주|광주전남)[가-힣]*특별시(?=\s|$)(\s+([가-힣]+))?/g, (m, rest, gu) => (['동구', '서구', '남구', '북구', '광산구'].includes(gu) ? '광주' : '전남') + (rest || ''));
export const searchText = s => mergedGwangju(String(s || '')).replace(/[가-힣]+(특별시|광역시|특별자치시|특별자치도|도|시)(?=\s|$)/g, m => SIDO_LONG[m] || m).toLowerCase();

// 도로명(신주소)을 위, 지번(구주소)을 아래로 (12-21 사용자 요청). 저장된 주소가 지번이고 다른 표기가 도로명이면 순서만 바꿈
const isRoad = a => /[가-힣0-9](로|길)\s*\d+(?:-\d+)?(?![\d가])/.test(String(a || '').replace(/\([^)]*\)/g, ''));
export function roadFirst(p) {
  const swap = p.address_alt && !isRoad(p.address) && isRoad(p.address_alt);
  return swap ? [p.address_alt, p.address] : [p.address, p.address_alt || ''];
}

export function matchPlaces(places, q, limit = 30) {
  const key = s => searchText(s).replace(/\s+/g, '');
  const words = String(q || '').trim().split(/\s+/).map(key).filter(Boolean);
  if (!words.length) return [];
  const all = key(q);
  return places.map(p => {
    const name = key(p.name), hay = name + '|' + key(p.operator) + '|' + key(p.address) + '|' + key(p.address_alt) + '|' + key(p.address_detail) + '|' + key(p.memo);
    if (!words.every(w => hay.includes(w))) return null;
    const rank = name === all ? 0 : name.startsWith(all) ? 1 : name.includes(all) ? 2 : words.every(w => name.includes(w)) ? 3 : 4;
    return { p, rank };
  }).filter(Boolean).sort((a, b) => a.rank - b.rank || a.p.name.localeCompare(b.p.name, 'ko', { numeric: true })).slice(0, limit).map(x => x.p);
}

/**
 * 센터명을 적으면 맞는 센터 목록이 나오는 입력 칸.
 * onPick: 목록에서 고른 센터를 받음 (운영사까지 같은 센터가 있어도 고른 곳을 알 수 있게)
 * float: 옆으로 넘기는 표 안에서도 잘리지 않게 화면 위에 띄움. 빈칸을 눌러도 목록이 나옴
 */
export function bindSuggest(text, places, float = false, onPick = null) {
  const wrap = text.parentElement;
  if (!float) wrap.style.position = 'relative';
  const list = document.createElement('div');
  list.className = 'pl-suggest';
  list.hidden = true;
  if (float) list.style.cssText = 'position:fixed;right:auto;z-index:1000';
  else wrap.appendChild(list);
  let items = [], on = -1, picking = false;
  const close = () => { list.hidden = true; on = -1; if (float) { list.remove(); window.removeEventListener('scroll', moved, true); } };
  const moved = e => { if (e.target !== list) close(); };
  /** 입력 칸 바로 아래, 아래가 좁으면 위 */
  const place = () => {
    const r = text.getBoundingClientRect(), w = Math.min(Math.max(r.width, 340), window.innerWidth - 16), below = window.innerHeight - r.bottom - 12, up = below < 200 && r.top > below;
    Object.assign(list.style, { width: `${w}px`, left: `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`, top: up ? 'auto' : `${r.bottom + 4}px`, bottom: up ? `${window.innerHeight - r.top + 4}px` : 'auto', maxHeight: `${Math.min(300, up ? r.top - 12 : below)}px` });
    (text.closest('dialog') || document.body).appendChild(list);
    window.addEventListener('scroll', moved, true);
  };
  const mark = i => { on = i; list.querySelectorAll('[data-i]').forEach((el, k) => el.classList.toggle('on', k === on)); list.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); };
  /** 이미 고른 센터와 이름이 같은 다른 센터까지 (base 를 받은 목록만): 칸을 누르면 바꿔 고를 수 있게 */
  const twins = () => { const me = places.find(p => p.base && p.name === text.value.trim()), all = me ? places.filter(p => p.base === me.base) : []; return all.length > 1 ? all : null; };
  const open = (same = null) => {
    if (picking || text.disabled || text.readOnly) return; // 고른 직후의 input 이벤트로 목록이 다시 열리지 않게
    items = same || (float && !text.value.trim() ? places : matchPlaces(places, text.value));
    // 이미 등록 센터명을 정확히 적었고 비슷한 센터가 그것뿐이면 목록을 띄우지 않음
    if (!items.length || (items.length === 1 && items[0].name === text.value.trim())) { close(); return; }
    list.innerHTML = items.map((p, i) => `<div class="pl-opt" data-i="${i}"><b>${esc(p.name)}</b><span class="pl-op${p.operator ? "" : " none"}">${p.operator ? "운영사 · " + esc(p.operator) : "운영사 없음"}</span>
      <span class="pl-ad">${esc(joinAddress(roadFirst(p)[0], p.address_detail) || regionLabel(p.sido, p.sigungu, p.dong))}${roadFirst(p)[1] ? `<br>${esc(roadFirst(p)[1])}` : ''}</span></div>`).join('');
    list.hidden = false; on = -1;
    if (float) place();
  };
  const pick = i => {
    const p = items[i];
    if (!p) return;
    text.value = p.name; close();
    picking = true;
    try {
      text.dispatchEvent(new Event('input', { bubbles: true }));
      text.dispatchEvent(new Event('change', { bubbles: true }));
      onPick?.(p);
    } finally { picking = false; }
  };
  text.addEventListener('input', () => open());
  text.addEventListener('focus', () => { const v = text.value.trim(), same = twins(); if (same) open(same); else if (v ? !(float ? places.some(p => p.name === v) : findPlace(places, v)) : float) open(); });
  text.addEventListener('blur', close);
  text.addEventListener('keydown', e => {
    if (list.hidden) { if (e.key === 'ArrowDown' && text.value.trim()) { open(); e.preventDefault(); } return; }
    if (e.key === 'ArrowDown') { mark(Math.min(on + 1, items.length - 1)); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { mark(Math.max(on - 1, 0)); e.preventDefault(); }
    else if (e.key === 'Enter' && on >= 0) { pick(on); e.preventDefault(); }
    else if (e.key === 'Escape') { close(); e.preventDefault(); e.stopPropagation(); }
  });
  // 누르는 순간 칸에서 초점이 빠져 목록이 닫히지 않게
  list.addEventListener('mousedown', e => e.preventDefault());
  list.addEventListener('click', e => { const el = e.target.closest('[data-i]'); if (el) pick(+el.dataset.i); });
}

/** 적은 글자로 센터 하나를 정함: 이름이 같은 센터, 없으면 이름에 그 글자가 든 센터가 하나뿐일 때. 정할 수 없으면 null */
export function onePlace(places, text) {
  const key = s => String(s).replace(/\s+/g, '').toLowerCase(), q = key(text);
  if (!q) return null;
  const hit = places.filter(p => key(p.name).includes(q));
  return hit.find(p => key(p.name) === q) || (hit.length === 1 ? hit[0] : null);
}

export function findPlace(places, name) {
  const n = String(name || '').trim();
  if (!n) return null;
  const key = s => String(s).replace(/\s+/g, '').toLowerCase();
  return places.find(x => x.name === n) || places.find(x => key(x.name) === key(n))
    // 같은 센터명이 운영사별로 생겨 목록에는 "센터명 (운영사)"로 바뀐 경우: 예전 배차의 센터명은 먼저 등록된 센터로 (서버 idByName 과 같은 기준)
    || places.filter(x => String(x.name).startsWith(n + ' (')).sort((a, b) => a.id - b.id)[0] || null;
}

/**
 * 배차 폼: 고른 센터의 주소·담당자·연락처 상자 (등록된 센터가 아니면 빈 값)
 * 수정 중이고 센터 수정 권한이 있으면 담당자·연락처를 고칠 수 있음 → 배차 저장 때 센터 등록 정보에도 저장 (centerContacts)
 */
export function placeBox(places, name, editable = false) {
  const p = findPlace(places, name);
  if (!p) return '';
  const rows = [['주소', joinAddress(p.address, p.address_detail) || regionLabel(p.sido, p.sigungu, p.dong)]];
  const edit = editable && 'contact_name' in p && can('master.edit');
  if ('contact_name' in p && !edit) rows.push(['담당자', p.contact_name], ['연락처', p.contact_phone]); // 외부 계정에는 담당자가 오지 않음
  const inp = (k, ph, extra = '') => `<input class="inp sm" data-pc-id="${p.id}" data-pc-k="${k}" data-orig="${esc(p[k] || '')}" value="${esc(p[k] || '')}" placeholder="${ph}" maxlength="${k === 'contact_name' ? 50 : 30}" ${extra} style="height:30px">`;
  const edits = edit ? `<span style="color:var(--muted);align-self:center">담당자</span>${inp('contact_name', '이름')}<span style="color:var(--muted);align-self:center">연락처</span>${inp('contact_phone', '숫자만 입력', 'inputmode="tel"')}<span></span><span class="sub">고치면 배차 저장 때 센터 등록 정보에도 저장됩니다</span>` : '';
  return `<div style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--navy-l);font-size:13px">${rows.map(([k, val]) => `<span style="color:var(--muted)">${k}</span><span style="font-weight:600">${val ? esc(val) : '<span class="sub">센터 등록에 없음</span>'}</span>`).join('')}${edits}</div>`;
}

/** 배차 폼에서 고친 등록 센터 담당자·연락처 → [{id, contact_name?, contact_phone?}] (바뀐 칸만, 빈칸으로 지운 것은 센터 값을 지우지 않음) */
export function centerContacts(root) {
  const out = {};
  root.querySelectorAll('[data-pc-id]').forEach(el => {
    const v = el.value.trim();
    if (!v || v === el.dataset.orig) return;
    (out[el.dataset.pcId] ??= { id: Number(el.dataset.pcId) })[el.dataset.pcK] = v;
  });
  return Object.values(out);
}

/** 등록 센터의 [주소, '담당자명 / 연락처'] (없는 값은 뺌) */
export function placeInfo(places, name) {
  const p = findPlace(places, name);
  return p ? [joinAddress(p.address, p.address_detail), [p.contact_name, p.contact_phone].filter(Boolean).join(' / ')].filter(Boolean) : [];
}

/** 상차지·하차지에서 고르는 목록 = 등록된 센터 */
export const placeList = L => L.centers;
