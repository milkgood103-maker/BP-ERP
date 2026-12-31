/* 고정비 연도별 현황의 전월 대비 증감률 (12-31 사용자). 화면 없음, 시험 tests/fixed-year.test.mjs
   견줄 수 없는 달에 비율을 지어내지 않음: 두 달 모두 금액이 있고 업체(합계는 구분까지)가 같을 때만 냄 */
export const prevMonth = ym => { const [y, m] = ym.split('-').map(Number); return m > 1 ? `${y}-${String(m - 1).padStart(2, '0')}` : `${y - 1}-12`; };

/** rows: 서버의 categories·fees·qty 에 지난해 12월(prev)을 더한 것. 돌려주는 값은 null(빈칸) | { pct } | { skip, why } */
export function yearDelta({ categories, fees, qty }) {
  const won = new Map(), firms = new Map(), names = new Map();
  categories.forEach(x => { won.set(`${x.k}|${x.ym}`, x.won); names.set(x.k, x.name); });
  fees.forEach(x => won.set(`${x.k}|${x.fee}|${x.ym}`, x.won));
  qty.filter(x => x.won > 0).forEach(x => { const k = `${x.category}|${x.ym}`; if (!firms.has(k)) firms.set(k, new Map()); firms.get(k).set(String(x.k), x.firm); });
  const pct = (now, was) => now > 0 && was > 0 ? { pct: (now - was) / was * 100 } : null;
  /* 한쪽 달에만 있는 것들의 이름 */
  const gap = (a, b, one, other) => [...[...a].filter(([k]) => !b.has(k)).map(([, n]) => `${n} ${one} 없음`), ...[...b].filter(([k]) => !a.has(k)).map(([, n]) => `${n} ${other} 없음`)];
  const firmGap = (k, ym) => gap(firms.get(`${k}|${ym}`) || new Map(), firms.get(`${k}|${prevMonth(ym)}`) || new Map(), '지난달', '이번 달');
  const same = (k, ym, d) => { if (!d) return null; const g = firmGap(k, ym); return g.length ? { skip: '업체 다름', why: g.join(', ') } : d; };
  const cats = ym => new Map([...names].filter(([k]) => won.get(`${k}|${ym}`) > 0));
  return {
    category: (k, ym) => same(k, ym, pct(won.get(`${k}|${ym}`), won.get(`${k}|${prevMonth(ym)}`))),
    fee: (k, fee, ym) => same(k, ym, pct(won.get(`${k}|${fee}|${ym}`), won.get(`${k}|${fee}|${prevMonth(ym)}`))),
    total: ym => {
      const was = prevMonth(ym), a = cats(ym), b = cats(was), sum = m => [...names.keys()].reduce((t, k) => t + (won.get(`${k}|${m}`) || 0), 0);
      const d = pct(sum(ym), sum(was));
      if (!d) return null;
      const g = gap(a, b, '지난달', '이번 달');
      if (g.length) return { skip: '구분 다름', why: g.join(', ') };
      const f = [...a.keys()].flatMap(k => firmGap(k, ym));
      return f.length ? { skip: '업체 다름', why: f.join(', ') } : d;
    },
  };
}

/** 늘면 ▲, 줄면 ▼. 100% 넘으면 소수점 없이. 금액이 남아 있으면 ▼ 100%로 올리지 않음 */
export function deltaText(pct) {
  const v = pct < 0 ? Math.min(-pct, 99.9) : pct, n = v >= 100 ? Math.round(v).toLocaleString('ko-KR') : String(Math.round(v * 10) / 10);
  return n === '0' ? '0%' : `${pct > 0 ? '▲' : '▼'} ${n}%`;
}
