# BP프렌즈 ERP (bp-erp)

3PL 사내 운영 시스템. 1차 오픈은 **수송관리** 모듈이고, 같은 구조에 견적·근태·비품·지출·손익 모듈이 붙습니다.

- 서버: PHP 8.0 이상 + MySQL/MariaDB (카페24 일반 웹호스팅에서 그대로 동작, 별도 프레임워크·Composer 불필요)
- 웹: 빌드 없는 순수 HTML/CSS/JS (디자인 시안 기준: 네이비 `#0B2F6B`, 경고 주황 `#C2410C`, Inter + Noto Sans KR)
- 앱: 이후 React Native(안드로이드·아이폰)가 같은 `/api` 를 사용 (로그인 토큰 방식이라 웹·앱 공용)

## 수송관리에 들어간 기능

| 화면 | 내용 |
|---|---|
| 대시보드 | 오늘 배차 현황, 이번 달 매출·매입·마진·당사 귀책 비용, 확인 필요(미배정·도착 지연 우려·인수증 누락), 협력사 입력 도착 |
| 배차 관리 | 배차 등록·수정·상태, 예상 도착시간/도착 요청 시한(초과 시 경고), 운송 거리, 수송사·차량·기사, 매출·매입·마진 |
| 청구처 | 고객사 청구 / 당사 귀책(청구 없음 + 사유). 합적 시 여러 화주로 분할 청구(파렛트·중량·CBM 비율 또는 고정 금액, 원 단위 차액 자동 보정) |
| 운송 단가표 | **주소 기반** 단가: 시도 / 시군구 / 읍면동 (예: `경기 용인시 처인구 백암면`, `서울 강서구`) × 차종 × 고객사(매출)·수송사(매입). 배차 등록 때 자동 적용. CSV 일괄 등록 |
| 사진·인수증 | 카톡·문자로 받은 사진을 끌어다 놓기 / 붙여넣기(Ctrl+V) / 파일 선택. 큰 사진은 자동 축소. 인수증 누락은 정산에서 표시 |
| 카톡·문자 보내기 | 배차 정보를 고객사·기사·협력사용 문구로 만들어 **카톡 공유(채팅방 선택)** 또는 문자 발송, 발송 기록 저장 |
| 협력사 입력 링크 | 배차마다 링크 생성 → 카톡으로 협력사에 전달 → 협력사가 로그인 없이 기사명·연락처·차량번호·도착예정·운임 입력 → 배차에 바로 반영 → 직원 화면에 알림 → 직원이 버튼으로 고객사 단톡방에 공유 |
| 수송 정산 | 월별 고객사 정산(매출, 합적 분할분 반영)·청구처별 청구(화주별 내역 포함)·수송사 정산(매입, 인수증 확인), 거래처별 확정, 월 마감(마감 후 수정 잠금), 엑셀(CSV) 내보내기 |
| 견적관리 | 견적 등록(항목 8종 단가 + 직원용 원가·손익, 차수, 확정 잠금, 견적서 PDF 인쇄, 수송 단가·이전 견적 불러오기), 견적 기준(제목·운영 비고·기준 단가), 고객사별 단가표(확정 견적의 단가 조회). 칸 정의는 `Modules/Quote/Sections.php` 한 곳 |
| 계약관리 | 확정 견적 1건 → 계약 1건. 항목마다 정산구조(순차하불·동급)와 1~4차 협력사, 줄마다 하불 단가·손익률. 하불 단가는 단가 규칙(contract_rules: 지역별 기준 업체 × 비율·끝수)으로 자동 계산하고 직접 고친 칸은 유지. 설치비는 세트·배송·등급구분, 정산등급별로 수도권·지방권·제주권 1~5단계 단가와 손익(엑셀 계약단가 순서). 고객사 단가는 견적에서 복사해 고정이고 바뀌면 새 차수 견적으로 새 계약(이전 계약은 자동 종료). 견적 없이 직접 등록한 계약은 고객사 단가까지 계약에서 고침. 직원은 조회, 하불 단가는 `contract.cost` 권한만 |
| 정산운영 | **귀책 관리**(`FaultController.php`, `faults.js`, 111): 오출고·파손·재고 차이 등을 귀책처(당사·협력사·고객사)와 금액(고객사 배상, 처리 비용, 귀책처 청구)으로 등록. 당사 귀책 배차는 배차에서 읽어 자동으로 보이고 운송비도 저장하지 않고 배차에서 읽음(수송 정산과 같은 값). 당사 부담 = 배상 + 처리 비용 + 배차 운송비 − 청구(`FaultMath.php`). **추가 정산 관리**(`ExtraController.php`, `settlement-extras.js`): 계약 단가에 없는 청구·지급·공제를 모아 [정산서에 넣기]로 `settlement_doc_lines`(정산서 출력의 직접 추가한 항목)에 한 줄을 만듦. 금액이 문서로 들어가는 길은 그 표 하나. 정산서 출력에서 그 줄을 지우면 저절로 넣기 전으로 돌아옴. 배차 추가비는 참고로만 보임. 권한 `fault.view`·`fault.edit`, 추가 정산은 `settle.view`·`settle.edit` + `contract.cost` |
| 근태 관리 | 구글 시트(출퇴근 설문 응답)의 기록을 받아 일별·월별로 봄. 시트와 따로 만든 Apps Script 프로젝트(`www/assets/js/attendance-script.js`)가 처음에는 전체, 이후 새 응답 때와 10분마다 최근 100일 줄을 `/attendance/push` 로 보냄(연결 키 확인, 시트 공개 불필요). 기록은 시트에서만 고치고(시트에서 사라진 줄은 지우지 않고 `removed_at` 표시), 지각·조기퇴근·추가근무는 볼 때 `Attendance/Judge.php` 가 계산. 권한 `attendance.view`(대표·수석·선임), `attendance.edit`(대표·수석) |
| 앱 출퇴근·회원가입 | 휴대폰 화면(`mobile.js`, 좁은 화면이면 자동)에서 배차 확인·등록과 출퇴근. 가입(`/signup`)은 아이디 = 휴대폰번호, 대표·수석이 권한 관리에서 승인. 처음 직급 `worker` 는 본인 출퇴근만. 비밀번호는 `Core/Password.php`(직원·임시직 숫자 4자리부터, 매니저 이상 8자 이상 영문·숫자·특수기호, 안 맞으면 바꿀 때까지 메뉴가 안 열림), 반복 시도 제한은 `Core/LoginGuard.php`. 출퇴근(`Attendance/PunchController.php`)은 설문과 같은 `attendance_scans` 에 `source='app'` 로 쌓이고 이름(`attendance_name`)이 같으면 하루 한 줄로 합쳐짐. 근무지 반경(기본 50m) 밖이면 사유를 적어 요청하고 `attendance.edit` 가 승인하면 누른 시각으로 인정. 위치는 거리와 오차만 저장(좌표 저장 안 함) |
| 직원 등록 (인사관리) | 가입 전 직원을 먼저 등록(`StaffController.php`, `staff.js`, 093). 직원은 `users` 한 줄이고 가입 전에는 `no_login = 1`(임시 `login_id`, 로그인 불가). 가입 신청을 승인할 때 등록한 직원을 고르면 같은 줄에 아이디·비밀번호가 붙어 급여·근태가 이어짐. 번호나 이름이 같은 직원이 있으면 연결할지 반드시 골라야 함. 사원번호·입사일은 급여 설정이 생기면 그쪽 값을 씀. 가입한 직원의 직급도 여기서 바꿀 수 있고 규칙은 권한 관리와 같음(`UserController::assertRole`). 권한 `users.manage` |
| 소속과 지급처 | 소속(`users.company`, `companies`)은 화면에 보이는 이름, 지급처(급여 설정의 `employer`, `payroll_payers` 095)는 급여가 나가는 회사. 지급처는 `payroll.manage`와 본인 명세서에만 나감. 다른 화면으로 소속을 내보낼 때는 `Core/Affiliation::shown()`을 거침(지급처이면서 소속 목록에 없는 이름은 가림). 근태 관리는 등록한 직원이면 설문의 소속 대신 직원 등록의 소속을 씀 |
| 급여 관리 (인사관리) | 지급일 하나로 조회 → 확인 → 확정 → 명세서 공개(`payroll.js`). 계산은 `Payroll/Calc.php`(DB 없음), 간이세액표는 `TaxTable.php`, 배율·정산기간·보험 요율·최저임금·휴무일은 화면의 [급여 기준]에서 적용 시작일별로 바꿈(`Settings.php`). 직원은 따로 만들지 않고 `users` 에 급여 설정(`payroll_profiles`, 적용 시작일별)만 붙임. 확정하면 그 순간의 결과를 통째로 저장해 나중에 근태·급여가 바뀌어도 금액은 그대로이고 바뀐 날만 표시. 확정을 풀면 이전 것은 `payroll_slip_history` 에 남음. 권한 `payroll.manage`(기본 대표만), 본인 명세서 `/payroll/my` 는 직원 로그인만. 지급일은 정산기간과 따로 직원마다 정하고(`pay`, 비면 그 기준의 기본 지급일), 급여 계산은 급여 형태에 맞는 칸(월급·일급·시급)만 쓰며 연봉(`annual`)은 적어 두는 값. 주민등록번호·주소(`staff_private`, 092)는 `StaffPrivate.php` 가 암호문으로만 저장하고 키는 `app/config/private_key.php`(처음 저장할 때 자동 생성, 저장소·업로드 묶음 제외, 잃어버리면 복구 불가). 화면에는 뒷자리를 가리고 전체 보기는 이력에 남음. 계좌번호는 받지 않음 |
| 도급 관리 (인사관리) | 도급사마다 단가테이블(`outsource_rates`, 적용 시작월별: 공통 단가·보험 %·관리비·조장 수당 + 인원별 구분(조장/피커)과 다른 단가)을 두고, 달마다 근태로 공급가액을 계산해 확정(`Modules/Outsource`, `outsource.js`, 100). 식은 `Outsource/Calc.php`(DB 없음)이고 원 단위 반올림은 합계에서 한 번만. 도급사가 보낸 정산서 엑셀은 비교용으로 올리고, 단가테이블에 없는 사람만 파일의 단가로 넣음. 출퇴근 기록이 없는 달은 정산서의 시간으로 계산. 월 정산 표에서 [퇴사일](단가테이블의 `left_on`, 그날까지만 일할)과 [빼기](그 달만, `outsource_bills.edits.out`, 되돌리기)를 함. 이름을 누르면 날마다 기록이 나오고 급여처럼 고칠 수 있음(`day-form.js`, `Attendance/Fixes.php`. 직원 등록이 없는 사람은 `attendance_fixes.worker_key`, 129). 평일 5일 넘게 이어 기록이 없으면 "퇴사?"로 물음. 끝나지 않은 달의 금액은 월말 예상이고 오늘까지(`now`)를 따로 보임. 권한은 급여와 같은 `payroll.manage` |
| 임시직 관리 (인사관리) | 센터마다 매출 발생 여부·고객사·하루 청구 단가와 지급 단가(인건비+식대)를 적용 시작월별로 설정(`labor_rules`)하고, 그날 출근을 찍은 센터의 단가로 월 매출·매입·손익을 계산해 확정(`labor_months`, 101, `Outsource/LaborController.php`, `LaborCalc.php`, `labor.js`). 임시직 = 출퇴근 설문의 소속이 없는 사람 중 직원 등록·도급 단가테이블에 없는 사람, 화면에서 이름별로 넣고 뺄 수 있음. 지급은 주급(월~토를 토요일에, 일요일은 다음 토요일, `labor_weeks`, 102)이라 주마다 센터·인력업체별로 지급액·증빙 유무·미지급을 적음. 센터를 적지 않은 지급은 그 업체의 센터별 남은 금액에 차례로 나눔(`LaborCalc::settle`). 고객사는 거래처 관리의 고객사(`customer_id`). 한 센터에 보낸 곳(거래처 구분 인력업체)마다 단가 줄을 둘 수 있고, 보낸 곳이 둘 이상이면 사람별 보낸 곳을 `labor_people`(103)에 기억. 정하지 않은 사람은 "보낸 곳 필요"로 나오고 월 확정을 막음. 권한 `payroll.manage`. 직급 임시직·급여의 임시직(3.3%)과는 별개 |
| 비품관리 | 구글 시트 "비품 구매 요청 리스트"를 옮긴 것(`Modules/Supply`, `supplies.js`, `supply-stats.js`, 106). 한 줄이 요청 → 구매 입력 → 도착(또는 구매 안 함). 청구처가 비면 당사 부담, 고객사를 고르면 고객사 청구분. 품목·센터·쇼핑몰은 `supply_options`에서 고르고 이름을 바꾸면 지난 줄도 바뀜(삭제는 목록에서만, 지난 줄은 그대로). 현황은 센터·청구처·품목 × 달 비용·수량과 리드타임(`Lead.php`). 권한 `supply.request`(요청·도착 확인, 금액 안 보임), `supply.manage`(구매 입력·비용), `supply.login`(쇼핑몰 아이디·패스워드 보기). 쇼핑몰마다 주소·아이디·패스워드(110, 패스워드는 `private_key.php`로 암호화)를 두고, 상품 주소를 비우면 고른 쇼핑몰 주소가 들어감. 신청자는 로그인한 사람 |
| 기준정보 | 거래처 관리: 고객사·운영사·협력사 통합(구분 여러 개 가능, [복사]로 같은 회사를 약칭만 다르게 등록해 따로 정산 — 약칭은 내부 구분용이고 견적서·정산서·메일·파일 이름·카톡 문구·외부 계정에는 상호명, 담당자 여러 명·이메일·카톡 수신 여부, 거래상태 거래중/보류/거래종료). 청구처는 거래처 중에서 선택(운영사·협력사도 가능), 차량은 협력사 아래. 센터(우리 센터·고객사 물류센터·DC 등 상차지·하차지, 고객사별 지정 가능) |
| 메일 서명 | 견적서·정산서·비품 메일(.eml)의 본문 아래에 천일택배 / BP프렌즈 서명 가운데 하나를 넣음(`signature.js`, 늘 BP프렌즈가 먼저 골라짐). 이름·휴대폰·직급은 `users`(대표 계정의 직함은 명함처럼 BP프렌즈 "수석 매니저", 천일택배는 적은 값이 없으면 "부장 / 팀장"), 메일 주소(127)는 직원 등록(정규직만: 급여 설정의 구분, 없으면 매니저 이상)에서, 천일택배 직책은 메일 창의 [내 서명 정보]에서 적음(`Core/MailProfile.php`). 부서(BP프렌즈 "운영본부", 천일택배 "특송사업부 / 특화사업팀")와 전화·주소는 고정. BP프렌즈 메일은 도메인이 `@bpfriends.co.kr` 고정이라 앞부분만 적고, 매니저 이상이 되어 비밀번호를 새로 정하는 화면(`account.js` mustChangeView)에서 반드시 받음. 아웃룩에서 깨지지 않게 표로 만들고 로고(`assets/img/sign`)는 메일 안에 넣음. 글로 쓰는 서명과 넣지 않는 선택은 없앰(12-26 사용자). 전에 저장한 글은 `mail_signatures`에 남아 있고 쓰지 않음 |
| 권한 관리 | 대표/수석매니저/선임매니저/매니저/임시직 + 외부 협력사·고객사. 외부 사용자는 자기 회사 배차만, 금액도 자기 몫만 보임 |

