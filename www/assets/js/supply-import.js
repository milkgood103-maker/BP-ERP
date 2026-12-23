// 구글 시트 "비품 구매 요청 리스트"(.xlsx) 읽기. 달마다 한 시트(1월~12월), 머리글은 '구매요청일' 이 있는 줄
const COLS = { asked_on: '구매요청일', center: '센터명', asked_by: '신청자', bill: '청구처', item: '품목명', qty: '수량', note: '비고', url: '구매URL', bought_on: '구매일', shop: '쇼핑몰', buy_qty: '수량', price: '구매가액', shipping: '배송비', buy_note: '비고' };
const squash = s => String(s ?? '').replace(/\s+/g, '');
const clean = s => String(s ?? '').trim();

/** 엑셀 날짜 숫자(46171), "2026/05/28(목)", "2026-05-28" → YYYY-MM-DD */
export function toDate(v) {
  const s = clean(v);
  const m = s.match(/^(20\d\d)[./-]\s*(\d{1,2})[./-]\s*(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  const n = Number(s);
  return s && n > 40000 && n < 60000 ? new Date(Math.round((Math.floor(n) - 25569) * 864e5)).toISOString().slice(0, 10) : '';
}
/** 숫자 칸: "-" 나 빈칸은 없음. 3.0 → 3 */
const toNum = v => { const n = Number(clean(v).replace(/,/g, '')); return clean(v) && Number.isFinite(n) ? Math.round(n) : null; };
/** 이름 비교용. 시트에 조이웍스앤코·조이웍스엔코가 섞여 있어 앤·엔은 같게 봄 */
export const nameKey = s => squash(s).replace(/\(주\)|㈜|주식회사/g, '').replace(/엔/g, '앤').toLowerCase();

/** 시트 줄 → { rows, bad }. 상태: 구매일이나 금액이 있거나 "도착·전달 완료"라고 적었으면 도착, "탈락"이면 구매 안 함, 아니면 구매 대기 */
export function parseSupplies(book) {
  const rows = [], bad = [], seen = {};
  for (const sheet of book) {
    const at = sheet.rows.findIndex(r => r.some(c => squash(c) === COLS.asked_on) && r.some(c => squash(c) === COLS.item) && r.some(c => squash(c) === COLS.bought_on)); // 고르는 목록인 '마스터' 탭에는 구매일이 없음
    if (at < 0) continue;
    const heads = sheet.rows[at].map(squash), col = {};
    // '수량'·'비고'는 요청과 구매에 하나씩: 구매일 칸을 기준으로 앞뒤에서 찾음
    const mid = heads.indexOf(COLS.bought_on);
    for (const [k, name] of Object.entries(COLS)) col[k] = heads.findIndex((h, i) => h === name && ['bought_on', 'shop', 'buy_qty', 'price', 'shipping', 'buy_note'].includes(k) === i >= mid);
    sheet.rows.slice(at + 1).forEach((r, i) => {
      const get = k => col[k] < 0 ? '' : clean(r[col[k]]);
      if (!get('asked_on') && !get('item')) return;
      const where = `${sheet.name} ${at + i + 2}행`, buyNote = get('buy_note');
      const x = { at: where, asked_on: toDate(get('asked_on')), raw_center: get('center'), asked_by: get('asked_by'), bill: get('bill'), item: get('item'), qty: toNum(get('qty')), note: get('note').replace(/^(\d+)\.0$/, '$1'),
        url: /^https?:\/\/[^\s"<>]+$/i.test(get('url')) ? get('url') : '', bought_on: toDate(get('bought_on')), shop: '', buy_qty: null, price: toNum(get('price')), shipping: toNum(get('shipping')), buy_note: buyNote };
      if (get('url') && !x.url) x.note = [x.note, get('url')].filter(Boolean).join(' / '); // 주소 칸에 적은 설명
      const miss = [!x.asked_on && '구매요청일', !x.raw_center && '센터명', !x.asked_by && '신청자', !x.item && '품목명'].filter(Boolean);
      if (miss.length) { bad.push(`${where}: ${miss.join('·')} 없음`); return; }
      x.status = /탈락/.test(buyNote) ? 'rejected' : x.bought_on || x.price !== null || /도착|전달\s*완료/.test(buyNote) ? 'arrived' : 'wait';
      if (x.status === 'arrived') { x.shop = get('shop'); x.buy_qty = toNum(get('buy_qty')); }
      const same = [x.asked_on, x.raw_center, x.asked_by, x.item, x.note].join('|');
      x.n = seen[same] = (seen[same] ?? -1) + 1;
      rows.push(x);
    });
  }
  return { rows, bad };
}

/** 시트의 청구처 이름 → '' (당사 부담) / 고객사 번호 / 'name:이름' (거래처에 없어 이름만 적음) */
export function guessBills(names, customers) {
  const last = {};
  for (const n of names) last[nameKey(n)] = n;
  return Object.fromEntries(names.map(n => {
    if (!n || /아껴써라|bp프렌즈/i.test(squash(n))) return [n, ''];
    const c = customers.find(c => nameKey(c.name) === nameKey(n));
    return [n, c ? String(c.id) : `name:${last[nameKey(n)]}`];
  }));
}
/** 시트의 센터명 → 우리 센터명. 박곡리센터는 백암센터의 예전 이름(시트의 '백암센터' 탭이 박곡리센터 줄을 더함) */
export const guessCenter = name => squash(name) === '박곡리센터' ? '백암센터' : name;
