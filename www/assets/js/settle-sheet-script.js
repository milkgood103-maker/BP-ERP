// 구글 Apps Script 에 붙여넣는 코드. 시트를 공개하지 않고 구글 쪽에서 ERP 로 보냄. 시트는 읽기만 함 (받는 쪽: Modules/Settlement/SheetSource.php)
// 첫 줄을 비워 둠: 손으로 끌어 복사하다 맨 앞 // 가 빠지면 구문 오류가 남
export const SHEET = { id: '1gC49RZRQnBYQQ55DbEAf0ivrblIyqYyK0V5VI993oUQ', gid: 1928153931, name: '롯데택배_홈케어', tab: '롯데택배(2026)' };
export const settleSheetScript = (url, key) => `
const BP_ERP_URL = ${JSON.stringify(url)}; // 정산 검증 연결. 이 코드는 다른 사람에게 보내지 마세요
const BP_ERP_KEY = ${JSON.stringify(key)};
const BP_SHEET_ID = ${JSON.stringify(SHEET.id)}; // ${SHEET.name}
const BP_TAB_ID = ${SHEET.gid}; // ${SHEET.tab}
const BP_TAB_NAME = /^롯데택배\\s*\\(20\\d\\d\\)$/; // 해가 바뀌어 "롯데택배(2027)" 탭을 새로 만들면 함께 보냄

// 처음 한 번만 실행: 2026년 1월부터 모두 보내고, 그 뒤로는 30분마다 지난달과 이번 달을 자동으로 맞춤
function bpSheetConnect() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'bpSheetSend')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('bpSheetSend').timeBased().everyMinutes(30).create();
  bpSheetRun('2026-01-01');
}

function bpSheetSend() {
  const [y, m] = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM').split('-').map(Number);
  bpSheetRun((m === 1 ? y - 1 : y) + '-' + String(m === 1 ? 12 : m - 1).padStart(2, '0') + '-01');
}

function bpSheetRun(from) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    const book = SpreadsheetApp.openById(BP_SHEET_ID);
    const tabs = book.getSheets().filter(s => s.getSheetId() === BP_TAB_ID || BP_TAB_NAME.test(s.getName().trim()));
    if (!tabs.length) throw new Error('시트에서 "롯데택배(2026)" 탭을 찾을 수 없습니다.');
    const rows = [];
    let skipped = 0;
    tabs.forEach(tab => {
      const got = bpSheetRead(tab.getDataRange().getDisplayValues(), from, tab.getName());
      got.rows.forEach(r => rows.push(r));
      skipped += got.skipped;
    });
    if (!rows.length) throw new Error(from + '부터의 주문이 없어 보내지 않았습니다.');
    const body = JSON.stringify({ title: book.getName(), from, skipped, rows });
    const store = PropertiesService.getScriptProperties();
    const digest = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, body, Utilities.Charset.UTF_8));
    if (store.getProperty('sent') === digest) {
      bpSheetPost('?same=1', []);
      return;
    }
    // 서버가 한 번에 128KB까지만 받아 90KB씩 나눠 보냄
    const all = Utilities.newBlob(body).getBytes();
    const id = Utilities.getUuid().replace(/-/g, ''), of = Math.ceil(all.length / 90000);
    let text = '';
    for (let n = 0; n < of; n++) text = bpSheetPost('?id=' + id + '&n=' + n + '&of=' + of, all.slice(n * 90000, (n + 1) * 90000));
    store.setProperty('sent', digest);
    console.log('ERP로 보냈습니다: ' + text);
  } finally {
    lock.releaseLock();
  }
}

// 정산에 쓰는 열만 보냄. 전화번호, 상세 주소, 고객 요청은 보내지 않음
function bpSheetRead(values, from, name) {
  const clean = v => String(v).replace(/\\s+/g, '');
  const want = [['일자', /^일자$/], ['택배사', /^택배사$/], ['운송장번호', /^운송장번호$/], ['비고', /^비고$/], ['화주명', /^화주명$/], ['받는분', /^받는분/], ['주소', /^주소$/], ['품목명', /^품목명$/], ['수량', /^수량$/], ['청구단가', /^(청구단가|포장상태)$/], ['선불/후불', /선불/]];
  const top = values.findIndex((r, i) => i < 10 && r.some(v => clean(v) === '운송장번호'));
  if (top < 0) throw new Error(name + ' 탭에서 머리글 줄을 찾지 못했습니다.');
  const head = values[top].map(clean);
  const cols = want.map(w => head.findIndex(h => w[1].test(h)));
  const lost = want.filter((w, i) => cols[i] < 0).map(w => w[0]);
  if (lost.length) throw new Error(name + ' 탭에 이 열이 없습니다: ' + lost.join(', '));
  const rows = [];
  let skipped = 0;
  values.slice(top + 1).forEach(r => {
    const x = cols.map(c => String(r[c]).trim());
    if (!x[2] && !x[7]) return; // 날짜 사이의 빈 줄
    const d = x[0].match(/^(20\\d\\d)\\D+(\\d{1,2})\\D+(\\d{1,2})/);
    if (!d) { skipped++; return; }
    x[0] = d[1] + '-' + d[2].padStart(2, '0') + '-' + d[3].padStart(2, '0');
    if (x[0] < from) return;
    x[6] = x[6].split(/\\s+/).slice(0, 3).join(' ');
    rows.push(x);
  });
  return { rows, skipped };
}

function bpSheetPost(query, bytes) {
  const res = UrlFetchApp.fetch(BP_ERP_URL + query, {
    method: 'post',
    contentType: 'application/octet-stream',
    headers: { 'X-ERP-Key': BP_ERP_KEY },
    payload: bytes,
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error('ERP 전송 실패 ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
  return res.getContentText();
}
`;
