// 고정비 표의 머리글: 업체가 보내는 정산서 양식에 맞춰 칸 이름과 순서를 업체마다 다르게 둠 (12-31 사용자). tests/fixed-layout.test.mjs
/** 기본 칸. amt·vat·sum 은 계산해서 보여 주기만 함. lock 은 숨길 수 없음 */
export const BASE = [ // 순서와 이름은 12-31 사용자. 메모(unit)는 전에 "단위"였음
  { k: 'center', name: '센터명', w: 104 }, { k: 'category', name: '구분', w: 76 }, { k: 'item', name: '품목명', w: 130, lock: true },
  { k: 'serial', name: 'S/N', w: 110, off: true }, { k: 'start_on', name: '시작일', w: 118, off: true }, { k: 'end_on', name: '종료일', w: 118, off: true }, { k: 'qty', name: '수량', w: 56 }, { k: 'unit', name: '메모', w: 84 },
  { k: 'price', name: '단가', w: 100, lock: true }, { k: 'tax', name: '부가세', w: 74 }, { k: 'amt', name: '공급가', w: 80 }, { k: 'vat', name: '세액', w: 80, off: true }, { k: 'sum', name: '합계', w: 92, off: true }, { k: 'note', name: '비고', w: 78 },
];
const base = new Map(BASE.map(c => [c.k, c]));
export const isExtra = k => /^x([1-9]|1[0-2])$/.test(k);
/** 구분마다 처음에 쓸 양식. 업체에 저장한 머리글이 있으면 그것이 먼저 */
export const PRESETS = {
  // KPP 거래명세서(품목명·S/N·시작일·종료일·금액·비고)와 같게, 한 대에 한 줄 (12-31 사용자). 센터명은 센터별 손익에 쓰여 남김
  지게차: { category: '지게차', columns: [['center', '센터명'], ['item', '품목명'], ['serial', 'S/N'], ['start_on', '시작일'], ['end_on', '종료일'], ['price', '금액'], ['note', '비고']].map(([k, name]) => ({ k, name, on: 1 })) },
};

/** 저장한 머리글(없으면 구분 양식, 그것도 없으면 기본)에 빠진 기본 칸을 숨긴 채로 채움 */
export function layoutOf(saved, category = '') {
  const from = saved || PRESETS[category] || { category: '', columns: BASE.map(c => ({ k: c.k, name: c.name, on: c.off ? 0 : 1 })) };
  const seen = new Set(), columns = [];
  for (const c of from.columns) {
    const b = base.get(c.k);
    if (seen.has(c.k) || !(b || isExtra(c.k))) continue;
    seen.add(c.k);
    columns.push({ k: c.k, name: c.k === 'unit' && c.name === '단위' ? '메모' : String(c.name || b?.name || '').trim() || '칸', on: b?.lock || c.on ? 1 : 0 });
  }
  BASE.forEach(b => { if (!seen.has(b.k)) columns.push({ k: b.k, name: b.name, on: b.lock ? 1 : 0 }); });
  return { category: from.category || '', columns };
}
/** 화면에 나올 칸. 숨긴 칸이라도 금액이나 센터별 손익을 바꾸는 값(수량 1 아님, 부가세 별도 아님, 센터)이나 적어 둔 메모·S/N·기간이 있거나 구분이 둘 이상이면 보임 */
export function visible(layout, rows) {
  const kinds = new Set(rows.map(l => l.category || layout.category).filter(Boolean));
  const must = { qty: rows.some(l => !['', '1'].includes(String(l.qty ?? '').replace(/,/g, '').replace(/\.0+$/, ''))), tax: rows.some(l => (l.tax || 'add') !== 'add'), unit: rows.some(l => l.unit), serial: rows.some(l => l.serial), start_on: rows.some(l => l.start_on), end_on: rows.some(l => l.end_on), center: rows.some(l => l.center), category: kinds.size > 1 || !layout.category };
  return layout.columns.filter(c => c.on || must[c.k]).map(c => ({ w: 96, ...base.get(c.k), ...c }));
}
export const nextExtra = columns => Array.from({ length: 12 }, (_, i) => `x${i + 1}`).find(k => !columns.some(c => c.k === k));
/** 규격·모델 칸을 따로 둔 양식이면 견적과 견줄 때 품목 뒤에 붙임 */
export const withSpec = (l, layout) => ({ ...l, item: [l.item, ...layout.columns.filter(c => isExtra(c.k) && /규격|모델|톤수|사양/.test(c.name)).map(c => l.extra?.[c.k])].filter(Boolean).join(' ') });

/** 묶어 적은 줄(수량 4)을 한 대에 한 줄씩. 금액은 그대로이고 S/N 은 첫 줄에만 남김 */
export const canSplit = l => { const n = Number(String(l.qty ?? '').replace(/,/g, '')); return Number.isInteger(n) && n > 1 && n <= 100; };
export const splitRows = rows => rows.flatMap(l => canSplit(l) ? Array.from({ length: Number(String(l.qty).replace(/,/g, '')) }, (_, i) => ({ ...l, qty: 1, extra: { ...l.extra }, serial: i ? '' : l.serial })) : [l]);
/** 그 달 기준 임대 기간: 'over' 달이 시작되기 전에 끝남 / 'soon' 그 달 1일부터 90일 안에 끝남 */
export function term(end, ym) {
  if (!/^\d{4}-\d\d-\d\d$/.test(end || '')) return '';
  const left = (Date.parse(end) - Date.parse(`${ym}-01`)) / 86400000;
  return left < 0 ? 'over' : left <= 90 ? 'soon' : '';
}
