// 거래처 창의 도장 칸 (2027-01-02 사용자). 재고확인증의 (인) 자리에 찍힘. 고르면 바로 저장
import { api, fail, icon, toast } from './core.js';

/** 그림을 작은 PNG 로: 흰 종이 바탕은 투명하게, 도장 둘레의 빈 곳은 잘라냄 */
async function toStamp(file) {
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) throw new Error('도장 그림을 읽지 못했습니다. JPG·PNG 그림을 골라 주세요.');
  const draw = (src, sx, sy, sw, sh, max) => {
    const by = Math.min(1, max / Math.max(sw, sh)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sw * by)); c.height = Math.max(1, Math.round(sh * by));
    c.getContext('2d').drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c;
  };
  const c = draw(img, 0, 0, img.width, img.height, 1200), g = c.getContext('2d'), px = g.getImageData(0, 0, c.width, c.height), d = px.data;
  let clear = false, x1 = c.width, y1 = c.height, x2 = -1, y2 = -1;
  for (let i = 3; i < d.length && !clear; i += 4) clear = d[i] < 250;
  for (let i = 0; i < d.length; i += 4) {
    if (!clear) { const low = Math.min(d[i], d[i + 1], d[i + 2]); if (low > 200) d[i + 3] = Math.max(0, Math.round((245 - low) / 45 * 255)); }
    if (d[i + 3] > 20) { const x = i / 4 % c.width, y = Math.floor(i / 4 / c.width); x1 = Math.min(x1, x); x2 = Math.max(x2, x); y1 = Math.min(y1, y); y2 = Math.max(y2, y); }
  }
  if (x2 - x1 < 20 || y2 - y1 < 20) throw new Error('그림에서 도장을 찾지 못했습니다. 도장이 또렷한 그림을 골라 주세요.');
  g.putImageData(px, 0, 0);
  for (let max = 400; max >= 100; max -= 60) { const url = draw(c, x1, y1, x2 - x1 + 1, y2 - y1 + 1, max).toDataURL('image/png'); if (url.length < 110000) return url; }
  throw new Error('도장 그림이 너무 큽니다. 더 작은 그림을 골라 주세요.');
}

export async function stampBox(box, partner) {
  const at = `/transport/partners/${partner}/stamp`;
  const draw = stamp => {
    box.innerHTML = `<div class="cp-h"><b>도장</b> <span class="sub">재고확인증에 찍힘</span></div><div class="st-row"><div class="st-pic">${stamp ? '<img alt="등록한 도장">' : '<span class="sub">없음</span>'}</div>
      <label class="btn sm">${icon.plus}${stamp ? '바꾸기' : '도장 등록'}<input type="file" accept="image/png,image/jpeg,image/webp" hidden></label>${stamp ? '<button type="button" class="btn sm" data-stamp-del>삭제</button>' : ''}</div>`;
    if (stamp) box.querySelector('img').src = stamp.url;
    const run = async (f, say) => { box.querySelectorAll('input, button').forEach(x => { x.disabled = true; }); try { const r = await f(); toast(say); draw(r.stamp); } catch (e) { fail(e); draw(stamp); } };
    box.querySelector('input').onchange = e => { const f = e.target.files[0]; if (f) run(async () => api(at, { method: 'PUT', body: { image: await toStamp(f) } }), '도장을 등록했습니다.'); };
    box.querySelector('[data-stamp-del]')?.addEventListener('click', () => { if (confirm('등록한 도장을 삭제할까요? 재고확인증에 더 이상 찍히지 않습니다.')) run(() => api(at, { method: 'DELETE' }), '도장을 삭제했습니다.'); });
  };
  try { draw((await api(at)).stamp); } catch (e) { box.textContent = e.message; }
}
