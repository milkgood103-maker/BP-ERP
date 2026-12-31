// 고정비 계산. 서버의 Settlement/FixedMath.php 와 같은 식이고 같은 tests/fixed-cases.json 으로 시험
const round = v => { const x = Math.round(Math.abs(v) * 1e4) / 1e4; return Math.sign(v) * Math.round(x) || 0; };

/** @returns {[number, number]} [공급가, 부가세(단가에 포함된 것만)] */
export function line(price, qty, tax) {
  const all = round((Number(price) || 0) * (Number(qty) || 0));
  if (tax !== 'in') return [all, 0];
  const supply = round(all / 1.1);
  return [supply, all - supply];
}
/** 부가세 별도 줄은 공급가를 모아 10% (원 미만 버림) */
export function total(lines) {
  let supply = 0, vat = 0, base = 0;
  for (const l of lines) { const [s, v] = line(l.price, l.qty, l.tax); supply += s; vat += v; if (l.tax === 'add') base += s; }
  return { supply, vat: vat + (Math.trunc(base / 10) || 0) };
}
