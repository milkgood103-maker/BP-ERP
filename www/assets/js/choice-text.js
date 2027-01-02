/**
 * 계약 단가 항목을 고르는 목록의 글: 이름 · 단가 · 비고 (2027-01-02 사용자 "계약단가와 같은 것도 노출해줘야 할듯").
 * info = { price, note } (서버 Calc::choiceInfo. 단가를 볼 권한이 없으면 price 가 빈칸). 이름에 이미 적힌 단가(60-S-2164)는 되풀이하지 않음
 */
export function choiceText(name, info) {
  const price = info?.price || '', only = /^([\d,.]+)원$/.exec(price)?.[1].replace(/,/g, '');
  const said = only && String(name).replace(/(\d),(?=\d)/g, '$1').split(/[^\d.]+/).includes(only);
  return [name, said ? '' : price, info?.note].filter(Boolean).join(' · ');
}