모든 등록·수정·삭제는 `audit_logs` 에 누가 언제 무엇을 바꿨는지 남고, 배차 상세의 "변경 이력"에서 볼 수 있습니다.

## 폴더 구조

```
app/                    ← 웹에서 직접 열리지 않는 서버 코드 (카페24: erp/app, .htaccess 로 차단)
  bootstrap.php
  config/config.sample.php   → config.php 로 복사해 DB 정보 입력 (저장소에 올리지 않음)
  config/permissions.php     역할별 권한표
  src/Core/                  DB, 라우터, 인증, 감사로그, 주소 해석(Region), 문자 발송
  src/Modules/Core/          로그인·사용자·센터
  src/Modules/Transport/     수송관리 (배차·단가·정산·첨부·메시지·협력사 링크)
database/migrations/    ← 번호 순서대로 실행되는 SQL (카페24: erp/app/database)
www/                    ← 웹 공개 폴더 (카페24: erp/)
  index.html, assets/        PC 웹 화면
  p/                         협력사 입력 페이지 (로그인 없음)
  api/index.php              API 입구 (/api/...)
  setup.php                  첫 설치·DB 갱신용 (설치 키 필요)
storage/                ← 업로드 사진 저장 (카페24: erp/storage, .htaccess 로 차단)
tools/                  ← 로컬 개발용 스크립트
tests/                  ← php tests/ChargeCalculatorTest.php, php tests/RegionTest.php, php tests/PasswordTest.php
```

