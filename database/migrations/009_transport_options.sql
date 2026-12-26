-- 배차에서 고르는 기준정보: 톤수(ton), 수작업 여부(handling). 화면 [톤수·수작업 기준] 에서 추가·수정
-- 톤수는 기존 vehicle_type 칸에 이름으로 저장 (운송 단가표의 톤수와 같은 글자여야 단가가 맞음)
-- 중량·CBM 은 화면에서 뺐고, 적혀 있던 값은 지우지 않고 그대로 둠

CREATE TABLE IF NOT EXISTS transport_options (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(20) NOT NULL COMMENT 'ton 톤수 / handling 수작업 여부',
  name VARCHAR(30) NOT NULL,
  sort SMALLINT NOT NULL DEFAULT 0 COMMENT '작은 숫자가 먼저',
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL,
  UNIQUE KEY uq_transport_options (kind, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO transport_options (kind, name, sort) VALUES
  ('ton', '1톤', 10), ('ton', '2.5톤', 20), ('ton', '3.5톤', 30), ('ton', '5톤 카고', 40), ('ton', '5톤 윙', 50),
  ('ton', '11톤 카고', 60), ('ton', '11톤 윙', 70), ('ton', '18톤 윙', 80), ('ton', '25톤 윙', 90), ('ton', '냉장·냉동', 100),
  ('handling', '수작업 없음', 10), ('handling', '수작업 있음', 20);

-- 이미 쓰고 있는 이름도 목록에 넣음
INSERT IGNORE INTO transport_options (kind, name, sort)
  SELECT DISTINCT 'ton', vehicle_type, 200 FROM transport_rates WHERE COALESCE(vehicle_type, '') <> '';
INSERT IGNORE INTO transport_options (kind, name, sort)
  SELECT DISTINCT 'ton', vehicle_type, 200 FROM vehicles WHERE COALESCE(vehicle_type, '') <> '';

ALTER TABLE dispatches
  ADD COLUMN handling VARCHAR(30) NULL COMMENT '수작업 여부' AFTER vehicle_type;
