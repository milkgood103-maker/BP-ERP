// 직원 앱 언어: 한국어·우즈벡어·영어 (12-23 사용자). 직원이 쓰는 화면만: 로그인, 가입, 출퇴근, 추가 근무, 비밀번호, 설치 안내
// 화면은 지금처럼 한국어로 만들고, 다른 언어를 고르면 화면에 붙는 순간 아래 표로 바꿈. 표에 없는 글자는 한국어 그대로 나옴
// 표의 {0} {1} 자리에는 이름·시각·숫자가 들어감. 직원이 적은 내용(사유 등)과 센터 이름은 번역하지 않음
// 설치 안내 페이지에서 고른 말은 그 페이지에만 (12-23: 인쇄하려고 고른 우즈벡어로 PC 의 ERP 메뉴까지 바뀌었음)
const GUIDE = /\/install(\.html)?$/.test(location.pathname);
const KEY = GUIDE ? 'bp_lang_guide' : 'bp_lang';
/** ERP 는 휴대폰에서만 말을 고름. PC 는 저장된 값과 상관없이 늘 한국어 */
const CAN_PICK = GUIDE || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
export const LANGS = { ko: '한국어', uz: 'O‘zbekcha', en: 'English' };
const saved = localStorage.getItem(KEY);
export const lang = !CAN_PICK ? 'ko' : LANGS[saved] ? saved : /^uz/i.test(navigator.language || '') ? 'uz' : 'ko';
const COL = { uz: 0, en: 1 }[lang];