새 모듈은 `app/src/Modules/<모듈>/routes.php` 와 `database/migrations/00N_<모듈>.sql` 을 추가하고 `www/api/index.php` 의 모듈 목록에 한 줄 넣으면 됩니다.

## 카페24 배포 (/erp/ 분리 설치)

카페24에는 기존 "BP프렌즈 물류 운영 시스템"이 같은 계정·같은 DB로 운영 중이므로, 겹치지 않게 분리해 설치합니다.
FTP 접속 첫 폴더가 웹 루트라 웹 밖 폴더를 쓸 수 없어서, 모두 웹 루트의 `erp/` 안에 두고 비공개 폴더는 `.htaccess` 로 막습니다.

| 저장소 | 서버 위치 (FTP 첫 폴더 기준) | 비고 |
|---|---|---|
| `www/` 안의 내용 | `erp/` | 주소 https://bpfriends.mycafe24.com/erp/ |
| `app/` + `database/` | `erp/app/` (`erp/app/database/migrations`) | `app/.htaccess` 로 웹 접근 차단(403) |
| `storage/` | `erp/storage/` | `storage/.htaccess` 로 차단, 권한 707 |

- 서버 `config.php`: `table_prefix` `'erp_'`, `storage_path` `__DIR__ . '/../../storage'`, `base_url` `https://bpfriends.mycafe24.com/erp`. DB는 기존 프로그램과 같은 DB·계정 (DB 비밀번호는 바꾸지 말 것)
- 테이블은 모두 `erp_` 접두어로 만들어져 기존 프로그램 테이블과 섞이지 않습니다. 코드에는 접두어 없이 쓰면 `Db` 가 자동으로 붙이며, 테이블 목록은 migrations 의 `CREATE TABLE` 에서 읽으므로 새 테이블도 따로 등록할 필요가 없습니다.
- 첫 설치인데 같은 이름(`erp_…`)의 테이블이 이미 있으면 설치가 중단됩니다.
- 서버 PHP 8.4 (8.0 이상 필요). FTP는 국내 접속만 허용이라 업데이트도 국내 PC에서 올립니다.

