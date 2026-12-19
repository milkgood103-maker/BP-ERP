// 주소 입력: 카카오(다음) 우편번호 검색 + 등록된 센터 선택 → 시도 / 시군구 / 읍면동
import { api, esc } from './core.js';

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
export async function searchAddress() {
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
    bg.addEventListener('click', e => { if (e.target === bg || e.target.closest('[data-x]')) done(null); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(bg);
    new window.daum.Postcode({
      width: '100%',
      height: '100%',
      oncomplete(r) {
        const address = r.roadAddress || r.jibunAddress || r.address;
        done({ address, sido: r.sido, sigungu: r.sigungu || '', dong: r.bname1 || r.bname || '' });
      },
    }).embed(bg.querySelector('[data-post]'), { autoClose: false });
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
export function addrField(side, label, v, places, dis) {
  const text = side === 'origin' ? 'origin' : 'destination';
  const s = v[`${side}_sido`] || '', g = v[`${side}_sigungu`] || '', d = v[`${side}_dong`] || '';
  return `<div class="field" data-addr="${side}">
    <span>${label} 센터명</span>
    <div style="display:flex;gap:6px">
      <input class="inp" name="${text}" value="${esc(v[text])}" placeholder="센터명 또는 주소" list="pl-${side}" ${dis} style="flex:1">
      <button type="button" class="btn sm" data-addr-search style="height:40px" ${dis}>주소 검색</button>
    </div>
    <datalist id="pl-${side}">${places.map(p => `<option value="${esc(p.name)}">${esc(p.address || regionLabel(p.sido, p.sigungu, p.dong))}</option>`).join('')}</datalist>
    <input type="hidden" name="${side}_sido" value="${esc(s)}"><input type="hidden" name="${side}_sigungu" value="${esc(g)}"><input type="hidden" name="${side}_dong" value="${esc(d)}">
    <div data-place>${placeBox(places, v[text])}</div>
    <span class="sub" data-region>${s ? '단가 지역: ' + esc(regionLabel(s, g, d)) : '주소 검색 또는 등록된 센터를 고르면 단가 지역이 잡힙니다'}</span>
  </div>`;
}

export function bindAddr(root, side, places, onChange) {
  const box = root.querySelector(`[data-addr="${side}"]`);
  if (!box) return;
  const text = box.querySelector('input:not([type=hidden])');
  const [hs, hg, hd] = box.querySelectorAll('input[type=hidden]');
  const chip = box.querySelector('[data-region]');
  const info = () => { box.querySelector('[data-place]').innerHTML = placeBox(places, text.value); };
  const set = (s, g, d, note = '') => {
    info();
    hs.value = s || ''; hg.value = g || ''; hd.value = d || '';
    chip.textContent = s ? `단가 지역: ${regionLabel(s, g, d)}${note}` : '지역을 알 수 없습니다. 주소 검색을 눌러 주세요.';
    chip.className = s ? 'sub' : 'sub o';
    onChange?.();
  };
  box.querySelector('[data-addr-search]').onclick = async () => {
    try {
      const r = await searchAddress();
      if (!r) return;
      const keepName = text.value && !/\d/.test(text.value) && places.some(p => p.name === text.value);
      if (!keepName) text.value = r.address;
      set(r.sido, r.sigungu, r.dong, keepName ? '' : '');
    } catch (e) { chip.textContent = e.message; }
  };
  let t;
  text.addEventListener('input', () => {
    clearTimeout(t); info();
    const p = findPlace(places, text.value);
    if (p) { set(p.sido, p.sigungu, p.dong, p.memo ? ` · ${p.memo}` : ''); return; }
    t = setTimeout(async () => {
      if (!text.value.trim()) { set('', '', ''); return; }
      const r = await api('/transport/address/parse', { query: { address: text.value } }).catch(() => ({}));
      set(r.sido, r.sigungu, r.dong);
    }, 400);
  });
  // 띄어쓰기만 다르게 적었으면 등록된 센터명으로 맞춤
  text.addEventListener('change', () => { const p = findPlace(places, text.value); if (p) text.value = p.name; });
}

/** 등록 센터 찾기: 이름이 같은 곳, 없으면 띄어쓰기·대소문자만 다른 곳 */
export function findPlace(places, name) {
  const n = String(name || '').trim();
  if (!n) return null;
  const key = s => String(s).replace(/\s+/g, '').toLowerCase();
  return places.find(x => x.name === n) || places.find(x => key(x.name) === key(n)) || null;
}

/** 배차 폼: 고른 센터의 주소·담당자·연락처 상자 (등록된 센터가 아니면 빈 값) */
export function placeBox(places, name) {
  const p = findPlace(places, name);
  if (!p) return '';
  const rows = [['주소', p.address || regionLabel(p.sido, p.sigungu, p.dong)]];
  if ('contact_name' in p) rows.push(['담당자', p.contact_name], ['연락처', p.contact_phone]); // 외부 계정에는 담당자가 오지 않음
  return `<div style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--navy-l);font-size:13px">${rows.map(([k, val]) => `<span style="color:var(--muted)">${k}</span><span style="font-weight:600">${val ? esc(val) : '<span class="sub">센터 등록에 없음</span>'}</span>`).join('')}</div>`;
}

/** 등록 센터의 [주소, '담당자명 / 연락처'] (없는 값은 뺌) */
export function placeInfo(places, name) {
  const p = findPlace(places, name);
  return p ? [p.address, [p.contact_name, p.contact_phone].filter(Boolean).join(' / ')].filter(Boolean) : [];
}

/** 상차지·하차지에서 고르는 목록 = 등록된 센터 */
export const placeList = L => L.centers;