const HANGUL = /[가-힣]/;
const DAYS = { uz: ['Yak', 'Du', 'Se', 'Cho', 'Pay', 'Ju', 'Sha'], en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] }[lang];
const MONTHS = { uz: ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'], en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] }[lang];

/** [한국어, 우즈벡어, 영어] */
const TEXT = [
  // 로그인·메뉴
  ['최고의 파트너이자, 영원한 친구가 되겠습니다.', 'Eng yaxshi hamkor va abadiy do‘st bo‘lamiz.', 'Your best partner and a friend forever.'],
  ['아이디', 'Login (telefon raqami)', 'ID (phone number)'],
  ['비밀번호', 'Parol', 'Password'],
  ['로그인', 'Kirish', 'Log in'], ['아이디·비밀번호 저장', 'Login va parolni saqlash', 'Save ID and password'],
  ['로그아웃', 'Chiqish', 'Log out'],
  ['직원 회원가입', 'Ro‘yxatdan o‘tish', 'Sign up'],
  ['주 메뉴', 'Asosiy menyu', 'Main menu'], ['아래 메뉴', 'Pastki menyu', 'Bottom menu'], ['메뉴 열기', 'Menyuni ochish', 'Open menu'],
  ['홈', 'Bosh sahifa', 'Home'], ['전체', 'Menyu', 'Menu'],
  ['출퇴근', 'Kelish-ketish', 'Clock in/out'],
  ['내 근태', 'Mening davomatim', 'My attendance'], ['인사관리', 'Xodimlar', 'HR'],
  ['추가 근무', 'Qo‘shimcha ish', 'Overtime'],
  ['급여명세서', 'Oylik varaqasi', 'Payslip'],
  ['도급사', 'Pudratchi', 'Contractor'], ['임시직', 'Vaqtinchalik xodim', 'Temporary staff'],
  ['언어', 'Til', 'Language'],
  ['저장', 'Saqlash', 'Save'], ['취소', 'Bekor qilish', 'Cancel'], ['닫기', 'Yopish', 'Close'], ['선택', 'Tanlang', 'Select'],
  // 가입
  ['회원가입', 'Ro‘yxatdan o‘tish', 'Sign up'],
  ['가입하면 바로 출퇴근을 찍을 수 있습니다. 이미 ERP 아이디가 있으면 가입하지 말고 그 아이디로 로그인하세요.', 'Ro‘yxatdan o‘tgach, darhol kelish-ketishni belgilashingiz mumkin. ERP loginingiz bo‘lsa, qayta ro‘yxatdan o‘tmang, o‘sha login bilan kiring.', 'You can clock in right after signing up. If you already have an ERP ID, do not sign up again. Log in with that ID.'],
  ['휴대폰번호 (아이디)', 'Telefon raqami (login)', 'Phone number (your ID)'],
  ['비밀번호 (숫자 4자리 이상)', 'Parol (kamida 4 ta raqam)', 'Password (4 or more digits)'],
  ['비밀번호 한 번 더', 'Parolni yana bir marta kiriting', 'Password again'],
  ['이름', 'Ism', 'Name'],
  ['출퇴근 설문에 적던 이름과 같게', 'Avval so‘rovnomada yozgan ismingiz bilan bir xil', 'Same name you used in the attendance survey'],
  ['개인정보 이용 동의 (필수)', 'Shaxsiy ma’lumotlardan foydalanishga roziman (majburiy)', 'I agree to the use of my personal information (required)'],
  ['위치정보 이용 동의 (필수)', 'Joylashuv ma’lumotidan foydalanishga roziman (majburiy)', 'I agree to the use of my location (required)'],
  ['내용 보기', 'Batafsil', 'Read more'],
  ['모으는 것: 이름, 휴대폰번호, 출퇴근 기록', 'Yig‘iladigan ma’lumotlar: ism, telefon raqami, kelish-ketish yozuvlari', 'What we collect: name, phone number, attendance records'],
  ['쓰는 곳: 본인 확인, 근태 관리, 급여 계산', 'Maqsadi: shaxsni tasdiqlash, davomatni yuritish, ish haqini hisoblash', 'What it is used for: confirming who you are, attendance, pay calculation'],
  ['보관: 퇴직한 뒤 3년까지', 'Saqlash muddati: ishdan ketganingizdan keyin 3 yilgacha', 'How long it is kept: up to 3 years after you leave the company'],
  ['동의하지 않을 수 있습니다. 그러면 앱 대신 지금처럼 설문으로 출퇴근을 적습니다.', 'Rozi bo‘lmasligingiz mumkin. Unda ilova o‘rniga avvalgidek so‘rovnoma orqali belgilaysiz.', 'You may refuse. In that case you record your attendance with the survey, as before.'],
  ['출근·퇴근 버튼을 누르는 순간에만 휴대폰 위치를 확인합니다. 그 밖의 시간에는 확인하지 않습니다.', 'Telefon joylashuvi faqat «Kelish» yoki «Ketish» tugmasi bosilgan paytda tekshiriladi. Boshqa vaqtda tekshirilmaydi.', 'Your phone location is checked only at the moment you press Clock in or Clock out. It is not checked at any other time.'],
  ['쓰는 곳: 근무지에서 찍었는지 확인', 'Maqsadi: ish joyida belgilanganini tekshirish', 'What it is used for: checking that you clocked in or out at the workplace'],
  ['남기는 것: 근무지 안인지 밖인지, 근무지까지의 거리, 휴대폰이 알려 준 오차. 지도 위치(좌표)는 따로 동의한 경우에만 저장합니다.', 'Saqlanadigan ma’lumotlar: ish joyi ichida yoki tashqarisida ekani, ish joyigacha masofa, telefon ko‘rsatgan xatolik. Xaritadagi joylashuv (koordinatalar) faqat alohida rozilik bersangiz saqlanadi.', 'What is kept: whether you were inside the workplace, the distance to it, and the accuracy reported by your phone. Your map position (coordinates) is saved only if you agree separately.'],
  ['보관: 출퇴근 기록과 같이 퇴직한 뒤 3년까지. 다른 곳에 주지 않습니다.', 'Saqlash muddati: kelish-ketish yozuvlari kabi ishdan ketganingizdan keyin 3 yilgacha. Boshqalarga berilmaydi.', 'How long it is kept: up to 3 years after you leave, like attendance records. It is not given to anyone else.'],
  ['동의하지 않거나 나중에 그만둘 수 있습니다. 그러면 설문으로 출퇴근을 적습니다.', 'Rozi bo‘lmasligingiz yoki keyinroq rozilikni qaytarib olishingiz mumkin. Unda so‘rovnoma orqali belgilaysiz.', 'You may refuse, or withdraw later. In that case you record your attendance with the survey.'],
  ['가입하고 시작하기', 'Ro‘yxatdan o‘tish va boshlash', 'Sign up and start'],
  ['로그인으로 돌아가기', 'Kirish sahifasiga qaytish', 'Back to log in'],
  ['가입했습니다. {0} 님, 반갑습니다.', 'Ro‘yxatdan o‘tdingiz. Xush kelibsiz, {0}!', 'You are signed up. Welcome, {0}!'],
  ['가입했습니다. 로그인해 주세요.', 'Ro‘yxatdan o‘tdingiz. Endi kiring.', 'You are signed up. Please log in.'],
  // 비밀번호
  ['비밀번호 바꾸기', 'Parolni o‘zgartirish', 'Change password'], ['바꾸기', 'O‘zgartirish', 'Change'],
  ['지금 비밀번호', 'Hozirgi parol', 'Current password'], ['새 비밀번호', 'Yangi parol', 'New password'], ['새 비밀번호 한 번 더', 'Yangi parol yana bir marta', 'New password again'],
  ['숫자 4자리 이상', 'Kamida 4 ta raqam', '4 or more digits'],
  ['비밀번호를 바꿨습니다.', 'Parol o‘zgartirildi.', 'Password changed.'],
  ['비밀번호가 서로 다릅니다.', 'Parollar bir xil emas.', 'The passwords do not match.'],
  // 출퇴근
  ['출근', 'Kelish', 'Clock in'], ['퇴근', 'Ketish', 'Clock out'],
  ['{0}에 출근했습니다', 'Ishga kelgan vaqt: {0}', 'Clocked in at {0}'],
  ['마지막 기록 {0} 출근', 'Oxirgi yozuv: {0}, kelish', 'Last record: {0}, clock in'], ['마지막 기록 {0} 퇴근', 'Oxirgi yozuv: {0}, ketish', 'Last record: {0}, clock out'],
  ['아직 찍은 기록이 없습니다', 'Hali yozuv yo‘q', 'No records yet'],
  ['근무조', 'Smena', 'Shift'], ['센터', 'Markaz', 'Center'], ['센터를 먼저 골라 주세요.', 'Avval markazni tanlang.', 'Choose the center first.'],
  ['지금 계신 곳은 {0}입니다. {1}의 근무조를 골라 다시 눌러 주세요.', 'Siz hozir {0} dasiz. {1} smenasini tanlab, qayta bosing.', 'You are at {0}. Choose a shift for {1} and tap again.'],
  ['요청사항', 'Izoh', 'Note'], ['추가근무·요청사항', 'Qo‘shimcha ish va izoh', 'Overtime and note'],
  ['추가근무', 'Qo‘shimcha ish', 'Overtime'], ['휴일특근', 'Dam olish kunidagi ish', 'Holiday work'], ['시간 고침', 'Vaqt tuzatilgan', 'Time corrected'], ['반차', 'Yarim kun ta’til', 'Half day off'],
  ['예: 오전 반차', 'Izoh yozing', 'Write a note'], ['예: 18:00~20:00 잔업, 오전 반차', 'Masalan: 18:00~20:00', 'For example: 18:00~20:00'],
  ['누르는 순간에만 위치를 확인합니다.', 'Joylashuv faqat tugma bosilganda tekshiriladi.', 'Your location is checked only when you press a button.'],
  ['추가 근무 신청', 'Qo‘shimcha ishga ariza', 'Request overtime'], ['추가 근무 신청 · 승인 대기 {0}건', 'Qo‘shimcha ishga ariza · {0} ta kutilmoqda', 'Request overtime · {0} waiting'],
  ['승인 요청', 'Tasdiqlash so‘rovi', 'Approval request'], ['승인 대기', 'Kutilmoqda', 'Waiting'], ['인정 안 됨', 'Qabul qilinmadi', 'Not accepted'],
  ['{0}월 내 근태', '{0}-oy davomatim', 'My attendance, month {0}'],
  ['지각', 'Kechikish', 'Late'], ['기록 빠짐', 'Yozuv yo‘q', 'Missing'], ['{0}일', '{0} kun', '{0} days'], ['{0}회', '{0} marta', '{0} times'],
  ['최근 찍은 기록', 'Oxirgi yozuvlar', 'Recent records'], ['날짜별 기록', 'Kunlar bo‘yicha', 'By date'],
  ['설문', 'So‘rovnoma', 'Survey'], ['근무지', 'Ish joyi', 'Workplace'], ['위치 모름', 'Joylashuv noma’lum', 'Location unknown'],
  ['센터 밖', 'Markazdan tashqarida', 'Outside the center'], ['센터 밖 {0}', 'Markazdan tashqarida {0}', 'Outside the center {0}'],
  ['잘못된 기록은 관리자에게 알려 주세요.', 'Yozuv noto‘g‘ri bo‘lsa, menejerga ayting.', 'Tell a manager if a record is wrong.'],
  ['전 직원 근태 관리', 'Barcha xodimlar davomati', 'All staff attendance'],
  ['지각 {0}분', '{0} daqiqa kechikish', '{0} min late'], ['조기퇴근 {0}', 'Erta ketish: {0}', 'Left early: {0}'], ['정상', 'Normal', 'Normal'], ['확인 필요', 'Tekshirish kerak', 'Needs checking'],
  ['출근 기록 없음', 'Kelish yozuvi yo‘q', 'No clock-in'], ['퇴근 기록 없음', 'Ketish yozuvi yo‘q', 'No clock-out'], ['근무 중', 'Ishda', 'Working'],
  ['근무조를 골라 주세요.', 'Smenani tanlang.', 'Please choose your shift.'],
  ['{0}에 이미 출근을 찍었습니다. 한 번 더 찍을까요?', '{0} da kelish belgilangan. Yana belgilaysizmi?', 'You already clocked in at {0}. Do it again?'],
  ['{0}에 이미 퇴근을 찍었습니다. 한 번 더 찍을까요?', '{0} da ketish belgilangan. Yana belgilaysizmi?', 'You already clocked out at {0}. Do it again?'],
  ['위치를 확인하는 중입니다…', 'Joylashuv tekshirilmoqda…', 'Checking your location…'], ['저장하는 중입니다…', 'Saqlanmoqda…', 'Saving…'],
  ['찍지 않았습니다.', 'Belgilanmadi.', 'Not recorded.'],
  ['승인을 요청했습니다. 승인되면 {0} 출근으로 인정됩니다.', 'So‘rov yuborildi. Tasdiqlansa, kelish vaqti {0} bo‘ladi.', 'Request sent. Once approved, your clock-in time will be {0}.'],
  ['승인을 요청했습니다. 승인되면 {0} 퇴근으로 인정됩니다.', 'So‘rov yuborildi. Tasdiqlansa, ketish vaqti {0} bo‘ladi.', 'Request sent. Once approved, your clock-out time will be {0}.'],
  ['{0} 출근했습니다.', '{0} — ishga keldingiz.', '{0} Clocked in.'], ['{0} 퇴근했습니다.', '{0} — ishdan ketdingiz.', '{0} Clocked out.'],
  // 근무조 정원 (12-31)
  ['정원 초과', 'Joy to‘lgan', 'Shift full'], ['지정 근무조', 'Belgilangan smena', 'Assigned shift'],
  ['{0} 근무조는 정원이 찼습니다.', '{0} smenasida joy to‘lgan.', 'The {0} shift is already full.'],
  ['{0} 근무조로 인정됩니다.', 'Siz {0} smenasida hisoblanasiz.', 'You are counted in the {0} shift.'],
  ['고를 수 있는 근무조가 없습니다. 출퇴근은 그대로 찍히고, 근무조는 관리자가 정합니다.', 'Siz uchun smena yo‘q. Kelish-ketish baribir yoziladi, smenani administrator belgilaydi.', 'There is no shift for you to choose. You can still clock in and out, and a manager will set your shift.'],
  ['{0}부터 인정', '{0} dan hisoblanadi', 'Counted from {0}'], ['이의 신청', 'E’tiroz bildirish', 'Appeal'],
  ['일찍 찍어도 근무조가 시작하는 시각부터 인정됩니다. 일찍 일한 시간이 있으면 [이의 신청]을 눌러 사유를 적어 주세요. 승인된 시간만 더해집니다.', 'Erta belgilasangiz ham vaqt smena boshlanishidan hisoblanadi. Erta ishlagan bo‘lsangiz, «E’tiroz bildirish»ni bosib sababini yozing. Faqat tasdiqlangan vaqt qo‘shiladi.', 'Even if you clock in early, time is counted from the start of your shift. If you worked before that, press [Appeal] and write the reason. Only approved time is added.'],
  ['관리자가 확인합니다.', 'Administrator tekshiradi.', 'A manager will check it.'],
  ['{0}에서 찍었습니다.', 'Joy: {0}.', 'Place: {0}.'],
  ["근무지에서 {0} 떨어져 있어 '센터 밖'으로 남습니다.", 'Ish joyidan {0} uzoqdasiz, «markazdan tashqarida» deb yoziladi.', 'You are {0} from the workplace, so it is recorded as outside the center.'],
  ["위치를 알 수 없어 '위치 모름'으로 남습니다.", 'Joylashuv aniqlanmadi, «joylashuv noma’lum» deb yoziladi.', 'Your location could not be found, so it is recorded as unknown.'],
  ['저장되지 않았습니다. {0}', 'Saqlanmadi. {0}', 'Not saved. {0}'],
  ['저장되지 않았습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.', 'Saqlanmadi. Internetni tekshirib, qayta bosing.', 'Not saved. Check your internet connection and try again.'],
  ['위치를 확인하지 못했습니다', 'Joylashuv aniqlanmadi', 'Could not find your location'],
  ['위치 없이 찍으면 관리자 승인이 필요할 수 있습니다.', 'Joylashuvsiz belgilasangiz, menejer tasdig‘i kerak bo‘lishi mumkin.', 'Without a location, a manager may have to approve it.'],
  ['위치 없이 출근', 'Joylashuvsiz: kelish', 'Clock in without location'], ['위치 없이 퇴근', 'Joylashuvsiz: ketish', 'Clock out without location'], ['다시 시도', 'Qayta urinish', 'Try again'],
  ['근무지 밖입니다', 'Siz ish joyidan tashqaridasiz', 'You are outside the workplace'], ['위치를 알 수 없습니다', 'Joylashuv noma’lum', 'Your location is unknown'],
  ['{0}에서 <b>{1}</b> 떨어져 있어 바로 인정되지 않습니다. 근무지 안이라면 창가로 옮겨 다시 눌러 보세요.', 'Siz {0} dan <b>{1}</b> uzoqdasiz, shuning uchun darhol qabul qilinmaydi. Ish joyida bo‘lsangiz, deraza yoniga o‘tib qayta bosing.', 'You are <b>{1}</b> from {0}, so it is not accepted right away. If you are at the workplace, move near a window and try again.'],
  ['근무지 안인지 알 수 없어 바로 인정되지 않습니다. 근무지 안이라면 창가로 옮겨 다시 눌러 보세요.', 'Ish joyida ekaningiz aniqlanmadi, shuning uchun darhol qabul qilinmaydi. Ish joyida bo‘lsangiz, deraza yoniga o‘tib qayta bosing.', 'We cannot tell if you are at the workplace, so it is not accepted right away. If you are there, move near a window and try again.'],
  ['그대로 찍어야 하면 사유를 적어 주세요', 'Shu holda belgilash kerak bo‘lsa, sababini yozing', 'If you still need to record it, write the reason'],
  ['예: 센터 안인데 위치가 안 맞음, 외근', 'Masalan: markaz ichidaman, lekin joylashuv noto‘g‘ri', 'For example: I am inside, but the location is wrong'],
  ['관리자가 승인하면 누른 시각 {0}으로 인정됩니다.', 'Menejer tasdiqlasa, tugma bosilgan vaqt ({0}) hisobga olinadi.', 'Once a manager approves it, the time you pressed ({0}) is used.'],
  ['닫고 다시 찍기', 'Yopib, qayta belgilash', 'Close and try again'],
  ['위치정보 이용 동의', 'Joylashuvdan foydalanishga rozilik', 'Consent to use your location'], ['동의하고 찍기', 'Roziman, belgilash', 'Agree and record'],
  ['찍은 위치 저장 동의', 'Belgilangan joyni saqlashga rozilik', 'Consent to save where you clocked in'], ['위치 저장 동의', 'Joylashuvni saqlash roziligi', 'Location saving consent'],
  ['저장 안 함', 'Saqlanmasin', 'Do not save'], ['위치 저장에 동의', 'Saqlashga roziman', 'Agree to save'],
  ['지금은 저장하고 있습니다.', 'Hozir saqlanmoqda.', 'Your location is being saved now.'], ['지금은 저장하지 않습니다.', 'Hozir saqlanmayapti.', 'Your location is not being saved now.'],
  ['출근·퇴근을 누른 위치(좌표)를 저장해 승인하는 관리자가 지도로 확인합니다.', '«Kelish» yoki «Ketish» bosilgan joy (koordinatalar) saqlanadi va tasdiqlovchi menejer uni xaritada ko‘radi.', 'The place (coordinates) where you press Clock in or Clock out is saved, and the manager who approves it sees it on a map.'],
  ['누르는 순간의 위치만 저장하고 90일 뒤에 지웁니다. 다른 곳에 주지 않습니다.', 'Faqat tugma bosilgan paytdagi joy saqlanadi va 90 kundan keyin o‘chiriladi. Boshqalarga berilmaydi.', 'Only the place at the moment you press is saved, and it is deleted after 90 days. It is not given to anyone else.'],
  ['동의하지 않아도 출퇴근은 지금처럼 찍을 수 있습니다.', 'Rozi bo‘lmasangiz ham, kelish-ketishni avvalgidek belgilashingiz mumkin.', 'Even if you do not agree, you can clock in and out as you do now.'],
  ['나중에 [위치 저장 동의]에서 그만둘 수 있고, 그때 저장한 위치를 모두 지웁니다.', 'Keyinroq [Joylashuvni saqlash roziligi] orqali bekor qilishingiz mumkin, shunda saqlangan joylar hammasi o‘chiriladi.', 'You can stop later under [Location saving consent], and all saved places are then deleted.'],
  ['이제 찍은 위치를 저장합니다.', 'Endi belgilangan joy saqlanadi.', 'Your location will be saved from now on.'], ['저장한 위치를 지웠습니다.', 'Saqlangan joylar o‘chirildi.', 'Saved locations were deleted.'],
  ['위치 권한이 꺼져 있습니다. 휴대폰 설정에서 이 앱(또는 사파리)의 위치를 허용해 주세요.', 'Joylashuvga ruxsat yo‘q. Telefon sozlamalarida shu ilova (yoki Safari) uchun joylashuvga ruxsat bering.', 'Location permission is off. Allow location for this app (or Safari) in your phone settings.'],
  ['지금 위치를 찾지 못했습니다. 휴대폰의 위치(GPS)가 켜져 있는지 확인해 주세요.', 'Joylashuv topilmadi. Telefonda joylashuv (GPS) yoqilganini tekshiring.', 'Your location was not found. Check that location (GPS) is turned on.'],
  ['위치를 찾는 데 시간이 오래 걸립니다. 창가나 바깥에서 다시 해 주세요.', 'Joylashuvni topish uzoq davom etyapti. Deraza yonida yoki tashqarida qayta urinib ko‘ring.', 'Finding your location is taking too long. Try again near a window or outside.'],
  ['이 브라우저는 위치를 알려 주지 않습니다.', 'Bu brauzer joylashuvni bermaydi.', 'This browser does not provide a location.'],
  ['<b>앱처럼 쓰기</b><br>사파리의 <b>공유 버튼</b>을 누르고 <b>[홈 화면에 추가]</b>를 고르면 아이콘이 생깁니다. 처음 한 번만 다시 로그인하세요.', '<b>Ilova kabi foydalanish</b><br>Safarida <b>ulashish tugmasini</b> bosib, <b>[Bosh ekranga qo‘shish]</b> ni tanlang. Belgi paydo bo‘ladi. Birinchi marta qayta kirish kerak.', '<b>Use it like an app</b><br>In Safari, tap the <b>Share button</b> and choose <b>[Add to Home Screen]</b>. Log in again the first time.'],
  ['안내 닫기', 'Yopish', 'Close'],
  // 추가 근무
  ['근무 신청', 'Ariza berish', 'New request'],
  ['아직 적용 시작일이 없어 지금까지처럼 설문에 적은 추가 근무로 계산합니다.', 'Yangi tartib hali boshlanmagan. Qo‘shimcha ish avvalgidek so‘rovnoma bo‘yicha hisoblanadi.', 'The new rule has not started yet. Overtime is still counted from the survey, as before.'],
  ['{0}부터 승인된 추가 근무와 토요일·휴일 근무만 계산합니다. 실제로 일한 시간과 겹치는 만큼만 인정됩니다.', '{0} dan boshlab faqat tasdiqlangan qo‘shimcha ish va shanba, dam olish kunidagi ish hisoblanadi. Faqat haqiqatda ishlangan vaqt qabul qilinadi.', 'From {0}, only approved overtime and Saturday or holiday work is counted, and only for the time you actually worked.'],
  ['미승인 근무', 'Tasdiqlanmagan ish', 'Unapproved work'],
  ['승인 없이 일한 시간이라 급여에 들어가지 않았습니다. 필요한 근무였다면 뒤늦게라도 승인할 수 있습니다.', 'Tasdiqsiz ishlangan vaqt ish haqiga kirmagan. Zarur ish bo‘lgan bo‘lsa, keyin ham tasdiqlash mumkin.', 'This time was worked without approval and is not in your pay. If the work was needed, it can still be approved.'],
  ['출근 {0}', 'Kelish {0}', 'In {0}'], ['퇴근 {0}', 'Ketish {0}', 'Out {0}'], ['토요일·휴일 근무', 'shanba yoki dam olish kuni', 'Saturday or holiday'],
  ['뒤늦게 신청', 'Hozir ariza berish', 'Request now'],
  ['신청 내역', 'Arizalar', 'Requests'], ['최근 60일', 'Oxirgi 60 kun', 'Last 60 days'],
  ['신청한 근무가 없습니다.', 'Ariza yo‘q.', 'No requests.'],
  ['승인', 'Tasdiqlandi', 'Approved'], ['반려', 'Rad etildi', 'Rejected'], ['신청 취소', 'Arizani bekor qilish', 'Cancel request'], ['신청', 'Yuborish', 'Send'],
  ['{0}이(가) 대신 신청', '{0} siz uchun ariza bergan', 'Requested for you by {0}'],
  ['{0} 신청', '{0} yuborildi', '{0} requested'], ['{0} 승인', '{0} tasdiqladi', '{0} approved'], ['{0} 반려', '{0} rad etdi', '{0} rejected'], ['사유: {0}', 'Sabab: {0}', 'Reason: {0}'],
  ['승인#', 'Tasdiqlash', 'Approve'], ['반려#', 'Rad etish', 'Reject'], // 끝에 # : 버튼일 때
  ['이 신청을 취소할까요?', 'Bu ariza bekor qilinsinmi?', 'Cancel this request?'], ['신청을 취소했습니다.', 'Ariza bekor qilindi.', 'Request canceled.'],
  ['신청했습니다. 승인되면 계산에 들어갑니다.', 'Ariza yuborildi. Tasdiqlansa, hisobga olinadi.', 'Request sent. It will be counted once approved.'],
  ['날짜', 'Sana', 'Date'], ['시작 시각', 'Boshlanish vaqti', 'Start time'], ['끝 시각', 'Tugash vaqti', 'End time'], ['사유', 'Sabab', 'Reason'],
  ['예: 물량이 많아 상차 마무리', 'Masalan: yuk ko‘p, yuklashni tugatish', 'For example: many goods, finishing loading'],
  ['평일은 근무조가 시작하기 전이나 끝난 뒤의 시간만, 토요일·휴일은 일할 시간 전체를 적어 주세요. 자정을 넘기면 시작한 날짜로 신청합니다.', 'Ish kunlari faqat smenadan oldingi yoki keyingi vaqtni, shanba va dam olish kunlari butun ish vaqtini yozing. Yarim tundan o‘tsa, boshlangan sana bilan ariza bering.', 'On weekdays, enter only the time before or after your shift. On Saturdays and holidays, enter the whole time. If it goes past midnight, use the start date.'],
  ['{0} 근무', '{0}: ish', '{0}: work'],
  // 매니저 이상도 보는 메뉴와 승인 안내 (직원 화면에 두 언어가 섞이지 않게)
  ['대시보드', 'Boshqaruv paneli', 'Dashboard'], ['수송관리', 'Tashish', 'Transport'], ['배차 관리', 'Reyslar', 'Dispatch'], ['배차', 'Reyslar', 'Dispatch'], ['배차 등록', 'Yangi reys', 'Add'], ['모두', 'Hammasi', 'All'],
  ['수송 정산', 'Tashish hisob-kitobi', 'Transport settlement'], ['손익 분석', 'Foyda va zarar', 'Profit analysis'], ['수송 단가', 'Tashish narxlari', 'Transport rates'],
  ['견적·계약관리', 'Takliflar va shartnomalar', 'Quotes and contracts'], ['견적 등록', 'Yangi taklif', 'New quote'], ['견적 기준', 'Taklif me’yorlari', 'Quote standards'], ['계약 단가', 'Shartnoma narxlari', 'Contract prices'],
  ['계약 등록', 'Yangi shartnoma', 'New contract'], ['계약 조회', 'Shartnomalar ro‘yxati', 'Contract list'],
  ['정산관리', 'Hisob-kitob', 'Settlement'], ['정산 검증', 'Hisobni tekshirish', 'Settlement check'], ['정산서 출력', 'Hisobni chop etish', 'Print settlement'], ['청구데이터', 'Hisob ma’lumotlari', 'Billing data'],
  ['직원 등록', 'Xodimlar ro‘yxati', 'Staff'], ['근태 관리', 'Davomat', 'Attendance'], ['급여 관리', 'Ish haqi', 'Payroll'], ['도급 관리', 'Pudrat', 'Outsourcing'], ['임시직 관리', 'Vaqtinchalik xodimlar', 'Temporary staff'],
  ['기준정보', 'Asosiy ma’lumotlar', 'Basic data'], ['거래처 관리', 'Hamkorlar', 'Partners'], ['센터 등록', 'Markazlar', 'Centers'], ['배차 기준정보', 'Reys sozlamalari', 'Dispatch settings'],
  ['준비중', 'Tayyorlanmoqda', 'Coming soon'], ['예정', 'Tez orada', 'Soon'], ['비품관리', 'Jihozlar', 'Supplies'], ['지출관리', 'Xarajatlar', 'Expenses'], ['손익관리', 'Foyda va zarar', 'Profit and loss'], ['설정', 'Sozlamalar', 'Settings'], ['권한 관리', 'Ruxsatlar', 'Permissions'], ['매칭 관리', 'Moslashtirish', 'Matching'],
  ['대표', 'Direktor', 'CEO'], ['수석매니저', 'Bosh menejer', 'Lead manager'], ['책임매니저', 'Katta menejer', 'Senior manager'], ['매니저', 'Menejer', 'Manager'], ['임시직', 'Vaqtinchalik xodim', 'Temporary staff'],
  ['<b>승인할 추가 근무 {0}건</b>이 있습니다. 눌러서 확인하세요.', '<b>Tasdiqlash kerak bo‘lgan qo‘shimcha ish: {0} ta.</b> Ko‘rish uchun bosing.', '<b>{0} overtime requests to approve.</b> Tap to check.'],
  ['<b>승인할 출퇴근 {0}건</b>이 있습니다. 눌러서 근태 관리에서 확인하세요.', '<b>Tasdiqlash kerak bo‘lgan kelish-ketish: {0} ta.</b> Ko‘rish uchun bosing.', '<b>{0} clock records to approve.</b> Tap to check in Attendance.'],
  ['적용 시작일', 'Boshlanish sanasi', 'Start date'], ['내 신청', 'Mening arizalarim', 'My requests'], ['승인을 기다리는 신청이 없습니다.', 'Kutilayotgan ariza yo‘q.', 'No requests are waiting.'],
  ['{0}부터 승인된 추가 근무와 토요일·휴일 근무만 계산합니다. 실제로 일한 시간과 겹치는 만큼만 인정됩니다. 승인은 수석이 하고, 대표님은 모든 신청과 결과를 봅니다. 수석 본인의 신청은 대표님이 승인합니다.', '{0} dan boshlab faqat tasdiqlangan qo‘shimcha ish va shanba, dam olish kunidagi ish hisoblanadi. Faqat haqiqatda ishlangan vaqt qabul qilinadi. Arizalarni bosh menejer tasdiqlaydi, direktor hammasini ko‘radi. Bosh menejerning arizasini direktor tasdiqlaydi.', 'From {0}, only approved overtime and Saturday or holiday work is counted, and only for the time actually worked. The lead manager approves, and the CEO sees every request and result. The CEO approves the lead manager’s own requests.'],
  ['아직 적용 시작일이 없어 지금까지처럼 설문에 적은 추가 근무로 계산합니다. [적용 시작일]을 정하면 그날부터 승인된 것만 계산합니다.', 'Yangi tartib hali boshlanmagan. Qo‘shimcha ish avvalgidek so‘rovnoma bo‘yicha hisoblanadi. [Boshlanish sanasi] belgilansa, shu kundan faqat tasdiqlangani hisoblanadi.', 'The new rule has not started yet. Overtime is still counted from the survey. Once you set a [Start date], only approved work counts from that day.'],
  ['아직 적용 시작일이 없어 지금까지처럼 설문에 적은 추가 근무로 계산합니다. [적용 시작일]을 정하면 그날부터 승인된 것만 계산합니다. 승인은 수석이 하고, 대표님은 모든 신청과 결과를 봅니다. 수석 본인의 신청은 대표님이 승인합니다.', 'Yangi tartib hali boshlanmagan. Qo‘shimcha ish avvalgidek so‘rovnoma bo‘yicha hisoblanadi. [Boshlanish sanasi] belgilansa, shu kundan faqat tasdiqlangani hisoblanadi. Arizalarni bosh menejer tasdiqlaydi, direktor hammasini ko‘radi.', 'The new rule has not started yet. Overtime is still counted from the survey. Once you set a [Start date], only approved work counts from that day. The lead manager approves, and the CEO sees every request and result.'],
  ['확인하고 승인', 'Tekshirib tasdiqlash', 'Check and approve'], ['승인 취소', 'Tasdiqni bekor qilish', 'Undo approval'], ['승인했습니다.', 'Tasdiqlandi.', 'Approved.'], ['반려했습니다.', 'Rad etildi.', 'Rejected.'], ['승인 취소했습니다.', 'Tasdiq bekor qilindi.', 'Approval undone.'],
  ['직원이 볼 사유', 'Xodim ko‘radigan sabab', 'Reason shown to the employee'], ['직원', 'Xodim', 'Employee'], ['{0} 승인 취소', '{0}: tasdiqni bekor qilish', '{0}: undo approval'],
  ['이 날부터 승인된 것만 계산', 'Shu kundan faqat tasdiqlangani hisoblanadi', 'Count only approved work from this day'], ['저장', 'Saqlash', 'Save'], ['저장했습니다.', 'Saqlandi.', 'Saved.'],
  ['그 전 날짜는 지금까지처럼 설문에 적은 대로 계산합니다. 비워 두면 적용하지 않습니다. ERP에 로그인하는 우리 직원에게만 적용되고, 도급사 직원과 임시직은 지금 방식 그대로입니다. 휴일은 급여 관리에 등록한 휴무일을 따릅니다.', 'Undan oldingi kunlar so‘rovnoma bo‘yicha hisoblanadi. Bo‘sh qoldirilsa, qo‘llanmaydi. Faqat ERP ga kiradigan o‘z xodimlarimizga tegishli, pudrat va vaqtinchalik xodimlar uchun o‘zgarmaydi. Dam olish kunlari ish haqi bo‘limidagi ro‘yxatga ko‘ra olinadi.', 'Earlier days are still counted from the survey. Leave it empty to not apply the rule. It applies only to our own staff who log in to the ERP; outsourced and temporary staff stay as they are. Holidays follow the days off set in Payroll.'],
  ['이미 적용 중인 날짜를 바꾸면 확정하지 않은 급여가 다시 계산됩니다. 바꿀까요?', 'Sana o‘zgartirilsa, tasdiqlanmagan ish haqi qayta hisoblanadi. O‘zgartirilsinmi?', 'Changing the date recalculates pay that is not final. Change it?'],
  // 서버가 보내는 안내
  ['입력값을 확인하세요.', 'Kiritilgan ma’lumotni tekshiring.', 'Please check what you entered.'],
  ['아이디 또는 비밀번호가 맞지 않습니다.', 'Login yoki parol noto‘g‘ri.', 'The ID or password is wrong.'],
  ['로그인이 필요합니다.', 'Tizimga kiring.', 'Please log in.'], ['로그인이 만료되었습니다. 다시 로그인하세요.', 'Kirish muddati tugadi. Qayta kiring.', 'Your login has expired. Please log in again.'],
  ['권한이 없습니다.', 'Ruxsat yo‘q.', 'You do not have permission.'], ['서버 응답을 읽을 수 없습니다.', 'Server javobini o‘qib bo‘lmadi.', 'Could not read the server response.'],
  ['서버가 요청을 처리하지 못했습니다. 잠시 뒤 다시 해 주세요. ({0})', 'Server so‘rovni bajara olmadi. Birozdan keyin qayta urining. ({0})', 'The server could not process the request. Please try again shortly. ({0})'],
  ['비밀번호를 여러 번 틀려 잠겼습니다. 대표나 수석매니저에게 풀어 달라고 해 주세요.', 'Parol ko‘p marta noto‘g‘ri kiritildi va login qulflandi. Menejerdan ochib berishni so‘rang.', 'Locked after too many wrong passwords. Ask a manager to unlock it.'],
  ['비밀번호를 여러 번 틀려 잠시 잠겼습니다. {0}분 뒤에 다시 해 주세요.', 'Parol ko‘p marta noto‘g‘ri kiritildi. {0} daqiqadan keyin qayta urining.', 'Locked for a while after too many wrong passwords. Try again in {0} minutes.'],
  ['이 인터넷 주소에서 시도가 너무 많습니다. 잠시 뒤에 다시 해 주세요.', 'Urinishlar juda ko‘p. Birozdan keyin qayta urining.', 'Too many attempts. Please try again later.'],
  ['비밀번호가 너무 깁니다.', 'Parol juda uzun.', 'The password is too long.'],
  ['비밀번호는 띄어쓰기 없이 {0}자리 이상으로 정해 주세요.', 'Parol bo‘sh joysiz, kamida {0} ta belgidan iborat bo‘lsin.', 'Use at least {0} characters with no spaces.'],
  ['현재 비밀번호가 맞지 않습니다.', 'Hozirgi parol noto‘g‘ri.', 'The current password is wrong.'],
  ['휴대폰 번호만 아이디로 쓸 수 있습니다. 예: 010-1234-5678', 'Login sifatida faqat telefon raqami ishlatiladi. Masalan: 010-1234-5678', 'Only a mobile number can be used as the ID. For example: 010-1234-5678'],
  ['이름을 적어 주세요.', 'Ismingizni yozing.', 'Please enter your name.'],
  ['개인정보 이용에 동의해야 가입할 수 있습니다.', 'Ro‘yxatdan o‘tish uchun shaxsiy ma’lumotlardan foydalanishga rozilik kerak.', 'You must agree to the use of personal information to sign up.'],
  ['위치정보 이용에 동의해야 가입할 수 있습니다.', 'Ro‘yxatdan o‘tish uchun joylashuvdan foydalanishga rozilik kerak.', 'You must agree to the use of your location to sign up.'],
  ['이 번호로는 가입할 수 없습니다. 관리자에게 알려 주세요.', 'Bu raqam bilan ro‘yxatdan o‘tib bo‘lmaydi. Menejerga ayting.', 'This number cannot be used to sign up. Please tell a manager.'],
  ['이미 가입한 번호입니다. 로그인해 주세요. 비밀번호를 모르거나 가입한 적이 없으면 관리자에게 알려 주세요.', 'Bu raqam ro‘yxatdan o‘tgan. Tizimga kiring. Parolni bilmasangiz yoki ro‘yxatdan o‘tmagan bo‘lsangiz, menejerga ayting.', 'This number is already signed up. Please log in. If you do not know the password or never signed up, tell a manager.'],
  ['이미 가입한 번호입니다. 로그인해 주세요.', 'Bu raqam ro‘yxatdan o‘tgan. Tizimga kiring.', 'This number is already signed up. Please log in.'],
  ['지금은 새로 가입한 사람이 너무 많습니다. 관리자에게 알려 주세요.', 'Hozir yangi foydalanuvchilar juda ko‘p. Menejerga ayting.', 'There are too many new sign-ups right now. Please tell a manager.'],
  ['회원가입 준비가 아직 끝나지 않았습니다. 관리자에게 알려 주세요.', 'Ro‘yxatdan o‘tish hali tayyor emas. Menejerga ayting.', 'Sign-up is not ready yet. Please tell a manager.'],
  ['시간이 지나 요청할 수 없습니다. 출근이나 퇴근을 다시 눌러 주세요.', 'Vaqt o‘tib ketdi. «Kelish» yoki «Ketish» tugmasini qayta bosing.', 'It is too late to send this request. Press Clock in or Clock out again.'],
  ['사유를 적어 주세요.', 'Sababini yozing.', 'Please write the reason.'], ['날짜를 골라 주세요.', 'Sanani tanlang.', 'Please choose a date.'],
  ['지난 {0}일부터 앞으로 {1}일까지만 신청할 수 있습니다.', 'Faqat oxirgi {0} kundan keyingi {1} kungacha ariza berish mumkin.', 'You can request only from {0} days ago to {1} days ahead.'],
  ['시작 시각을 골라 주세요.', 'Boshlanish vaqtini tanlang.', 'Please choose a start time.'], ['끝 시각을 골라 주세요.', 'Tugash vaqtini tanlang.', 'Please choose an end time.'],
  ['한 번에 16시간까지만 신청할 수 있습니다. 시작과 끝 시각을 확인해 주세요.', 'Bir martada ko‘pi bilan 16 soat. Boshlanish va tugash vaqtini tekshiring.', 'You can request up to 16 hours at a time. Check the start and end times.'],
  ['같은 날 겹치는 시간의 신청이 이미 있습니다.', 'Shu kuni bir xil vaqtga ariza bor.', 'You already have a request that overlaps this time.'],
  ['이미 처리한 신청입니다. 새로고침해 주세요.', 'Bu ariza ko‘rib chiqilgan. Sahifani yangilang.', 'This request was already handled. Please refresh.'],
  ['이 날이 든 급여를 이미 확정했습니다. 급여 관리에서 확정을 푼 뒤 처리하고 다시 확정해 주세요.', 'Bu kunning ish haqi allaqachon tasdiqlangan. Menejerga ayting.', 'Pay for this day is already final. Please tell a manager.'],
];

const exact = new Map(), patterns = [];
export function addTexts(rows) {
  if (COL === undefined) return;
  for (const [ko, ...to] of rows) {
    if (!/\{\d\}/.test(ko)) { exact.set(ko, to[COL]); continue; }
    const order = [...ko.matchAll(/\{(\d)\}/g)].map(m => m[1]);
    patterns.push({ re: new RegExp('^' + ko.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\d\}/g, '([\\s\\S]+?)') + '$'), order, tag: ko.includes('<'), dot: ko.includes(' · '), unit: ko.replace(/\{\d\}/g, '').length <= 3, to: to[COL], size: ko.length });
  }
  patterns.sort((a, b) => b.size - a.size); // 더 구체적인 문장 먼저
}
addTexts(TEXT);

