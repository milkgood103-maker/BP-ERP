// 휴대폰 위치: 부른 순간에 한 번만 확인 (따라다니며 기록하지 않음)
import { inAndroidApp } from './mobile.js';

const WHY = {
  1: '위치 권한이 꺼져 있습니다. 휴대폰 설정에서 이 앱(또는 사파리)의 위치를 허용해 주세요.',
  2: '지금 위치를 찾지 못했습니다. 휴대폰의 위치(GPS)가 켜져 있는지 확인해 주세요.',
  3: '위치를 찾는 데 시간이 오래 걸립니다. 창가나 바깥에서 다시 해 주세요.',
};
/** { lat, lng, accuracy, mock }. 안 되면 안내 문구를 담은 오류 */
export function position() {
  return new Promise((ok, no) => {
    if (!navigator.geolocation) { no(new Error('이 브라우저는 위치를 알려 주지 않습니다.')); return; }
    navigator.geolocation.getCurrentPosition(
      async p => ok({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy), mock: await isMock() }),
      e => no(new Error(WHY[e.code] || WHY[2])),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  });
}
/** 안드로이드 앱만: 방금 받은 위치가 '가짜 위치' 앱에서 온 것인지 휴대폰에 물어봄 */
function isMock() {
  if (!inAndroidApp) return Promise.resolve(false);
  return new Promise(ok => {
    const t = setTimeout(() => ok(false), 1500);
    window.bpMock = v => { clearTimeout(t); ok(v === true); };
    location.href = 'bperp://mock';
  });
}
export const far = m => m == null ? '' : m >= 1000 ? `${(m / 1000).toFixed(1)}km` : `${m}m`;

/** 이 휴대폰을 알아보는 임의의 값. 같은 휴대폰으로 여러 사람이 찍는지와, 전에 로그인한 기기인지 확인하는 데만 씀 */
export function deviceId() {
  let id = localStorage.getItem('bp_device');
  if (!/^[a-f0-9]{32}$/.test(id || '')) {
    id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('bp_device', id);
  }
  return id;
}
