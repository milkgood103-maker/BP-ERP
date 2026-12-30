// 구글 Apps Script 에 붙여넣는 코드. 캘린더를 공개하지 않고 구글 쪽에서 ERP 로 보내고, ERP 가 정한 고객사의 입고를 캘린더에 적음 (받는 쪽: Modules/Inout/SyncController.php)
// 첫 줄을 비워 둠: 손으로 끌어 복사하다 맨 앞 // 가 빠지면 구문 오류가 남 (12-29 사용자)
export const calendarScript = (url, key) => `
const BP_ERP_URL = ${JSON.stringify(url)}; // 입출고 관리 연결. 이 코드는 다른 사람에게 보내지 마세요
const BP_ERP_KEY = ${JSON.stringify(key)};

// 처음 한 번만 실행: 지난 90일부터 보내고, 그 뒤로는 일정이 바뀔 때와 5분마다 자동으로 맞춤
function bpInoutConnect() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'bpInoutSend')
    .forEach(t => ScriptApp.deleteTrigger(t));
  bpInoutCalendars().forEach(c => {
    try {
      ScriptApp.newTrigger('bpInoutSend').forUserCalendar(c.getId()).onEventUpdated().create();
    } catch (e) {
      console.log(c.getName() + ': 바뀔 때 알림을 만들 수 없어 5분마다 보냅니다.');
    }
  });
  ScriptApp.newTrigger('bpInoutSend').timeBased().everyMinutes(5).create();
  bpInoutRun(90);
}

function bpInoutSend() {
  bpInoutRun(40);
}

function bpInoutRun(back) {
  // 두 번 겹쳐 돌면 같은 일정을 두 번 만들 수 있어 하나씩
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    bpInoutWrite();
    bpInoutPost(back);
  } finally {
    lock.releaseLock();
  }
}

function bpInoutAsk(done, body) {
  const res = UrlFetchApp.fetch(BP_ERP_URL.replace(/push$/, 'feed') + (done ? '?done=1' : ''), {
    method: 'post',
    contentType: 'application/json',
    headers: { 'X-ERP-Key': BP_ERP_KEY },
    payload: JSON.stringify(body || {}),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error('ERP 응답 ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
  return JSON.parse(res.getContentText());
}

// ERP에서 등록한 입고를 캘린더에 적음. bpErp 표시가 있는 일정만 고치거나 지우고, 사람이 적은 일정은 건드리지 않음
function bpInoutWrite() {
  const want = bpInoutAsk(false);
  if (want.ok !== true || !want.calendar || !Array.isArray(want.events)) return;
  let error = null;
  try {
    const cal = CalendarApp.getCalendarById(want.calendar);
    if (!cal) throw new Error('이 구글 계정에서 캘린더를 찾을 수 없습니다.');
    const at = (d, t) => new Date(d + 'T' + (t || '00:00') + ':00+09:00');
    const mine = {};
    cal.getEvents(at(want.from), at(want.to, '23:59')).forEach(e => { const id = e.getTag('bpErp'); if (id && !mine[id]) mine[id] = e; });
    const keep = {};
    want.events.forEach(w => { keep[w.id] = true; });
    const old = Object.keys(mine).filter(id => !keep[id]);
    if (old.length > 10 && old.length > Object.keys(mine).length / 2) throw new Error('일정 ' + old.length + '건이 한꺼번에 지워지게 되어 멈췄습니다. ERP의 고객사 이름을 확인해 주세요.');
    old.forEach(id => mine[id].deleteEvent());
    want.events.forEach(w => {
      const e = mine[w.id], start = at(w.date, w.time);
      if (!e) {
        const n = w.time ? cal.createEvent(w.title, start, new Date(start.getTime() + 3600000)) : cal.createAllDayEvent(w.title, bpInoutDay(w.date));
        // 표시를 달지 못하면 다음에 또 만들게 되므로 되돌림
        try { n.setTag('bpErp', w.id); } catch (x) { n.deleteEvent(); throw x; }
        return;
      }
      if (e.getTitle() !== w.title) e.setTitle(w.title);
      if (w.time) {
        if (e.isAllDayEvent()) e.setTime(start, new Date(start.getTime() + 3600000));
        else if (e.getStartTime().getTime() !== start.getTime()) e.setTime(start, new Date(start.getTime() + (e.getEndTime().getTime() - e.getStartTime().getTime())));
      } else if (!e.isAllDayEvent() || Utilities.formatDate(e.getAllDayStartDate(), Session.getScriptTimeZone(), 'yyyy-MM-dd') !== w.date) {
        e.setAllDayDate(bpInoutDay(w.date));
      }
    });
  } catch (e) {
    error = String(e.message || e);
    console.log('캘린더에 적지 못했습니다: ' + error);
  }
  bpInoutAsk(true, { error });
}

// 종일 일정은 스크립트의 시간대로 날짜를 읽음
function bpInoutDay(d) {
  return Utilities.parseDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

// 이름에 "입고"나 "출고"가 들어 있는 캘린더만 보냄
function bpInoutCalendars() {
  const list = CalendarApp.getAllCalendars().filter(c => /입고|출고/.test(c.getName()));
  if (!list.length) throw new Error('이름에 "입고"나 "출고"가 들어 있는 캘린더가 없습니다. 캘린더를 볼 수 있는 구글 계정인지 확인해 주세요.');
  return list;
}

function bpInoutPost(back) {
  const zone = 'Asia/Seoul';
  const day = d => Utilities.formatDate(d, zone, 'yyyy-MM-dd');
  const from = day(new Date(Date.now() - back * 86400000)), to = day(new Date(Date.now() + 180 * 86400000));
  const start = new Date(from + 'T00:00:00+09:00'), end = new Date(to + 'T23:59:59+09:00');
  const calendars = bpInoutCalendars().map(c => ({
    id: c.getId(),
    name: c.getName(),
    events: c.getEvents(start, end).filter(e => !e.getTag('bpErp')).map(e => {
      const all = e.isAllDayEvent();
      const date = all ? Utilities.formatDate(e.getAllDayStartDate(), Session.getScriptTimeZone(), 'yyyy-MM-dd') : day(e.getStartTime());
      return {
        id: e.getId() + (e.isRecurringEvent() ? '|' + date : ''),
        date,
        time: all ? null : Utilities.formatDate(e.getStartTime(), zone, 'HH:mm'),
        title: e.getTitle(),
        note: [e.getLocation(), e.getDescription().replace(/<[^>]*>/g, ' ')].filter(String).join(' / ').slice(0, 500),
      };
    }).filter(e => e.date >= from),
  }));
  // 서버가 한 번에 128KB까지만 받아 90KB씩 나눠 보냄
  const all = Utilities.newBlob(JSON.stringify({ from, to, calendars })).getBytes();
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
