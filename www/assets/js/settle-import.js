// 협력사 정산본 읽기: 시트마다 무슨 항목인지, 어느 열이 무엇인지 짐작하고 줄로 바꿈 (화면 요소를 쓰지 않는 계산만)
// 양식이 협력사마다 달라 짐작한 값은 사람이 고칠 수 있고, 고친 지정은 양식으로 저장해 다시 씀 (12-22 사용자)
import { colName } from './xlsx.js';

export const SECTIONS = { install: '설치비·배송비', transport: '운송비(용차)', handling: '입출고비(상하차)', storage: '보관비(창고)', parcel: '택배비', return: '반품비', etc: '기타 정산', labor: '도급비', statement: '거래명세표(합계 확인용)' };

const DATE = ['시공일', '배송일', '배송확정일', '일자', '날짜', '확정일', '등록일', '접수일'];
/** 주문을 등록한 날 (12-24 사용자). 배송일·집하일과 따로 적고, 정산서 양식의 등록일 칸에 들어감. 계약 기간은 배송일로 봄 */
const REG = ['reg_date', '등록일', ['주문등록일', '등록일', '주문일', '접수일']];
const CUSTOMER = ['화주', '고객사명', '고객사', '거래처명', '거래처'];
const NOTE = ['비고', '기사메모', '메모'];
/** 주문에 적힌 말 (12-24 사용자: 정산 검증에서 보고, 여기에 적힌 말로 세트·배송·등급구분을 정함). 전화번호·비밀번호·동호수는 가려서 보냄 */
const MSG = ['msg', '배송메세지', ['배송메세지', '배송메시지', '배송요청사항', '배송요청', '배송메모', '요청사항', '고객요청', '배송시메세지', '배송시메시지', '전달사항', '배송특이사항', '배송비고', '고객메모', '고객메세지', '고객메시지', '주문메모', '주문메세지', '주문메시지', '배송시요청', '메세지', '메시지']], MEMO = ['memo', '기사메모', ['기사메모', '설치메모', '시공메모', '기사비고', '기사님메모', '기사전달', '기사코멘트', '기사특이사항', '기사전달사항', '배송기사메모', '설치비고', '시공비고', '설치특이사항']];
const REST = ['note', '비고', ['비고', '메모', '특이사항']];
/** 원자료에 구분 칸이 따로 있을 때. "배송구분" 머리글은 주문상태로 쓰는 업체가 많아 직접 고르게 함 */
const SPLIT = [['set', '세트구분', ['세트구분', '세트여부']], ['ship', '배송구분(단순배송 등)', ['단순배송여부', '배송방법', '배송유형']], ['grade', '등급구분', ['등급구분']]];
/** 주문 단위 출고 파일의 칸 (2027-01-02 사용자 "개인정보도 넣어야 해"). 연락처와 상세 주소는 서버에서 암호화해 저장 */
const ORDER = [['mall', '쇼핑몰', ['쇼핑몰', '쇼핑몰명', '판매처', '구매처']], ['status', '주문상태', ['상태', '주문상태', '배송상태', '출고상태']], ['phone', '연락처', ['연락처', '수취인연락처', '휴대폰번호', '전화번호', '연락처1']], ['address', '주소', ['주소', '수취인주소', '배송지']],
  ['ship_by', '배송사', ['배송사', '배송업체', '택배사', '운송사']], ['driver', '배송기사', ['배송기사', '배송기사명', '기사명']]];
/** 받는 분의 것이 아닌 열 */
const NOT_HIS = { phone: /기사|주문자|구매자|담당|보내는|발송|배송사/, address: /기사|주문자|구매자|담당|보내는|발송|출고지|이메일/, driver: /연락처|전화|휴대폰|메모|번호/ };
/** 항목별 칸: [열쇠, 이름, 머리글 후보(앞이 먼저), 꼭 필요한지] */
export const FIELDS = {
  install: [
    ['date', '시공일·배송일', DATE], REG, ['customer', '고객사명', CUSTOMER], ['order_no', '주문번호', ['고객사주문번호', '주문번호', '오더번호', 'AL오더', '오더']], ['order_no2', '다른 주문번호', ['AL오더', '오더번호', '주문번호']],
    ['recipient', '수취인', ['수취인', '고객명', '받는분', '수령인', '성명']], ['address', '주소', ['주소', '배송지']],
    ['item_code', '품목코드', ['상품코드', '품목코드', '모델코드', '모델명']], ['item', '품목명', ['상품명', '품목명', '품목', '제품명'], true], ['type', '유형', ['유형', '품목유형', '정산등급']], ['qty', '수량', ['수량', '출고수량']],
    ['order_type', '주문유형', ['주문유형', '등록구분', '오더구분']], ['status', '주문상태', ['주문상태', '배송구분', '배송상태', '상태']],
    ['rate', '청구율', ['업체청구', '청구율', '청구비율', '요율']], ['unit', '단가', ['배송비청구단가', '배송비단가', '설치단가', '설치비단가', '시공단가', '단가']], ['amount', '금액', ['배송비청구합', '설치합계', '설치비합계', '청구합계', '청구합', '합계금액', '금액', '합계']],
    ['region_fee', '권역비', ['권역비']], ['ladder', '사다리차', ['사다리']], ['lift', '양중비', ['양중', '계단배송']], ['lower', '내림서비스', ['내림']], ['toll', '통행료', ['통행료', '도선료']], ['bs', 'BS비용', ['BS비용', 'BS']], ['other', '기타비용', ['기타비용', '추가비']],
    ['cod', '착불비(현금수금)', ['착불비', '현금수금', '착불']], ['team', '설치팀(시공기사)', ['시공기사', '설치기사', '설치팀명', '설치팀', '시공팀', '기사명', '배송기사']], MSG, MEMO, REST, ...SPLIT,
  ],
  transport: [['date', '일자', ['상차일', ...DATE]], ['customer', '고객사명', CUSTOMER], ['ton', '톤수', ['톤급', '톤수', '차량톤수', '차종', '차량']], ['from', '상차지', ['상차지', '출발지']], ['via', '경유지', ['경유지', '경유', '경유1', '경유지1']], ['to', '하차지', ['하차지', '도착지']], ['qty', '대수', ['대수', '회전수']], ['unit', '단가', ['단가']],
    ['amount', '금액', ['운송임', '운송비', '운임', '합계금액', '금액', '합계']], ['other', '추가비', ['추가비', '경유비', '기타비용']], ['note', '비고', NOTE]],
  handling: [['date', '일자', ['입고일자', '입고일', '출고일', ...DATE, '입고예정일', '입고예정일자']], ['reg_date', '등록일·주문수집일', ['주문수집일', '주문수집일자', ...REG[2]]], ['fix_date', '확정일', ['확정일', '확정일자', '출고확정일']], ['order_no', '주문번호', ['주문번호', '고객사주문번호', '출고번호']], ['order_no2', '오더번호', ['오더번호', 'AL오더']],
    ['recipient', '고객명', ['고객명', '수화주명', '수하인명', '수취인', '받는분']], ['item_code', '품목코드', ['품목코드', '상품코드']], ['item', '품목명', ['품목명', '품목', '상품명', '제품명', '품명', '자재명']], ['kind', '구분', ['구분']], ['reg_kind', '등록구분', ['등록구분']], ['ship_kind', '배송구분', ['배송구분']], ['size', '기타', ['CONT/용차크기', '용차크기', '크기', '규격', '사용기준']], ['load', '수작업여부', ['벌크/팔레트', '수작업여부', '벌크', '적재기준']],
    ['center', '센터·납품처', ['센터명', '센터', '납품처', '물류센터', '지점', '지점명', '입고점']], ['type', '내역 (쿠팡-밀크런 등)', ['내역', '출고내역', '출고처구분']], ['qty', '수량', ['수량', '주문수량']], ['plt', 'PLT 수량', ['PLT수량', '파렛트수량', '파레트수량', '팔레트수량']], ['per_plt', '1파렛트 적재량', ['적재량']], ['ea', '단위', ['단위']],
    ['unit', '단가', ['상하차비단가', '단가']], ['amount', '금액', ['합계금액', '금액', '상하차비합계', '합계', '상하차비']], ['msg', '배송메세지·요구사항', ['요구사항', '고객요구사항', ...MSG[2]]], MEMO, REST,
    ...ORDER,
    ['customer', '고객사명', CUSTOMER]], // 2027-01-02 사용자: 입출고비의 고객사 칸을 고객명(납품받는 곳)으로. 고객사를 가르는 칸은 맨 뒤에 두고 이름은 모든 자료에서 "고객사명"
  storage: [['center', '센터', ['센터', '센터명', '보관센터', '창고명', '물류센터']], ['date', '입고일', ['입고일', '시작일', ...DATE]], ['customer', '고객사명', CUSTOMER], ['days', '추가 사용일', ['추가사용일', '사용일수', '일수']], ['qty', '평수·파렛트 수', ['사용평수', '평수', 'PLT수량', 'PLT']], ['stock', '재고 수량', ['실사수량', '재고수량', '당월재고', '양품', '수량']], ['per_plt', '1파렛트 적재량', ['적재량']], ['unit', '단가', ['창고비단가', '보관비단가', '보관단가', '단가', '임대료']], ['amount', '금액', ['창고비합계', '보관비합계', '합계금액', '금액', '합계', '창고비', '보관비']], ['item_code', '품목코드', ['품목코드', '상품코드', '코드']], ['item', '구분·품목명', ['구분', '품목명', '품목', '센터', '코드명']], ['note', '비고', NOTE]],
  parcel: [['date', '일자', ['집하일', '발송일', ...DATE]], REG, ['customer', '고객사명', CUSTOMER], ['order_no', '운송장번호', ['운송장번호', '송장번호', '주문번호']], ['recipient', '받는 분', ['수하인명', '고객명', '수취인', '받는분']], ['address', '주소', ['주소', '수하인주소']], ['item_code', '품목코드', ['품목코드', '상품코드']], ['item', '품목명', ['품목명', '상품명', '품목']], ['size', '세변합·운임타입', ['세변합', 'BCR합계', '운임타입']],
    ['qty', '수량', ['박스수량', '수량']], ['rate', '청구율', ['청구율']], ['unit', '단가', ['택배단가', '기본운임', '단가']], ['amount', '금액', ['택배비합계', '운임합계', '운임료', '합계금액', '금액', '합계', '운임']], ['other', '기타비용 (금액에 든 제주·도서 추가 운임)', ['기타운임계', '기타운임']], ['levy', '기타비용에서 뺄 사회적합의금', ['사회적합의금']], ['pay', '지불조건 (신용·착불)', ['지불조건', '운임지불조건', '지불방법', '지급조건', '결제조건', '결제구분', '운임구분', '신용구분', '선착불', '선착불구분']], MSG, MEMO, REST, ...SPLIT],
  etc: [['date', '일자', DATE], REG, ['customer', '고객사명', CUSTOMER], ['item', '내용', ['품목', '항목', '내용', '적요', '구분'], true], ['qty', '수량', ['수량']], ['unit', '단가', ['단가']], ['amount', '금액', ['합계금액', '공급가', '금액', '합계'], true], ['note', '비고', NOTE]],
};
// 칸이 같은 카테고리
FIELDS.return = FIELDS.parcel;
FIELDS.labor = FIELDS.etc;
const NUM = new Set(['qty', 'rate', 'unit', 'amount', 'cod', 'days', 'ladder', 'lift', 'lower', 'toll', 'region_fee', 'bs', 'other', 'levy', 'stock', 'per_plt', 'plt']);
export const EXTRA_KEYS = ['region_fee', 'ladder', 'lift', 'lower', 'toll', 'bs', 'other'];

