# BP프렌즈 통합 운영 시스템 (bp-erp)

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
| 수송 정산 | 월별 고객사 정산(매출, 합적 분할분 반영)·수송사 정산(매입, 인수증 확인), 거래처별 확정, 월 마감(마감 후 수정 잠금), 엑셀(CSV) 내보내기 |
| 기준정보 | 고객사·청구처(고객사 1곳에 청구처 여러 곳, 고객사 등록 때 청구처 같이 등록), 협력사·차량, 센터·자주 쓰는 장소 |
| 권한 관리 | 대표/수석매니저/선임매니저/매니저/임시직 + 외부 협력사·고객사. 외부 사용자는 자기 회사 배차만, 금액도 자기 몫만 보임 |

모든 등록·수정·삭제는 `audit_logs` 에 누가 언제 무엇을 바꿨는지 남고, 배차 상세의 "변경 이력"에서 볼 수 있습니다.

## 폴더 구조

```
app/                    ← 웹에서 직접 열리지 않는 서버 코드 (카페24: ~/app)
  bootstrap.php
  config/config.sample.php   → config.php 로 복사해 DB 정보 입력 (저장소에 올리지 않음)
  config/permissions.php     역할별 권한표
  src/Core/                  DB, 라우터, 인증, 감사로그, 주소 해석(Region), 문자 발송
  src/Modules/Core/          로그인·사용자·센터
  src/Modules/Transport/     수송관리 (배차·단가·정산·첨부·메시지·협력사 링크)
database/migrations/    ← 번호 순서대로 실행되는 SQL
www/                    ← 웹 공개 폴더 (카페24: ~/www)
  index.html, assets/        PC 웹 화면
  p/                         협력사 입력 페이지 (로그인 없음)
  api/index.php              API 입구 (/api/...)
  setup.php                  첫 설치·DB 갱신용 (설치 키 필요)
storage/                ← 업로드 사진 저장 (카페24: ~/storage, 웹 비공개)
tools/                  ← 로컬 개발용 스크립트
tests/                  ← php tests/ChargeCalculatorTest.php, php tests/RegionTest.php
```

새 모듈은 `app/src/Modules/<모듈>/routes.php` 와 `database/migrations/00N_<모듈>.sql` 을 추가하고 `www/api/index.php` 의 모듈 목록에 한 줄 넣으면 됩니다.

## 카페24 배포

1. 카페24 관리에서 **PHP 8.x** 선택, MySQL(MariaDB) DB 생성 확인 (DB 이름·아이디는 보통 FTP 아이디와 같음)
2. FTP로 올리기: `www/` 안의 내용 → `~/www/`, `app/` → `~/app/`, `database/` → `~/app/database/`, 빈 `~/storage/` 폴더 생성
3. `~/app/config/config.sample.php` 를 `config.php` 로 복사하고 DB 정보, `base_url`(https://bpfriends.mycafe24.com), 임시 `setup_key` 입력
4. 브라우저에서 `https://bpfriends.mycafe24.com/setup.php` → 설치 키 + 첫 대표 계정 입력 → 실행
5. `config.php` 의 `setup_key` 를 `''` 로 되돌리기
6. 업데이트 때는 파일을 덮어쓰고 4번(대표 계정 칸은 비움)만 다시 실행하면 새 DB 변경분만 적용됩니다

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