/** 한국어 한 마디를 고른 언어로. 모르는 말이면 그대로. tag: 굵은 글씨가 섞인 문장은 표에도 그렇게 적힌 것만 */
export function tr(text, tag = false) {
  if (COL === undefined || !HANGUL.test(text)) return text;
  const s = String(text).trim().replace(/\s+/g, ' ');
  const hit = exact.get(s) ?? dates(s);
  if (hit !== undefined) return text.replace(text.trim(), () => hit);
  for (const p of patterns) {
    if (p.tag !== tag || (!tag && !p.dot && s.includes(' · '))) continue; // 점으로 이은 글은 아래에서 나눠서
    const m = p.re.exec(s);
    // '{0}일'처럼 짧은 것은 숫자가 있을 때만 ('적용 시작일'을 날수로 읽지 않게)
    if (m && (!p.unit || /\d/.test(m[1]))) return text.replace(text.trim(), () => p.to.replace(/\{(\d)\}/g, (_, k) => tr(m[1 + p.order.indexOf(k)])));
  }
  const sep = !tag && [' · ', ' / '].find(x => s.includes(x));
  return sep ? text.replace(text.trim(), () => s.split(sep).map(x => tr(x)).join(sep)) : text;
}
function dates(s) {
  const wd = c => DAYS['일월화수목금토'.indexOf(c)];
  let m = /^(\d+)월 (\d+)일 \(([일월화수목금토])\)$/.exec(s);
  if (m) return lang === 'uz' ? `${m[2]}-${MONTHS[m[1] - 1]} (${wd(m[3])})` : `${MONTHS[m[1] - 1]} ${m[2]} (${wd(m[3])})`;
  m = /^([\d/ :]+)\(([일월화수목금토])\)$/.exec(s);
  if (m) return `${m[1]}(${wd(m[2])})`;
  m = /^(?:(\d+)시간)?\s*(?:(\d+)분)?$/.exec(s);
  if (m && s) return [m[1] && `${m[1]} ${lang === 'uz' ? 'soat' : 'h'}`, m[2] && `${m[2]} ${lang === 'uz' ? 'daq' : 'min'}`].filter(Boolean).join(' ');
  return undefined;
}