export const squash = v => String(v ?? '').replace(/\s+/g, '').toLowerCase();
/** 업체 이름 비교: 띄어쓰기·대소문자·(주) 무시 (서버 Calc::plain 과 같음) */
export const plain = v => squash(v).replace(/\(주\)|㈜|주식회사/g, '');

/** 엑셀은 긴 번호를 2.02E+15 처럼 저장하기도 하므로 숫자로 풀어 씀 */
export function cellText(v) {
  const s = String(v ?? '').trim();
  return /^-?\d(\.\d+)?E\+?\d+$/i.test(s) && Number.isSafeInteger(Number(s)) ? String(Number(s)) : s;
}
/** 숫자 칸. 숫자가 아니면 null */
export function cellNum(v) {
  const s = String(v ?? '').replace(/[,\s₩원]/g, '').replace(/^\((.+)\)$/, '-$1');
  if (s === '' || s === '-') return null;
  if (/^-?\d+(\.\d+)?%$/.test(s)) return Number(s.slice(0, -1)) / 100;
  return Number.isFinite(Number(s)) ? Number(s) : null;
}
/** 20261013, 2026.10.13, 2026-10-13 09:00, 엑셀 날짜 번호 → 2026-10-13. 모르면 '' */
export function cellDate(v) {
  const s = String(v ?? '').trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 864e5).toISOString().slice(0, 10);
  const m = /^(20\d\d)[-./년\s]*(\d{1,2})[-./월\s]*(\d{1,2})/.exec(s) && (/^(20\d\d)(\d\d)(\d\d)/.exec(s) || /^(20\d\d)[-./년\s]+(\d{1,2})[-./월\s]+(\d{1,2})/.exec(s));
  if (!m) return '';
  const d = new Date(Date.UTC(+m[1], m[2] - 1, +m[3]));
  return d.getUTCMonth() === m[2] - 1 && d.getUTCDate() === +m[3] ? d.toISOString().slice(0, 10) : '';
}

