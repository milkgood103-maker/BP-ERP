// 휴대폰 로그인 화면의 [아이디·비밀번호 저장] (12-23 사용자)
// 비밀번호는 이 휴대폰에서만 풀 수 있는 키(꺼낼 수 없는 키, IndexedDB)로 암호화해 둠. 서버에는 보내지 않음
const KEY = 'bp_saved_login';
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

/** 저장된 키를 읽음. make 면 없을 때 새로 만듦 */
function cryptoKey(make) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('bp', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => reject(open.error);
    open.onsuccess = async () => {
      const db = open.result;
      const run = (mode, fn) => new Promise((ok, no) => { const r = fn(db.transaction('keys', mode).objectStore('keys')); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
      try {
        let key = await run('readonly', s => s.get('login'));
        if (!key && make) {
          key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
          await run('readwrite', s => s.put(key, 'login'));
        }
        resolve(key);
      } catch (e) { reject(e); } finally { db.close(); }
    };
  });
}

const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };

export const savedId = () => read()?.id || '';
export const forgetLogin = () => localStorage.removeItem(KEY);
/** 비밀번호가 틀리면 비밀번호만 지움 (저장된 틀린 값으로 다시 눌러 잠기지 않게) */
export function forgetPassword() { const id = savedId(); if (id) localStorage.setItem(KEY, JSON.stringify({ id })); }

export async function savedPassword() {
  const s = read();
  if (!s?.pw) return '';
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(s.iv) }, await cryptoKey(false), bytes(s.pw)));
  } catch { return ''; }
}

/** 저장했으면 true. 암호화를 못 하는 휴대폰이면 아이디만 저장 */
export async function saveLogin(id, password) {
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const pw = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptoKey(true), new TextEncoder().encode(password));
    localStorage.setItem(KEY, JSON.stringify({ id, iv: b64(iv), pw: b64(pw) }));
    return true;
  } catch { localStorage.setItem(KEY, JSON.stringify({ id })); return false; }
}
