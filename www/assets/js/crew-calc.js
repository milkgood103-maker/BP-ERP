// 설치팀 정산 식과 표 읽기 (화면 없음). 식은 서버의 app/src/Modules/Crew/Calc.php 와 늘 같게 둘 것
export const ADD = ['prepaid', 'missed', 'support', 'defect', 'extra'];
/** 사용자 양식의 칸 순서 (12-30). in = 직접 적는 칸, 나머지는 계산 */
export const COLS = [
  { k: 'prepaid', l: '설치비', in: 1 }, { k: 'missed', l: '지급누락', in: 1 }, { k: 'support', l: '비용지원', in: 1 }, { k: 'defect', l: '취급하자', in: 1 }, { k: 'extra', l: '추가비', in: 1 },
  { k: 'gross', l: '합계' }, { k: 'cod', l: '착불비', in: 1 }, { k: 'fee', l: '수수료', in: 1 }, { k: 'etc', l: '기타', in: 1 },
  { k: 'supply', l: '공급가액' }, { k: 'vat', l: '부가세' }, { k: 'income', l: '기타소득세' }, { k: 'total', l: '합계' }, { k: 'pay', l: '실지급' },
];
export const INPUT = COLS.filter(c => c.in).map(c => c.k);
export const RESULT = COLS.filter(c => !c.in).map(c => c.k);
export const TAX = { vat: '사업자 (부가세 10%)', income: '임시직 (3.3%)', none: '세금 없음' };

/** 0에서 먼 쪽으로 반올림 (PHP round 와 같게) */
const round = v => Math.sign(v) * Math.round(Math.abs(v)) || 0;
export function calc(r) {
  const n = k => Number(r[k]) || 0;
  const gross = ADD.reduce((a, k) => a + n(k), 0), supply = gross - n('fee') - n('etc');
  const vat = r.tax === 'vat' ? round(supply / 10) : 0, income = r.tax === 'income' && supply > 0 ? 0 - round(supply * 33 / 1000) : 0, total = supply + vat + income;
  return { gross, supply, vat, income, total, pay: total - n('cod') };
}
/** 수수료 = 설치금액 × 수수료율 % (12-31 사용자). 서버 Calc::fee 와 같음 */
export const feeOf = (amount, rate) => round(amount * round(rate * 1000) / 100000);
/** 고객사·권역별 내역 → 월 정산의 설치비와 수수료 */
export const fromLines = lines => ({ prepaid: sum(lines, 'amount'), fee: sum(lines, 'fee') });
export const sum = (rows, k) => rows.reduce((a, r) => a + (r[k] || 0), 0);

/** 칸의 글자 → 정수. 빈칸·'-' 는 0, 읽지 못하면 null. (1,000)·△1,000 은 음수 */
export function money(v) {
  let s = String(v ?? '').replace(/[\s,₩원]/g, '');
  if (s === '' || /^[-–—]$/.test(s)) return 0;
  let minus = false;
  const m = s.match(/^\((.+)\)$/) || s.match(/^[△▲](.+)$/);
  if (m) { minus = true; s = m[1]; }
  if (!/^[-+]?\d+(\.\d+)?(e\+?\d+)?$/i.test(s)) return null;
  const n = round(Number(s));
  return minus ? 0 - n : n;
}

const squash = v => String(v ?? '').replace(/\s+/g, '').toLowerCase().replace(/\(주\)|㈜|주식회사/g, '');
const NO = /^(\d+)[.)_-]/;
export const bare = v => squash(v).replace(NO, '');
const no = v => { const m = squash(v).match(NO); return m ? Number(m[1]) : null; };

/** 소속사로 적은 이름을 못 고른 까닭 (12-30 사용자). list = 고를 수 있는 곳, others = 거래처에는 있지만 못 고르는 곳 [{name, full_name, why}] */
export function whyNot(name, list, others) {
  const q = squash(name), names = p => [squash(p.name), squash(p.full_name)], label = p => squash(p.name) === squash(p.full_name) ? p.name : `${p.name}(${p.full_name})`;
  const has = l => l.filter(p => names(p).some(x => x && q && (x.includes(q) || q.includes(x)))), same = l => l.filter(p => names(p).includes(q));
  const show = l => l.slice(0, 3).map(label).join(', ') + (l.length > 3 ? ` 외 ${l.length - 3}곳` : '');
  if (same(list).length) return `"${name}"과(와) 이름이 같은 협력사는 목록에서 눌러 골라 주세요: ${show(same(list))}`;
  const off = same(others).length ? same(others) : has(list).length ? [] : has(others);
  if (off.length) return `${label(off[0])}은(는) 거래처에 있지만 고를 수 없습니다. ${off[0].why}. 거래처 관리에서 고쳐 주세요.`;
  if (has(list).length) return `비슷한 이름의 협력사가 있습니다. 목록에서 눌러 골라 주세요: ${show(has(list))}`;
  return `"${name}"은(는) 거래처에 등록되지 않은 이름입니다. [협력사 등록]으로 먼저 등록해 주세요.`;
}