/** 메모에 섞인 전화번호, 현관 비밀번호, 동·호수 가리기 (서버 SettlementController::mask 와 같음) */
export const mask = v => v
  .replace(/(?<!\d)(?:\+?82[-. ]?0?|0)(?:1[016789]|2|[3-6]\d|70|50\d)[-.) ]*\d{3,4}[-. ]*\d{4}(?!\d)/g, '***')
  .replace(/((?:비번|비밀번호|패스워드|현관|출입|공동|경비|열쇠|도어락|번호키)[^\d#*]{0,12})[\d#*][\d#* ]{2,}/g, '$1***')
  .replace(/[#*]\s*\d{3,}[#*]?|\d{3,}\s*[#*]/g, '***')
  .replace(/\d+\s*동\s*\d+\s*호|\d{2,}\s*호(?![가-힣])/g, '***');

/** 화면에서 보는 주소: 도로명·지번의 번호까지만. 동·호수와 건물 이름은 서버로 보내지 않음 (서버 SettlementController::street 와 같음) */
export const street = raw => {
  const v = raw.trim().replace(/\s+/g, ' ');
  const m = /^.*?(?:로|길|(?<=[가-힣])(?<!\s[가나다라마바사아자차])동|리|가|읍|면) ?(?:지하 ?|산 ?)?\d+(?:-\d+)?(?:번지)?(?=[ ,(]|$)/.exec(v);
  return mask(m ? m[0] : v.split(' ').slice(0, 3).join(' '));
};

/** 주문번호 칸에 전화번호를 적는 업체가 있음. 전화번호는 저장하지 않으므로 다른 주문번호 → 고객명과 뒤 네 자리로 바꿈 (서버 SettlementController::orderNo 와 같음) */
export const isPhone = v => (/^(\+?82[-. ]?)?0?1[016789][-. ]?\d{3,4}[-. ]?\d{4}$/.test(v) && /^(\+|0|82)|[-. ]/.test(v))
  || /^(\+?82[-. ]?\(?0?|\(?0)(2|3[1-3]|4[1-4]|5[0-5]\d?|6[1-4]|70)\)?[-. ]?\d{3,4}[-. ]?\d{4}$/.test(v) // 유선·인터넷·안심번호
  || /^(15(22|33|44|66|77|88|99)|16(00|11|22|33|44|55|61|66|70|88|99)|18(00|11|33|44|55|66|77|99))[-. ]\d{4}$/.test(v); // 대표번호
const orderNo = r => !isPhone(r.order_no) ? r.order_no : r.order_no2 && !isPhone(r.order_no2) ? r.order_no2 : `${r.recipient || ''} ${r.order_no.slice(-4)}`.trim();

/** 반품 줄인지: 한 칸에 반품·회송·회수라고만 적힌 줄 (12-22 사용자: 택배비와 반품비를 나눔). 머리글 없는 칸에 적는 업체도 있어 모든 칸을 봄 */
export const isReturn = c => typeof c === 'string' && /^(반품|회송|회수)(비|건|택배|출고)?$/.test(c.replace(/\s+/g, ''));
export const isReturnRow = cells => cells.some(isReturn);

/** 시트 이름으로 항목 짐작 */
export function guessSection(name) {
  const n = squash(name);
  if (/명세|청구서/.test(n)) return 'statement';
  if (/용차|운송|수송|배차|간선/.test(n)) return 'transport';
  if (/상하차|입출고|입고|출고/.test(n)) return 'handling';
  if (/창고|보관|임대|재고/.test(n)) return 'storage';
  if (/반품/.test(n)) return 'return';
  if (/택배/.test(n)) return 'parcel';
  if (/도급/.test(n)) return 'labor';
  if (/배송|설치|시공/.test(n)) return 'install';
  if (/기타|패널티|변제/.test(n)) return 'etc';
  return '';
}

/** 머리글 줄에서 칸마다 열 찾기: 똑같은 이름 → 그 글자로 시작 → 그 글자가 들어감. 한 열은 한 번만 */
export function guessCols(section, header) {
  const heads = (header || []).map(squash), cols = {}, used = new Set();
  const tests = [(h, w) => h === w, (h, w) => h.startsWith(w), (h, w) => h.includes(w)];
  for (const test of tests) for (const [key, , words] of FIELDS[section]) {
    if (key in cols) continue;
    for (const w of words.map(squash)) {
      const i = heads.findIndex((h, j) => h && !used.has(j) && test(h, w) && !NOT_HIS[key]?.test(h));
      if (i >= 0) { cols[key] = i; used.add(i); break; }
    }
  }
  if (section === 'handling' && cols.qty == null && cols.plt != null) { cols.qty = cols.plt; delete cols.plt; } // 수량 열이 파레트 수뿐인 파일은 전처럼 그 수량으로
  // 날짜 열이 등록일 하나뿐이면 일자와 등록일에 함께 씀
  if (FIELDS[section].some(f => f[0] === 'reg_date') && cols.date != null && cols.reg_date == null && REG[2].some(w => heads[cols.date].includes(w))) cols.reg_date = cols.date;
  return cols;
}

/**
 * 품목명·품목코드 열이 비지 않게 (2027-01-02: 저장한 양식이나 빈 열 때문에 출고 122건이 품목명 없이 올라감). 이미 지정한 열에 글이 있으면 그대로 두고,
 * 열이 없거나 그 열이 모두 비었으면 머리글이 맞고 글이 적힌 다른 열 → 품목명은 품목코드마다 글이 하나씩만 붙은 열
 */
export function findItem(s) {
  if (!s.section || s.daily || !FIELDS[s.section]) return;
  const body = s.rows.slice(s.header + 1), heads = (s.rows[s.header] || []).map(squash), has = i => body.some(r => cellText(r[i])), words = k => (FIELDS[s.section].find(f => f[0] === k)?.[2] || []).map(squash);
  for (const k of ['item_code', 'item']) {
    if (!words(k).length || (s.cols[k] != null && has(s.cols[k]))) continue;
    const other = k === 'item' ? 'item_code' : 'item', user = i => Object.keys(s.cols).find(x => s.cols[x] === i), free = i => i !== s.cols[other] && !words(other).includes(heads[i]) && has(i);
    let at = heads.findIndex((h, i) => h && free(i) && words(k)[0] === h); // "품목명"·"품목코드"라고 적힌 열은 다른 칸으로 잘못 골라 둔 것이어도 가져옴
    if (at < 0) for (const w of words(k)) if ((at = heads.findIndex((h, i) => h === w && free(i) && !user(i))) >= 0) break;
    if (at < 0 && k === 'item' && s.section === 'handling' && s.cols.item_code != null) at = heads.findIndex((h, i) => {
      if (!h || user(i) || !free(i)) return false;
      const name = new Map(), codes = new Map();
      for (const r of body) { const c = cellText(r[s.cols.item_code]), v = cellText(r[i]); if (!c || r.some(x => TOTAL.test(squash(x)))) continue; if (!/[가-힣a-z]{2}/i.test(v) || (name.has(c) && name.get(c) !== v) || (codes.has(v) && codes.get(v) !== c)) return false; name.set(c, v); codes.set(v, c); }
      return name.size >= 3;
    });
    if (at < 0) continue;
    const was = user(at);
    if (was) delete s.cols[was];
    s.cols[k] = at;
  }
}

/** 일자로 쓸 열의 순서. 출고는 실제로 나간 날, 입고는 들어온 날에 가까운 것부터 */
const DAYS = ['입고일자', '입고일', '출고일', '출고일자', '배송일', '배송일자', '배송완료일', '일자', '날짜', '배송확정일', '확정일', '확정일자', '출고확정일', '지정일', '출고예정일', '배송예정일', '입고예정일', '입고예정일자', '등록일', '접수일', '주문수집일', '주문수집일자'];
/** 날짜가 적힌 열. 머리글이 날짜를 뜻하고 적힌 값의 80% 이상이 날짜인 열만 */
export function dayCols(s) {
  const body = s.rows.slice(s.header + 1), rank = h => { const i = DAYS.indexOf(h); return i < 0 ? 99 : i; };
  return (s.rows[s.header] || []).map((h, i) => ({ i, h: squash(h) })).filter(({ i, h }) => {
    if (!/(일|일자|일시|날짜|date)$/.test(h) || /생일|제조|유통|소비|만료/.test(h)) return false;
    const all = body.map(r => cellText(r[i])).filter(Boolean);
    return all.length > 0 && all.filter(v => cellDate(v)).length >= all.length * .8;
  }).sort((a, b) => rank(a.h) - rank(b.h)).map(x => x.i);
}
export const dated = s => s.cols.date != null && s.rows.slice(s.header + 1).some(r => cellDate(cellText(r[s.cols.date])));
/** 입출고비의 일자 열이 비지 않게 (2027-01-02: 출고 122건이 일자 없이 올라감). 지정한 열에 날짜가 하나도 없거나 지정하지 않았으면 날짜가 적힌 다른 열로 읽고 s.day 에 남겨 알림 */
export function findDate(s) {
  delete s.day;
  if (s.section !== 'handling' || dated(s)) return;
  const at = dayCols(s)[0], name = i => String(s.rows[s.header][i] ?? '').trim();
  if (at == null) return;
  s.day = { at, was: s.cols.date == null ? '' : name(s.cols.date), name: name(at) };
  s.cols.date = at;
}

/** 머리글 줄 짐작: 앞 30줄 가운데 아는 머리글이 가장 많은 줄 */
export function guessHeader(section, rows) {
  let best = 0, most = 0;
  rows.slice(0, 30).forEach((r, i) => {
    const n = Object.keys(guessCols(section, r)).length;
    if (n > most) { most = n; best = i; }
  });
  return best;
}

/** 지불조건에 적히는 말. 머리글이 낯선 파일은 값으로 열을 찾음 */
const PAY_WORD = /^((발지|착지)?신용|착불|착지불|선불|현불|c[dt])$/;
/** 화면에 보일 지불조건 (12-26 사용자: 발지신용은 신용으로, 한진의 코드 CD·CT, 롯데의 1도 신용). 저장은 파일의 글자 그대로, 청구율은 서버 Calc::PAY */
export const payName = (raw, courier = '') => /^(발지)?신용$/.test(squash(raw)) || (/한진/.test(courier) && /^c[dt]$/.test(squash(raw))) || (/롯데/.test(courier) && squash(raw) === '1') ? '신용' : raw;
/** 지불조건 열: 머리글로 찾은 열에 값이 있으면 그 열, 아니면 적힌 값이 거의 모두 신용·착불인 열. 없으면 null */
export function payColumn(rows, guess) {
  const values = i => rows.map(r => squash(r[i])).filter(Boolean);
  if (guess != null && values(guess).length) return guess;
  let best = null, most = 0;
  for (let i = 0, width = Math.max(0, ...rows.slice(0, 30).map(r => r.length)); i < width; i++) {
    const all = values(i), n = all.filter(v => PAY_WORD.test(v)).length;
    if (n > most && n >= all.length * 0.9) { most = n; best = i; }
  }
  return best ?? guess ?? null;
}
/** 지불조건은 금액이 달라지는 칸이라, 같은 열을 배송메세지나 기사메모로 골라 두었어도 읽음 (12-26 사용자: 한진 파일의 청구율이 안 나옴) */
export function setPay(s) {
  if (FIELDS[s.section] !== FIELDS.parcel) return;
  const at = payColumn(s.rows.slice(s.header + 1), s.cols.pay ?? guessCols(s.section, s.rows[s.header]).pay);
  if (at == null) return;
  s.cols.pay = at;
  if (s.cols.note === at) delete s.cols.note;
}

/** 머리글 모양으로 아는 택배사. 모르면 '' */
export function courierByHeads(list) {
  const h = new Set(list.map(squash)), all = (...w) => w.every(x => h.has(x));
  return all('집하점소', '배달점소') ? '롯데택배' : all('isd번호') || all('사합비', '배송집배점') ? '한진택배' : all('수탁번호', '백변금') ? '경동택배' : '';
}

/** 정산월 기본값 (12-26 사용자): 한국 날짜로 1~10일은 전월, 11일부터는 당월 */
export function settleMonth(now = Date.now()) {
  const d = new Date(now + 9 * 3600e3);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - (d.getUTCDate() <= 10 ? 1 : 0), 1)).toISOString().slice(0, 7);
}

/* ---------- 일별 파레트 보관비 시트 (2027-01-02 사용자): 품목마다 전일재고·입고·출고·당일재고 칸이 옆으로 이어지고 줄은 일자 ---------- */
/** 이 모양의 시트면 { header, blocks: [{ at, open, in, out, close, won, name, per }], fee }, 아니면 null */
export function dailySheet(rows) {
  const header = rows.slice(0, 30).findIndex(r => { const h = r.map(squash); return h.slice(0, 3).some(x => ['일자', '날짜'].includes(x)) && ['전일재고', '입고', '출고', '당일재고'].every(w => h.includes(w)); });
  if (header < 0) return null;
  const h = rows[header].map(squash), starts = h.flatMap((x, i) => x === '전일재고' ? [i] : []), date = h.findIndex(x => ['일자', '날짜'].includes(x));
  /** 머리글 위쪽에서 이름표 바로 아래 칸의 값 */
  const under = (a, b, test) => { for (let r = 0; r < header - 1; r++) for (let c = a; c < b; c++) if (test(squash(rows[r][c]))) return cellText(rows[r + 1]?.[c]); return ''; };
  const beside = test => { for (let r = 0; r < header; r++) for (let c = 0; c < starts[0]; c++) if (test(squash(rows[r][c]))) return cellNum(rows[r][c + 1]) || 0; return 0; };
  const blocks = starts.map((a, i) => {
    const b = starts[i + 1] ?? Math.max(h.length, a + 7), find = w => { const n = h.slice(a, b).indexOf(w); return n < 0 ? null : a + n; };
    return { open: a, in: find('입고'), out: find('출고'), close: find('당일재고'), won: find('청구합계'), name: under(a, b, x => x === '품목명'), code: under(a, b, x => x === '품목코드'), per: cellNum(under(a, b, x => x.startsWith('적재량'))) || 0 };
  }).filter(x => x.in != null && x.out != null && x.close != null);
  return { header, date, blocks, fee: beside(x => x === '보관료') + beside(x => x === 'plt임대료') };
}
/** 같은 파일의 다른 시트에서 품목명 → 품목코드. 이름이 같고 코드가 다르면 넣지 않음 */
function itemCodes(book) {
  const out = {};
  for (const s of book) {
    const at = s.rows.slice(0, 30).findIndex(r => { const h = r.map(squash); return h.includes('품목코드') && h.includes('품목명'); });
    if (at < 0) continue;
    const h = s.rows[at].map(squash), c = h.indexOf('품목코드'), n = h.indexOf('품목명');
    for (const r of s.rows.slice(at + 1)) { const code = cellText(r[c]), name = squash(r[n]); if (code && code !== '0' && name) out[name] = name in out && out[name] !== code ? '' : code; }
  }
  return out;
}
/** 일별 시트 → { rows, bad, info: { billed 파일의 청구합계, first, last, breaks 재고가 안 맞는 곳 } } */
function extractDaily(sheet, customer) {
  const { header, date, blocks, fee } = sheet.daily, rows = [], bad = [], info = { billed: 0, fee, first: '', last: '', breaks: [] };
  const body = sheet.rows.slice(header + 1).map(r => ({ r, day: cellDate(r[date]) })).filter(x => x.day).sort((a, b) => a.day < b.day ? -1 : 1);
  for (const b of blocks) {
    const name = b.name === '0' ? '' : b.name, daily = [];
    let billed = 0, plt = 0, was = null;
    for (const { r, day } of body) {
      const raw = [b.open, b.in, b.out, b.close].map(c => cellText(r[c])), v = raw.map(x => x === '' ? 0 : cellNum(x));
      if (raw.every(x => x === '')) continue;
      if (v.includes(null)) { bad.push(`${sheet.name} ${name} ${day}: ${raw.join(' / ')}`); continue; }
      if (Math.abs(v[0] + v[1] - v[2] - v[3]) > .005) info.breaks.push(`${name} ${day.slice(5)} 전일 ${v[0]} + 입고 ${v[1]} − 출고 ${v[2]} ≠ 당일 ${v[3]}`);
      else if (was != null && Math.abs(was - v[0]) > .005) info.breaks.push(`${name} ${day.slice(5)} 전일재고 ${v[0]}, 그 앞날 재고 ${was}`);
      was = v[3];
      if (v[3] < 0) info.breaks.push(`${name} ${day.slice(5)} 재고가 ${v[3]}`);
      daily.push([day, ...v]);
      if (v[3] > 0 && b.per) plt += Math.ceil(Math.round(v[3] / b.per * 1e6) / 1e6);
      if (b.won != null) billed += cellNum(r[b.won]) || 0;
    }
    if (!daily.some(d => d.slice(1).some(Boolean))) continue; // 안 쓰는 칸, 이 달에 재고가 없던 품목
    if (!name && !b.code) { bad.push(`${sheet.name} ${colName(b.open)}열 품목명 없음`); continue; }
    const ratio = fee && plt ? Math.round(billed / (plt * fee) * 1000) / 1000 : 1;
    rows.push({ section: 'storage', item: name, ...(b.code || sheet.codes?.[squash(name)] ? { item_code: b.code || sheet.codes[squash(name)] } : {}), ...(b.per ? { per_plt: b.per } : {}), stock: daily.at(-1)[4], daily, ...(ratio > 0 && Math.abs(ratio - 1) > .005 ? { factor: ratio } : {}), ...(fee ? { plt_fee: fee } : {}), no_amount: 1, customer, sheet: sheet.name });
    info.billed += billed;
    for (const [d] of daily) { if (!info.first || d < info.first) info.first = d; if (d > info.last) info.last = d; }
  }
  return { rows, bad, info };
}

/** 입출고비 시트에서 아래로 합친 칸을 첫 줄의 값으로 채운 줄들 (2027-01-02: 일자·내역을 합쳐 둔 파일). 글자 칸만 채우고 수량·금액은 그대로 둠. 합치지 않은 빈칸은 짐작하지 않음 */
export function fillMerged(s) {
  if (s.section !== 'handling' || !s.merges?.length) return s.rows;
  const text = new Set([...Object.entries(s.cols).filter(([k]) => !NUM.has(k)).map(x => x[1]), s.move_col]), rows = [...s.rows];
  for (const { top, end, col } of s.merges) {
    if (top <= s.header || !text.has(col) || !cellText(s.rows[top]?.[col])) continue;
    for (let i = top + 1; i <= end && i < rows.length; i++) {
      if (!rows[i].some(c => cellText(c)) || cellText(rows[i][col])) continue; // 빈 줄
      if (rows[i] === s.rows[i]) rows[i] = [...rows[i]];
      rows[i][col] = s.rows[top][col];
    }
  }
  return rows;
}

/** 주문을 가르는 칸과, 이어진 줄에 위 줄 값을 채울 칸. 수량·금액·품목·비고는 채우지 않음 */
const WHO = ['date', 'reg_date', 'fix_date', 'order_no', 'order_no2', 'recipient', 'phone', 'address', 'center'], FILL = [...WHO, 'kind', 'reg_kind', 'ship_kind', 'type', 'mall', 'status', 'ship_by', 'driver', 'msg', 'memo'];
/**
 * 한 주문에 품목이 여러 줄이면 둘째 줄부터 주문 칸이 비어 있음 (2027-01-02 사용자). 일자·주문번호·수취인·연락처·주소·센터처럼 주문을 가르는 칸이 모두 비고
 * 품목과 수량만 있으면 바로 위 주문에 이어진 줄로 보고 빈칸을 채움. 그중 하나라도 적혀 있으면 새 주문이라 요구사항 등이 비어 있어도 그대로 둠.
 * 가르는 칸이 하나뿐이면 짐작하지 않음. → { rows, cont: 이어진 줄, filled: 합친 칸이 아닌데 채운 줄 } (rows 의 순번)
 */
export function fillOrders(s) {
  const rows = [...fillMerged(s)], cont = new Set(), filled = new Set(), has = (r, k) => s.cols[k] != null && cellText(r[s.cols[k]]) !== '';
  const who = s.section === 'handling' ? [...new Set(WHO.filter(k => s.cols[k] != null).map(k => s.cols[k]))] : [];
  if (who.length < 2) return { rows, cont, filled };
  const cols = [...new Set([...FILL.map(k => s.cols[k]), s.move_col])].filter(c => c != null), count = r => who.filter(c => cellText(r[c])).length;
  let top = null;
  for (let i = s.header + 1; i < rows.length; i++) {
    const raw = s.rows[i];
    if (!raw.some(c => cellText(c)) || raw.some(c => TOTAL.test(squash(c)))) { top = null; continue; }
    if (count(raw)) { top = count(rows[i]) > 1 ? i : null; continue; }
    if (top == null || !(has(raw, 'item') || has(raw, 'item_code')) || !(has(raw, 'qty') || has(raw, 'plt'))) continue;
    cont.add(i);
    for (const c of cols) if (!cellText(rows[i][c]) && cellText(rows[top][c])) { if (!filled.has(i)) rows[i] = [...rows[i]]; rows[i][c] = rows[top][c]; filled.add(i); }
  }
  return { rows, cont, filled };
}

/* ---------- 입출고비 시트의 입고·출고 (2027-01-02 사용자): 시트마다 입고·출고를 고르고, 섞인 시트는 가르는 열과 값을 고름 ---------- */
export const MOVES = { in: '입고', out: '출고', both: '혼용 (입고·출고 함께)', none: '입고·출고 아님' };
export const wayOf = t => { const s = squash(t).replace(/입[·./,]?출고/g, ''), i = s.includes('입고'), o = s.includes('출고'); return i === o ? '' : i ? '입고' : '출고'; };
/** 가르는 열에 적힌 값마다 줄 수 [[값, 줄 수], …] */
export function moveValues(s) {
  const n = {};
  if (s.move_col != null) for (const r of fillOrders(s).rows.slice(s.header + 1)) { if (s.cols.qty != null && !cellText(r[s.cols.qty]) || r.some(c => TOTAL.test(squash(c)))) continue; const v = cellText(r[s.move_col]); n[v] = (n[v] || 0) + 1; }
  return Object.entries(n).sort((a, b) => b[1] - a[1]);
}
/** 값 하나를 입고·출고 가운데 무엇으로 볼지: 고른 것이 먼저, 없으면 값에 적힌 말. 모르면 '' */
export const moveWay = (s, v) => s.move_map?.[squash(v)] ?? wayOf(v);
/** 시트 이름이 입고나 출고 하나면 그것, 아니면 입고·출고가 적힌 열이 있으면 함께, 모르면 빈칸(직원이 고름) */
export function guessMove(s) {
  delete s.move; delete s.move_col; delete s.move_map;
  if (s.section !== 'handling') return s;
  const w = wayOf(s.name);
  if (w) { s.move = w === '입고' ? 'in' : 'out'; return s; }
  const body = s.rows.slice(s.header + 1, s.header + 301), width = Math.max(0, ...body.map(r => r.length)), count = c => body.filter(r => wayOf(r[c])).length;
  const best = [s.cols.kind, s.cols.type, ...Array.from({ length: width }, (_, i) => i)].filter(c => c != null).map(c => [c, count(c)]).reduce((a, b) => b[1] > a[1] ? b : a, [null, 0]);
  if (best[0] != null) { s.move = 'both'; s.move_col = best[0]; }
  return s;
}
/** 같은 입출고가 두 시트에 들어 있는지: 적은 쪽 줄의 80% 이상이 일자·품목·수량까지 같음 [[시트, 시트, 같은 줄 수], …] */
export function sameMoves(parts) {
  const list = parts.filter(p => p.s.section === 'handling' && p.rows.length).map(p => { const n = {}; for (const r of p.rows) { const k = [r.date, squash(r.item || r.item_code), r.qty, r.inout || '', squash(r.center), r.order_no || '', r.order_no2 || ''].join('|'); n[k] = (n[k] || 0) + 1; } return { name: p.s.name, size: p.rows.length, n }; }), out = [];
  list.forEach((a, i) => list.slice(i + 1).forEach(b => { const same = Object.entries(a.n).reduce((t, [k, v]) => t + Math.min(v, b.n[k] || 0), 0); if (same >= Math.min(a.size, b.size) * .8) out.push([a.name, b.name, same]); }));
  return out;
}

export function setSection(sheet, section) {
  setBase(sheet, section);
  return guessMove(sheet);
}
function setBase(sheet, section) {
  sheet.section = section; delete sheet.returns; delete sheet.daily;
  if (section === 'storage' && (sheet.daily = dailySheet(sheet.rows) || undefined)) { sheet.header = sheet.daily.header; sheet.cols = {}; return sheet; }
  if (section && section !== 'statement') {
    sheet.header = guessHeader(section, sheet.rows);
    sheet.cols = guessCols(section, sheet.rows[sheet.header]);
    findItem(sheet); findDate(sheet);
    setPay(sheet);
  } else { sheet.header = 0; sheet.cols = {}; }
  return sheet;
}

/** 입고·출고 자료 시트 (입고Data, 출고 데이터) */
const isMove = s => s.section === 'handling' && /^(입고|출고)(data|데이터|자료)$/.test(squash(s.name));
/** 파일을 처음 열었을 때 */
export const guessBook = book => {
  const codes = itemCodes(book), out = book.map(s => setSection({ ...s, codes }, s.hidden ? '' : dailySheet(s.rows) ? 'storage' : guessSection(s.name)));
  if (out.some(s => s.daily)) out.forEach(s => { if (s.section === 'storage' && !s.daily) setSection(s, ''); }); // 같은 재고를 정리한 다른 시트(재고확인증 등)를 또 읽지 않게
  if (out.some(isMove)) out.forEach(s => { if (s.section === 'handling' && !isMove(s)) setSection(s, ''); }); // 입고Data·출고Data 를 정리한 시트(입출고비·입출고정산)를 또 읽어 두 번 청구하지 않게
  return out;
};

/**
 * 월말 재고 목록 (2027-01-02 사용자 "재고 확인증의 재고로 시작하면됨"): 재고확인증이나 일자별 재고 시트에서 품목마다 마지막 재고. 첫 전월재고로 씀
 * 일자별 시트가 먼저 (적재량·하루 단가도 있음). 둘 다 없으면 null → { from 시트 이름, items: [{ item_code, item, stock, per_plt, factor, price }] }
 */
export function stockList(book) {
  const day = guessBook(book).find(s => s.daily), rows = day ? extractDaily(day, '').rows : [];
  if (rows.length) return { from: day.name, last: rows[0].daily.at(-1)[0], items: rows.map(r => ({ item_code: r.item_code || '', item: r.item, stock: r.stock, per_plt: r.per_plt, factor: r.factor, price: r.plt_fee ? r.plt_fee * (r.factor || 1) : undefined })) };
  for (const s of book) for (let at = 0; at < Math.min(40, s.rows.length); at++) {
    const h = s.rows[at].map(squash), find = f => { const i = h.findIndex(f); return i < 0 ? null : i; };
    const code = find(x => x === '품목코드' || x === '상품코드'), item = find(x => ['품목명', '품목', '상품명'].includes(x)), stock = find(x => ['재고수량', '재고', '현재고', '월말재고', '당월재고', '당일재고', '전월재고', '기말재고', '수량'].includes(x));
    if (stock == null || (item == null && code == null)) continue;
    const per = find(x => x.includes('적재량')), factor = find(x => x.includes('배수')), price = find(x => x.includes('단가')), num = (r, c) => c == null ? undefined : cellNum(r[c]) || undefined;
    const items = s.rows.slice(at + 1).filter(r => !r.some(c => TOTAL.test(squash(c)))).map(r => ({ item_code: code == null ? '' : cellText(r[code]), item: item == null ? '' : cellText(r[item]), stock: cellNum(r[stock]), per_plt: num(r, per), factor: num(r, factor), price: num(r, price) })).filter(x => (x.item || x.item_code) && x.stock != null);
    if (items.length) return { from: s.name, items };
  }
  return null;
}

/**
 * 창고 시스템의 일별재고현황 (2027-01-02 사용자 "이파일을 기준으로 검증"): 한 날의 품목별 재고. 머리글이 두 줄(당일재고 아래 양품·불량·합계)이거나 한 줄
 * 없으면 null → { from, rows: [{ customer, center, item_code, item, prev, in, back, out, adjust, move, bad 불량, stock 당일재고 합계 }] }
 */
export function stockStatus(book) {
  for (const s of book) for (let at = 0; at < Math.min(30, s.rows.length); at++) {
    const h = s.rows[at].map(squash), code = h.findIndex(x => x === '품목코드' || x === '상품코드'), item = h.findIndex(x => ['품목명', '상품명', '품목'].includes(x));
    if ((code < 0 && item < 0) || !h.includes('당일재고')) continue;
    const next = s.rows[at + 1] || [], two = !cellText(next[code < 0 ? item : code]) && next.some(c => ['양품', '불량', '합계', '정상'].includes(squash(c)));
    const width = Math.max(h.length, two ? next.length : 0), top = [];
    for (let i = 0; i < width; i++) top[i] = h[i] || (two && squash(next[i]) ? top[i - 1] : '') || '';
    const cols = (w, sub) => top.flatMap((x, i) => x === w && (!sub || squash(next[i]) === sub) ? [i] : []), one = w => top.indexOf(w);
    /** 합계 칸이 있으면 그 값, 없으면 양품·불량을 더함. 숫자가 하나도 없으면 null */
    const sum = (r, w) => { const all = two && cols(w, '합계').length ? cols(w, '합계') : cols(w), v = all.map(i => cellNum(r[i])).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
    const text = (r, i) => i < 0 ? '' : cellText(r[i]), who = h.findIndex(x => ['업체명', '고객사명', '고객사', '화주', '화주명'].includes(x)), where = h.findIndex(x => ['센터명', '센터', '창고명'].includes(x)), bad = two ? cols('당일재고', '불량')[0] : undefined;
    const rows = s.rows.slice(at + (two ? 2 : 1)).filter(r => !r.some(c => TOTAL.test(squash(c)))).map(r => ({ customer: text(r, who), center: text(r, where), item_code: text(r, code), item: text(r, item), prev: sum(r, '전일재고'), in: sum(r, '입고') || 0, back: sum(r, '반품') || 0, out: sum(r, '출고') || 0, adjust: one('조정') < 0 ? 0 : sum(r, '조정') || 0, move: one('이동') < 0 ? 0 : sum(r, '이동') || 0, bad: bad == null ? 0 : cellNum(r[bad]) || 0, stock: sum(r, '당일재고') })).filter(x => (x.item_code || x.item) && x.stock != null);
    if (rows.length) return { from: s.name, rows };
  }
  return null;
}

/* ---------- 양식 저장·적용: 열 번호가 아니라 머리글 글자로 기억 (열이 하나 늘어도 찾게). 같은 머리글이 여럿이면 #순서 ---------- */
const headKeys = row => { const n = {}; return (row || []).map(h => { const s = squash(h); if (!s) return ''; n[s] = (n[s] || 0) + 1; return n[s] > 1 ? `${s}#${n[s]}` : s; }); };
/** 비워 둔 것을 기억하지 않는 칸. 없으면 재고와 금액을 계산할 수 없음 */
const NEED = ['date', 'qty'];
/** 머리글로 찾은 열인데 직원이 빈칸으로 둔 칸. 양식에 적어 두어야 다음에 저절로 채우지 않음 */
const offKeys = s => { if (!FIELDS[s.section]) return {}; /* 거래명세표 시트는 열이 없음 */ const guess = guessCols(s.section, s.rows[s.header]); return { off: Object.keys(guess).filter(k => s.cols[k] == null && !NEED.includes(k) && !Object.values(s.cols).includes(guess[k])) }; };
/** 추가비 칸. 한 열을 두 칸에 지정하면 같은 금액이 두 번 계산되므로 하나만 남김 (2027-01-02). now = 방금 고른 칸, 없으면 정산서에 이름이 있는 칸이 먼저 */
const FEES = ['ladder', 'lift', 'toll', 'lower', 'region_fee', 'bs', 'other'];
export function oneFee(cols, now) {
  const seen = new Set();
  for (const k of [now, ...FEES]) { if (!FEES.includes(k) || cols[k] == null || (k === now && seen.size)) continue; if (seen.has(cols[k])) delete cols[k]; else seen.add(cols[k]); }
  return cols;
}
export function toConfig(sheets) {
  return { sheets: sheets.filter(s => s.section).map(s => {
    if (s.daily) return { name: s.name, section: s.section, cols: {}, daily: 1 };
    const heads = headKeys(s.rows[s.header]);
    return { name: s.name, section: s.section, cols: Object.fromEntries(Object.entries(s.cols).filter(([, i]) => heads[i]).map(([k, i]) => [k, heads[i]])), ...offKeys(s), ...(s.section === 'handling' ? { two_no: 1 } : {}), ...(s.move ? { move: s.move } : {}), ...(s.move === 'both' && heads[s.move_col] ? { move_col: heads[s.move_col], move_map: s.move_map || {} } : {}) };
  }) };
}
/** 저장한 양식이 이 파일에 맞으면 지정을 입힌 시트 목록, 아니면 null. 줄이 있는 시트가 하나라도 안 맞으면 맞지 않는 것으로 봄 */
export function applyConfig(book, config) {
  const codes = itemCodes(book), out = book.map(s => ({ ...s, codes, section: '', header: 0, cols: {} }));
  let hits = 0;
  for (const c of config.sheets || []) {
    const s = out.find(x => squash(x.name) === squash(c.name));
    if (!s || (c.section !== 'statement' && !FIELDS[c.section])) return null;
    if (c.daily) { setSection(s, c.section); if (!s.daily) return null; hits += 5; continue; }
    s.section = c.section;
    const want = Object.entries(c.cols || {});
    if (c.section === 'statement') continue;
    // 머리글이 두 줄이면 아는 이름이 더 많은 줄
    const fits = s.rows.slice(0, 30).map((r, i) => { const h = headKeys(r); return want.length && want.every(([, t]) => h.includes(t)) ? [i, Object.keys(guessCols(c.section, r)).length] : null; }).filter(Boolean), at = fits.length ? fits.reduce((a, b) => b[1] > a[1] ? b : a)[0] : -1;
    if (at < 0) return null;
    const heads = headKeys(s.rows[at]);
    s.header = at;
    s.cols = Object.fromEntries(want.map(([k, t]) => [k, heads.indexOf(t)]));
    if (c.section === 'handling' && !c.two_no && s.cols.order_no2 == null && /오더/.test(heads[s.cols.order_no] || '')) { s.cols.order_no2 = s.cols.order_no; delete s.cols.order_no; } // 주문번호와 오더번호가 한 칸이던 양식 (2027-01-02 사용자가 나눔)
    const guess = guessCols(c.section, s.rows[at]); // 등록일·배송메세지·기사메모 칸이 생기기 전에 저장한 양식
    for (const k of ['reg_date', 'msg', 'memo']) if (s.cols[k] == null && guess[k] != null && (k === 'reg_date' || !Object.entries(s.cols).some(([x, i]) => i === guess[k] && x !== 'note'))) {
      s.cols[k] = guess[k];
      if (k !== 'reg_date' && s.cols.note === guess[k]) delete s.cols.note; // 전에는 기사메모를 비고로 읽었음
    }
    if (s.cols.team == null && guess.team != null && !Object.values(s.cols).includes(guess.team)) s.cols.team = guess.team; // 설치팀 칸이 생기기 전 양식 (12-31)
    // 양식에 없던 글자 칸은 머리글로 채움 (2027-01-02: 품목명 열이 없는 입고 파일의 양식이 출고 파일에 맞아 품목명이 빠졌음). 직원이 빈칸으로 둔 칸은 그대로
    for (const k of c.section === 'handling' ? ['date', 'item', 'item_code', 'size', 'kind', 'note', 'order_no', 'order_no2', 'reg_kind', 'ship_kind', 'center', 'type', 'qty', 'plt', 'per_plt', 'ea', 'recipient', 'fix_date', ...ORDER.map(f => f[0])] : ['item', 'item_code', 'order_no']) if (s.cols[k] == null && guess[k] != null && (NEED.includes(k) || !(c.off || []).includes(k)) && !Object.values(s.cols).includes(guess[k])) s.cols[k] = guess[k];
    findItem(s); findDate(s);
    if (s.cols.pay == null) setPay(s);
    oneFee(s.cols);
    guessMove(s);
    if (s.section === 'handling' && MOVES[c.move]) { // 양식에 고른 입고·출고 (2027-01-02 전의 양식은 시트 이름으로 짐작)
      const col = c.move === 'both' ? heads.indexOf(c.move_col) : -1;
      if (c.move !== 'both' || col >= 0) { s.move = c.move; if (col >= 0) { s.move_col = col; s.move_map = { ...c.move_map }; } else delete s.move_col; }
    }
    hits += want.length;
  }
  return hits ? { sheets: out, hits } : null;
}
/** 입고만 또는 출고만 읽는 양식이면 in·out. 둘 다이거나 모르면 '' */
export const formatWay = config => { const w = new Set((config.sheets || []).filter(c => c.section === 'handling').map(c => c.move)); return w.size === 1 && (w.has('in') || w.has('out')) ? [...w][0] : ''; };
/** 이 파일에 맞는 저장 양식. 같은 협력사 것이 먼저, 그다음 맞는 열이 많은 것 */
export function findFormat(book, formats, partner) {
  return formats.map(f => ({ f, r: applyConfig(book, f.config) })).filter(x => x.r)
    .sort((a, b) => (plain(b.f.partner_name) === plain(partner)) - (plain(a.f.partner_name) === plain(partner)) || b.r.hits - a.r.hits)[0] || null;
}

const TOTAL = /^(총|누)?(합계|소계|총계|계)(금액)?$/;
/** 금액 열도 단가 열도 없는 시트(재고 파일 등): 청구 금액 없이 올리고 계약 단가로 계산 (12-22 사용자) */
export const noAmount = s => !s.daily && !!FIELDS[s.section] && FIELDS[s.section] !== FIELDS.etc && s.cols.amount == null && s.cols.unit == null;
/** 주문번호로 지정한 열에 전화 번호가 들어 있는지: 적힌 칸의 절반 이상 */
export function phoneOrders(s) {
  if (s.section !== 'install' || s.cols.order_no == null) return false;
  const list = s.rows.slice(s.header + 1).map(r => cellText(r[s.cols.order_no])).filter(Boolean);
  return list.length > 0 && list.filter(isPhone).length * 2 >= list.length;
}
const SAYS = /단순배송|문앞|연락|부재|경비실|엘리베이터|엘베|방문|요청|부탁|주세요|해피콜|조립|회수/;
/** 메모처럼 보이는 열: 글이 적혀 있고 배송 메모에 흔한 말이 나오는 열. 많이 나오는 것부터 */
export function memoLike(s) {
  const body = s.rows.slice(s.header + 1), width = Math.max(0, ...s.rows.slice(0, 30).map(r => r.length));
  const known = new Set(['recipient', 'address', 'item', 'item_code', 'type', 'order_type', 'status', 'date', 'reg_date'].map(k => s.cols[k]));
  return Array.from({ length: width }, (_, i) => ({ i, n: known.has(i) ? 0 : body.filter(r => SAYS.test(String(r[i] ?? ''))).length })).filter(x => x.n).sort((a, b) => b.n - a.n).map(x => x.i);
}
/** 그 칸으로 지정한 열에 적힌 것이 하나라도 있는지 */
export const filled = (s, k) => s.cols[k] != null && s.rows.slice(s.header + 1).some(r => String(r[s.cols[k]] ?? '').trim());
/** 읽지 않은 줄의 까닭 */
export const SKIPS = { total: '합계·소계로 보여 뺀 줄', qty: '수량이 없는 줄', money: '금액이 없는 줄', name: '수량이나 금액만 있고 일자·품목 같은 내용이 없는 줄' };
/** 시트 한 장 → { rows, bad }. 합계 줄·빈 줄은 뺌. bad = 읽지 못한 칸 */
export function extract(sheet, customer = '') {
  const rows = [], bad = [];
  if (!sheet.section || sheet.section === 'statement') return { rows, bad };
  if (sheet.daily) return extractDaily(sheet, customer);
  const fields = FIELDS[sheet.section], none = noAmount(sheet);
  const { rows: filled, cont, filled: auto } = fillOrders(sheet), lack = [], skipped = [], follow = []; // skipped = 읽지 않은 줄 { line, why }. 말없이 빠지지 않게 모두 알림 (2027-01-02)
  let merged = 0;
  filled.slice(sheet.header + 1).forEach((cells, i) => {
    const line = sheet.header + 2 + i, r = { section: sheet.section === 'parcel' && (sheet.returns || isReturnRow(cells)) ? 'return' : sheet.section };
    const skip = why => { skipped.push({ line, why }); };
    if (cells.some(c => TOTAL.test(squash(c)))) return skip('total');
    const wrong = [];
    for (const [key, label] of fields) {
      const col = sheet.cols[key];
      if (col == null) continue;
      const raw = cellText(cells[col]);
      if (raw === '') continue;
      if (key === 'date' || key === 'reg_date' || key === 'fix_date') { const d = cellDate(raw); if (d) r[key] = d; else wrong.push([label, raw]); }
      else if (key === 'cod' && cellNum(raw) == null && !/\d/.test(raw)) r.cod_text = mask(raw).slice(0, 50); // 금액 없이 "착불"이라고만 적는 업체
      else if (NUM.has(key)) { const n = cellNum(raw); if (n == null) wrong.push([label, raw]); else r[key] = n; }
      else r[key] = ['msg', 'memo', 'note'].includes(key) ? mask(raw.replace(/\s+/g, ' ')) : key === 'address' ? raw.split(/\s+/).slice(0, 3).join(' ') : raw; // 상세 주소는 서버로 보내지 않음
      if (key === 'address') r.addr = street(raw);
      if (key === 'address' && sheet.section === 'handling') r.full = raw.replace(/\s+/g, ' ');
    }
    if (r.order_no && sheet.section === 'install') r.order_no = orderNo(r);
    if (sheet.section === 'handling') for (const [k, o] of [['order_no', 'order_no2'], ['order_no2', 'order_no']]) if (r[k] && isPhone(r[k])) { if (r[o] && !isPhone(r[o])) delete r[k]; else r[k] = `${r.recipient || ''} ${r[k].slice(-4)}`.trim(); }
    if (r.order_no && FIELDS[sheet.section] === FIELDS.parcel && /^(?!050)\d{4}([- ])\d{4}\1\d{4}$/.test(r.order_no)) r.order_no = r.order_no.replace(/\D/g, ''); // 롯데택배 운송장번호 (Calc::waybill 과 같음)
    if (r.rate > 10) r.rate /= 100; // 100 = 100%
    if (FIELDS[sheet.section] === FIELDS.parcel && r.other != null) { // 금액에는 추가 운임이 들어 있으므로 나눔. 롯데의 사회적합의금은 모든 줄에 있어 정산단가에 둠
      r.other = Math.round((r.other - (r.levy || 0)) * 100) / 100;
      if (r.amount == null && r.unit != null) r.amount = Math.round(r.unit * (r.qty ?? 1) * (r.rate ?? 1) * 100) / 100;
      else r.amount = Math.round(((r.amount || 0) - r.other) * 100) / 100;
    }
    delete r.levy;
    const money = ['amount', 'unit', 'cod', ...EXTRA_KEYS].some(k => r[k]);
    const named = { install: r.order_no || r.item || r.item_code || r.recipient, transport: r.date || r.from || r.to || r.ton, handling: r.date || r.item || r.item_code || r.kind || r.unit || r.center || r.type || r.recipient || r.order_no || r.order_no2, storage: r.date || r.unit || r.days || ((none || r.amount) && (r.item || r.item_code) && (r.stock ?? r.qty) != null), parcel: r.order_no || r.item || r.item_code || r.recipient, etc: r.item || r.date }[{ return: 'parcel', labor: 'etc' }[sheet.section] || sheet.section];
    const count = r.qty || r.plt || r.stock, lone = sheet.section === 'handling' && !none && !money && count; // 금액 열은 있는데 이 줄만 금액이 빈 입출고는 계약 단가로 계산
    if (!named) return money || count ? skip('name') : undefined;
    if (!money && !none && !lone && !['install', 'parcel', 'return'].includes(sheet.section)) return skip('money');
    if (sheet.section === 'storage' && !r.amount && !none) return skip('money');
    if (none && sheet.section === 'handling' && sheet.cols.qty != null && r.qty == null && r.plt == null) return skip('qty'); // 수량이 없는 줄은 정리하지 않은 원본 줄
    if (sheet.section === 'handling') {
      const way = { in: '입고', out: '출고', both: sheet.move_col == null ? '' : moveWay(sheet, cellText(cells[sheet.move_col])) }[sheet.move];
      if (sheet.move === 'both') r.mix = '1'; // 혼용으로 고른 시트는 정산 시트에 입고비·출고비로 나누지 않고 "입출고비"
      if (way) { r.inout = way; if (none && !r.kind) r.kind = way; }
    }
    if (none || lone) r.no_amount = 1;
    for (const [label, raw] of wrong) bad.push(`${sheet.name} ${line}행 ${label}: ${raw}`);
    if (r.amount == null && r.unit != null) r.amount = Math.round(r.unit * (r.qty ?? 1) * (r.rate ?? 1) * 100) / 100;
    r.customer = r.customer || customer;
    if (sheet.section === 'handling') { if (cont.has(line - 1)) r.cont = '1'; if (auto.has(line - 1)) follow.push(line); else if (cells !== sheet.rows[line - 1]) merged++; if (sheet.cols.date != null && !r.date) lack.push(line); }
    Object.defineProperty(r, 'line', { value: line }); // 엑셀 줄 번호. 서버로는 보내지 않음
    r.sheet = sheet.name; // 세부 정산서를 원래 시트별로 나눔 (12-24 사용자)
    rows.push(r);
  });
  return { rows, bad, merged, follow, lack, skipped }; // merged = 합친 칸을 채운 줄 수, follow = 위 주문에 이어져 채운 줄 번호, lack = 일자가 빈 줄 번호
}

/** 거래명세표 시트의 공급가 합계: 마지막 "합계" 줄에서 이름표 오른쪽 첫 숫자. 없으면 null */
export function statementSupply(sheets) {
  for (const s of sheets.filter(x => x.section === 'statement')) {
    for (const r of [...s.rows].reverse()) {
      const at = r.findIndex(c => TOTAL.test(squash(c)));
      const n = at < 0 ? null : r.slice(at + 1).map(cellNum).find(x => x != null);
      if (n != null) return n;
    }
  }
  return null;
}
/** 정산본 금액 합계 → 공급가 (착불비는 부가세가 든 금액이라 1.1 로 나눠 뺌) */
export const supplyOf = rows => Math.round(rows.reduce((a, r) => a + (r.amount || 0) + EXTRA_KEYS.reduce((x, k) => x + (r[k] || 0), 0) - (r.cod || 0) / 1.1, 0));

/** 파일 이름·명세표에 들어 있는 업체 이름 찾기 (긴 이름 먼저) */
export function findName(names, texts) {
  const all = texts.map(plain);
  return [...names].sort((a, b) => plain(b).length - plain(a).length).find(n => plain(n).length > 1 && all.some(t => t.includes(plain(n)))) || '';
}
