-- 입출고 관리 (12-29 사용자): 센터의 차량·컨테이너 단위 입고·출고 일정. 입고 현황은 구글 캘린더에서 받고 출고와 비용은 ERP 에서 적음
CREATE TABLE IF NOT EXISTS inouts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(3) NOT NULL COMMENT 'in 입고 / out 출고',
  work_date DATE NOT NULL,
  work_time CHAR(5) NULL COMMENT 'HH:MM, 비면 시간 미정',
  status VARCHAR(10) NOT NULL DEFAULT 'plan' COMMENT 'plan 예정 / done 완료 / cancel 취소',
  center VARCHAR(100) NULL,
  customer_name VARCHAR(100) NULL COMMENT '고객사 약칭. 거래처에 없는 이름도 씀',
  item VARCHAR(200) NULL COMMENT '품목·내용',
  unit VARCHAR(10) NULL COMMENT 'truck 차량 / container 컨테이너',
  spec VARCHAR(30) NULL COMMENT '차량 톤수 또는 컨테이너 피트',
  unit_qty SMALLINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '차량·컨테이너 대수',
  pallets SMALLINT UNSIGNED NULL,
  boxes INT UNSIGNED NULL,
  handling VARCHAR(10) NULL COMMENT 'lift 지게차(파레트) / hand 수작업',
  plate_no VARCHAR(30) NULL COMMENT '차량번호 또는 컨테이너 번호',
  bill_method VARCHAR(10) NULL COMMENT 'unit 대당 / pallet 파레트당 / box 박스당 / flat 건당 / month 월 계약에 포함 / none 청구 안 함. 비면 미정',
  unit_price DECIMAL(12,1) NULL COMMENT '부가세 뺀 단가. 금액은 저장하지 않고 볼 때 수량 x 단가',
  memo VARCHAR(500) NULL,
  source VARCHAR(191) NULL COMMENT '구글 캘린더 id. 비면 ERP 에서 등록',
  ext_key CHAR(40) NULL COMMENT '구글 일정 id. 같은 일정은 한 줄',
  g_title VARCHAR(300) NULL COMMENT '구글 일정 제목 그대로',
  g_note VARCHAR(500) NULL COMMENT '구글 일정의 설명·장소',
  g_data TEXT NULL COMMENT '제목에서 읽은 값(JSON). 지금 값이 이것과 다르면 사람이 고친 칸이라 덮지 않음',
  removed_at DATETIME NULL COMMENT '구글 캘린더에서 사라진 일정',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NULL,
  UNIQUE KEY uq_inout_ext (ext_key),
  KEY ix_inout_date (work_date, kind),
  KEY ix_inout_source (source, work_date),
  KEY ix_inout_customer (customer_name, work_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS inout_settings (
  name VARCHAR(40) NOT NULL PRIMARY KEY,
  value TEXT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- 직급 권한을 화면에서 바꿔 둔 경우에는 파일 기본값이 쓰이지 않으므로 저장된 목록에도 넣음 (수석·선임·매니저: 등록과 금액까지, 임시직: 보기만)
UPDATE permission_overrides SET permissions = CASE WHEN REPLACE(permissions, ' ', '') = '[]' THEN '["inout.view","inout.edit","inout.amount"]' ELSE CONCAT('["inout.view","inout.edit","inout.amount",', SUBSTRING(permissions, 2)) END
WHERE permissions LIKE '[%' AND permissions NOT LIKE '%"inout.%'
  AND ((scope = 'role' AND target IN ('lead', 'senior', 'manager')) OR (scope = 'user' AND target IN (SELECT CONVERT(id USING utf8mb4) COLLATE utf8mb4_unicode_ci FROM users WHERE role IN ('lead', 'senior', 'manager'))));
UPDATE permission_overrides SET permissions = CASE WHEN REPLACE(permissions, ' ', '') = '[]' THEN '["inout.view"]' ELSE CONCAT('["inout.view",', SUBSTRING(permissions, 2)) END
WHERE permissions LIKE '[%' AND permissions NOT LIKE '%"inout.%'
  AND ((scope = 'role' AND target = 'temp') OR (scope = 'user' AND target IN (SELECT CONVERT(id USING utf8mb4) COLLATE utf8mb4_unicode_ci FROM users WHERE role = 'temp')));