/** 엑셀에서 복사한 글자 → 줄·칸 */
export const cells = text => String(text).replace(/\r/g, '').split('\n').filter(l => l.trim()).map(l => l.split('\t'));

/** 12-30 사용자가 이름을 바꾸기 전의 머리글. 예전 표도 읽음 */
const OLD = { prepaid: '선불비', extra: '추가공제' };
/** 머리글 이름 → 칸. 합계는 앞의 것이 gross, 뒤의 것이 total */
function heads(row) {
  const at = {};
  row.forEach((v, i) => {
    const s = squash(v);
    if (s === '합계') { if (at.gross == null) at.gross = i; else at.total ??= i; return; }
    const c = COLS.find(c => c.l !== '합계' && (squash(c.l) === s || OLD[c.k] === s || (c.k === 'cod' && /^착불비/.test(s))));
    if (c) at[c.k] ??= i;
  });
  return at.prepaid != null && Object.keys(at).length >= 3 ? at : null;
}

/**
 * 붙여넣은 표 → [{ name, 금액 칸, tax, bad: [읽지 못한 칸], diff: [표의 계산과 다른 칸] }]
 * 머리글이 있으면 이름으로, 없으면 양식 순서로 읽음. 팀 이름은 설치비 바로 앞 칸 (이름 칸을 빼고 복사한 머리글은 한 칸 밀어 맞춤)
 */
export function parse(rows) {
  let at = null, start = 0;
  for (let i = 0; i < Math.min(rows.length, 30) && !at; i++) { at = heads(rows[i]); if (at) start = i + 1; }
  if (at && at.prepaid === 0) at = Object.fromEntries(Object.entries(at).map(([k, i]) => [k, i + 1]));
  at ||= Object.fromEntries(COLS.map((c, i) => [c.k, i + 1]));
  const out = [];
  for (const row of rows.slice(start)) {
    const name = String(row[at.prepaid - 1] ?? '').trim();
    if (!name || /^(총?합계|총계|소계|계)$/.test(squash(name)) || money(name) !== null || heads(row)) continue;
    const got = {}, bad = [];
    for (const c of COLS) {
      if (at[c.k] == null) continue;
      const v = money(row[at[c.k]]);
      if (v === null) bad.push(c.l); else got[c.k] = v;
    }
    const r = { name, bad };
    for (const k of INPUT) r[k] = got[k] || 0;
    r.tax = at.vat == null && at.income == null ? null : got.income ? 'income' : got.vat ? 'vat' : r.prepaid || got.supply ? 'none' : null;
    const mine = calc({ ...r, tax: r.tax || 'vat' });
    r.diff = RESULT.filter(k => at[k] != null && got[k] != null && String(row[at[k]] ?? '').trim() !== '' && (k === 'income' ? Math.abs(got[k]) !== Math.abs(mine[k]) : got[k] !== mine[k]))
      .map(k => ({ k, l: COLS.find(c => c.k === k).l, want: got[k], mine: mine[k] }));
    out.push(r);
  }
  return out;
}

/** 표의 이름 → 등록한 팀. 번호까지 같은 것 먼저, 다음은 번호를 뺀 이름(양쪽 번호가 다르면 다른 사람). 여럿이면 못 고름 */
export function match(name, teams) {
  const names = t => [t.name, t.full_name];
  const exact = teams.filter(t => names(t).some(x => squash(x) === squash(name)));
  if (exact.length === 1) return exact[0];
  const near = teams.filter(t => names(t).some(x => bare(x) === bare(name)) && (no(name) === null || no(t.name) === null || no(name) === no(t.name)));
  return near.length === 1 ? near[0] : null;
}
