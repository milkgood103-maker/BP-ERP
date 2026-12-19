// 주소 입력: 카카오(다음) 우편번호 검색 + 자주 쓰는 장소 선택 → 시도 / 시군구 / 읍면동
import { api, esc } from './core.js';

const POSTCODE_SDK = 'https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
let sdk = null;
function loadSdk() {
  if (window.daum?.Postcode) return Promise.resolve();
  sdk ??= new Promise((res, rej) => { const s = document.createElement('script'); s.src = POSTCODE_SDK; s.onload = res; s.onerror = () => { sdk = null; rej(new Error('주소 검색을 불러오지 못했습니다.')); }; document.head.appendChild(s); });
  return sdk;
}

/** 주소 검색 창 → { address, sido, sigungu, dong } */
export async function searchAddress() {
  await loadSdk();
  return new Promise(resolve => {
    new window.daum.Postcode({
      oncomplete(r) {
        const address = r.roadAddress || r.jibunAddress || r.address;
        resolve({ address, sido: r.sido, sigungu: r.sigungu || '', dong: r.bname1 || r.bname || '' });
      },
      onclose(state) { if (state === 'FORCE_CLOSE') resolve(null); },
    }).open({ popupTitle: '주소 검색' });
  });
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
    <span>${label}</span>
    <div style="display:flex;gap:6px">
      <input class="inp" name="${text}" value="${esc(v[text])}" placeholder="장소명 또는 주소" list="pl-${side}" ${dis} style="flex:1">
      <button type="button" class="btn sm" data-addr-search style="height:40px" ${dis}>주소 검색</button>
    </div>
    <datalist id="pl-${side}">${places.map(p => `<option value="${esc(p.name)}">${esc(p.address || regionLabel(p.sido, p.sigungu, p.dong))}</option>`).join('')}</datalist>
    <input type="hidden" name="${side}_sido" value="${esc(s)}"><input type="hidden" name="${side}_sigungu" value="${esc(g)}"><input type="hidden" name="${side}_dong" value="${esc(d)}">
    <span class="sub" data-region>${s ? '단가 지역: ' + esc(regionLabel(s, g, d)) : '주소 검색 또는 자주 쓰는 장소를 고르면 단가 지역이 잡힙니다'}</span>
  </div>`;
}

export function bindAddr(root, side, places, onChange) {
  const box = root.querySelector(`[data-addr="${side}"]`);
  if (!box) return;
  const text = box.querySelector('input:not([type=hidden])');
  const [hs, hg, hd] = box.querySelectorAll('input[type=hidden]');
  const chip = box.querySelector('[data-region]');
  const set = (s, g, d, note = '') => {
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
    clearTimeout(t);
    const p = places.find(x => x.name === text.value.trim());
    if (p) { set(p.sido, p.sigungu, p.dong, p.memo ? ` · ${p.memo}` : ''); return; }
    t = setTimeout(async () => {
      if (!text.value.trim()) { set('', '', ''); return; }
      const r = await api('/transport/address/parse', { query: { address: text.value } }).catch(() => ({}));
      set(r.sido, r.sigungu, r.dong);
    }, 400);
  });
}

/** 장소를 고르는 목록: 우리 센터 + 자주 쓰는 장소 */
export function placeList(L) {
  return [
    ...L.centers.map(c => ({ ...c, name: c.name, kind: 'center' })),
    ...(L.places || []),
  ];
}