1. 위 표대로 업로드. `erp/app/config/config.sample.php` → `config.php` 로 복사해 DB 정보 입력 (위 값 확인)
2. `erp/app/config/setup.key` 파일에 임시 설치 키 한 줄을 적어 올림
3. `https://bpfriends.mycafe24.com/erp/setup.php` → 설치 키 + 첫 대표 계정 → 실행. 끝나면 setup.key 가 자동으로 지워집니다 (화면에 PHP 버전·업로드 폴더 쓰기 가능 여부도 표시)
4. `https://bpfriends.mycafe24.com/erp/app/` 와 `/erp/storage/` 가 403 인지 확인
5. 업데이트: `config.php` 는 덮어쓰지 말고 파일만 올린 뒤, setup.key 를 다시 올리고 3번(대표 계정 칸은 비움)
6. 대표 비밀번호를 잊었을 때: setup.key 를 올리고 setup.php 의 "대표 비밀번호 재설정" 칸 사용
7. 화면(`www/assets/js`, `app.css`)을 바꾸면 커밋하기 전에 `node tools/build.mjs 새번호` 를 실행합니다. 서버가 쓰는 것은 묶은 파일 `www/assets/dist/app.js` 이고, `index.html` 의 `?v=번호&h=내용표시` 도 함께 바뀝니다. 올릴 것은 `assets/dist/app.js`(와 바뀐 css)와 맨 마지막의 `index.html` 이며 `assets/js` 는 올리지 않아도 됩니다. `node tests/build.test.mjs` 가 빠뜨린 것을 알려 줍니다

### 선택 설정
- **카카오 공유하기**: [developers.kakao.com](https://developers.kakao.com) 에서 앱 생성 → JavaScript 키를 `kakao_js_key` 에, 플랫폼 Web 도메인에 사이트 주소 등록. 없으면 휴대폰에서는 공유 창, PC에서는 복사 후 붙여넣기로 동작합니다.
- **문자 자동 발송**: `sms.driver` 를 `aligo` 로 하고 키·아이디·사전 등록된 발신번호 입력. 없으면 휴대폰 문자앱이 열립니다.
- **주소 검색**: 카카오(다음) 우편번호 서비스 사용, 키 불필요.

## 로컬 개발

```bash
cp app/config/config.sample.php app/config/config.php   # DB 정보 입력
php tools/migrate.php admin ceo 비밀번호 대표이름
php tools/seed_demo.php                                  # 예시 데이터 (선택)
php -S localhost:8080 -t www tools/dev-router.php
```