// 관리자 화면은 번역하지 않음: 본문(.page)은 data-i18n 이 붙은 화면만
const skip = el => !!el.closest?.('script, style, [data-no-i18n]') || (!!el.closest?.('.page') && !el.closest('.page[data-i18n]'));
function apply(node) {
  if (node.nodeType === 3) {
    if (HANGUL.test(node.data) && node.parentElement && !skip(node.parentElement)) { const v = (node.parentElement.closest('button') && exact.get(`${node.data.trim()}#`)) || tr(node.data); if (v !== node.data) node.data = v; }
    return;
  }
  if (node.nodeType !== 1 || skip(node)) return;
  for (const a of ['placeholder', 'aria-label', 'title', 'alt']) {
    const v = node.getAttribute(a);
    if (v && HANGUL.test(v) && tr(v) !== v) node.setAttribute(a, tr(v));
  }
  if (!HANGUL.test(node.textContent) && !node.querySelector('[placeholder], [aria-label], [title], [alt]')) return;
  // 굵은 글씨가 섞인 문장은 어순이 달라 통째로 바꿈
  if (node.firstElementChild && [...node.children].every(c => ['B', 'BR', 'SPAN'].includes(c.tagName)) && [...node.childNodes].some(c => c.nodeType === 3 && HANGUL.test(c.data))) {
    const html = node.innerHTML, v = tr(html, true);
    if (v !== html) { node.innerHTML = v; return; }
  }
  [...node.childNodes].forEach(apply);
}

document.documentElement.lang = lang;
if (COL !== undefined) {
  new MutationObserver(list => list.forEach(m => (m.type === 'characterData' ? apply(m.target) : m.addedNodes.forEach(apply))))
    .observe(document.documentElement, { childList: true, characterData: true, subtree: true });
}
/** 이미 그려진 화면 바꾸기 (설치 안내 페이지) */
export const applyAll = () => { if (COL !== undefined) apply(document.body); };

/** 언어 고르는 버튼. 누르면 저장하고 화면을 새로 엶 */
export const langBar = () => !CAN_PICK ? '' : `<div class="langs" role="group" aria-label="Language" data-no-i18n>${Object.entries(LANGS).map(([k, v]) => `<button type="button" data-lang="${k}" lang="${k}" aria-pressed="${k === lang}">${v}</button>`).join('')}</div>`;
document.addEventListener('click', e => {
  const b = e.target.closest?.('[data-lang]');
  if (!b || b.dataset.lang === lang) return;
  localStorage.setItem(KEY, b.dataset.lang);
  location.reload();
});
