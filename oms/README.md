# BP프렌즈 OMS

고객사 주문, 운송장, 재고를 다루는 사이트. ERP와 별도로 설치하고 로그인도 따로 씁니다. 정산 단가와 계산은 ERP가 맡습니다.

## 지금 되는 것 (1차)

- 기준 정보: 고객 관리, 센터 관리, 사용자 관리, 품목 관리(엑셀 일괄 등록, 바코드 라벨, 조립 매뉴얼)
- 입고 관리: 입고 등록 → 입고 확정(이때 재고 반영) → 입고 현황(제품·파레트 라벨, 입고 지시서)
- 재고 관리: 재고 현황과 입출고 내역

아직 없는 것: 패키지 구성, 로케이션, 권역, 주문, 운송장, 출고, 배송 추적, ERP 정산 연결

## 규칙

- 재고 수량은 `Modules/Stock/Ledger.php` 로만 바꾸고, 바뀔 때마다 `stock_moves` 에 기록합니다.
- 확정한 입고는 확정을 취소해야 고칠 수 있습니다. 이미 나간 수량이 있으면 취소되지 않습니다.
- 센터장과 매니저는 모든 센터, OP와 현장운영은 자기 센터만 봅니다. 권한 목록은 `Core/Auth.php` 에 있습니다.
- 테이블 접두어(`oms_`)는 `Db::prefix` 가 붙입니다. SQL 별칭을 테이블 이름과 같게 짓지 마세요.
- 카페24는 요청 하나가 128KB를 넘으면 막습니다. 큰 요청과 파일은 `core.js` 가 90KB씩 나눠 보냅니다.
- 실제 고객 자료는 저장소와 시험에 넣지 않습니다.

## 로컬에서 실행

```
cp oms/app/config/config.sample.php oms/app/config/config.php   # DB 정보 입력
php oms/tools/migrate.php admin 아이디 비밀번호 이름
cd oms && php -S localhost:8080 -t www tools/dev-router.php
```

시험: 빈 DB(이름이 `_test` 로 끝나야 함)를 만들고 `OMS_TEST_DB=oms_test php oms/tests/ApiTest.php`

## 카페24에 올리기

`sh oms/tools/deploy/build.sh 결과폴더` 로 묶음을 만들어 PC의 한 폴더에 두고 `oms.cmd` 를 실행합니다(FTP는 국내 접속만 됨). 웹 루트의 `oms/` 폴더에만 올리고, 업데이트도 같은 방법입니다. DB 접속 정보는 서버에 있는 ERP 설정(`erp/app/config/config.php`)을 읽어 씁니다.
