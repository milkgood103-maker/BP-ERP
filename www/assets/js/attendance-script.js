// 구글 Apps Script 에 붙여넣는 코드. 시트를 공개하지 않고 구글 쪽에서 ERP 로 보냄.
// 시트에 붙은 스크립트는 시트 사본에 같이 복사되어 키가 새므로, 시트와 따로 만든 프로젝트에서 시트 id 로 엶
export const sheetScript = (url, key, sheetId) => `// BP프렌즈 ERP 근태 관리 연결 (이 코드는 다른 사람에게 보내지 마세요)
const BP_ERP_URL = ${JSON.stringify(url)};
const BP_ERP_KEY = ${JSON.stringify(key)};
const BP_SHEET_ID = ${JSON.stringify(sheetId)};

// 자동으로 보낼 때는 최근 100일만 (시트가 몇 년 쌓여도 느려지지 않게)
const BP_DAYS = 100;

// 처음 한 번만 실행: 지금까지의 기록을 모두 보내고, 그 뒤로는 새 응답이 들어올 때와 10분마다 자동으로 보냄
function bpErpConnect() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'bpErpSend')
    .forEach(t => ScriptApp.deleteTrigger(t));
  try {
    ScriptApp.newTrigger('bpErpSend').forSpreadsheet(BP_SHEET_ID).onFormSubmit().create();
  } catch (e) {
    console.log('시트 보기 권한만 있어 10분마다 보냅니다.');
  }
  ScriptApp.newTrigger('bpErpSend').timeBased().everyMinutes(10).create();
  bpErpPost(0);
}

function bpErpSend() {
  bpErpPost(Date.now() - BP_DAYS * 86400000);
}

function bpErpPost(since) {
  const book = SpreadsheetApp.openById(BP_SHEET_ID);
  const zone = book.getSpreadsheetTimeZone();
  const tabs = book.getSheets()
    .filter(s => s.getLastRow() > 1)
    .map(s => s.getDataRange().getValues())
    .filter(v => v[0].some(h => String(h).includes('타임스탬프')) && v[0].some(h => String(h).includes('출퇴근')))
    .map(v => {
      const at = v[0].findIndex(h => String(h).includes('타임스탬프'));
      return v.filter((r, i) => i === 0 || !(r[at] instanceof Date) || r[at].getTime() >= since);
    })
    .map(v => v.map(r => r.map(c => c instanceof Date ? Utilities.formatDate(c, zone, 'yyyy-MM-dd HH:mm:ss') : String(c))));
  if (!tabs.length) throw new Error('출퇴근 응답이 있는 탭을 찾지 못했습니다.');
  // 서버가 한 번에 128KB까지만 받아 90KB씩 나눠 보냄
  const all = Utilities.newBlob(JSON.stringify({ sheet_id: book.getId(), title: book.getName(), since: since ? Utilities.formatDate(new Date(since), zone, 'yyyy-MM-dd HH:mm:ss') : null, tabs })).getBytes();
  const id = Utilities.getUuid().replace(/-/g, ''), of = Math.ceil(all.length / 90000);
  let res;
  for (let n = 0; n < of; n++) {
    res = UrlFetchApp.fetch(BP_ERP_URL + '?id=' + id + '&n=' + n + '&of=' + of, {
      method: 'post',
      contentType: 'application/octet-stream',
      headers: { 'X-ERP-Key': BP_ERP_KEY },
      payload: all.slice(n * 90000, (n + 1) * 90000),
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) throw new Error('ERP 전송 실패 ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
  }
  console.log('ERP로 보냈습니다: ' + res.getContentText());
}
`;
