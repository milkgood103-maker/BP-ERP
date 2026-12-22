-- 톤수별 차량 길이, 파렛트 유형(한국파렛트풀 규격), 톤수 × 파렛트 유형별 적재 개수 (배차 화면 참고용)

ALTER TABLE transport_options
  ADD COLUMN length_m DECIMAL(4,2) NULL COMMENT '톤수: 적재함 길이(m)' AFTER name,
  ADD COLUMN length_mm SMALLINT UNSIGNED NULL COMMENT '파렛트 유형: 가로(mm)' AFTER length_m,
  ADD COLUMN width_mm SMALLINT UNSIGNED NULL COMMENT '파렛트 유형: 세로(mm)' AFTER length_mm;

CREATE TABLE IF NOT EXISTS transport_loads (
  ton_id INT UNSIGNED NOT NULL,
  pallet_id INT UNSIGNED NOT NULL,
  qty SMALLINT UNSIGNED NOT NULL COMMENT '적재 개수',
  PRIMARY KEY (ton_id, pallet_id),
  KEY idx_loads_pallet (pallet_id),
  CONSTRAINT fk_loads_ton FOREIGN KEY (ton_id) REFERENCES transport_options(id) ON DELETE CASCADE,
  CONSTRAINT fk_loads_pallet FOREIGN KEY (pallet_id) REFERENCES transport_options(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 규격 출처: https://kpp.logisall.com/en/sub/business/list.asp (2026-12-19 확인)
-- 특정 업종용은 사용 안 함으로 넣어 두고, 필요하면 화면에서 켬
INSERT IGNORE INTO transport_options (kind, name, length_mm, width_mm, sort, active) VALUES
  ('pallet', 'N11', 1100, 1100, 10, 1), ('pallet', 'N12', 1200, 1000, 20, 1), ('pallet', 'N15', 1460, 1130, 30, 1),
  ('pallet', 'P11', 1100, 1100, 40, 1), ('pallet', 'P13', 1300, 1100, 50, 1), ('pallet', 'P14', 1350, 1100, 60, 1),
  ('pallet', 'WT11', 1100, 1100, 70, 0), ('pallet', 'WT12', 1200, 1000, 80, 0), ('pallet', 'WT13', 1300, 1100, 90, 0),
  ('pallet', 'L14', 1437, 1127, 100, 0), ('pallet', 'EL14', 1440, 1130, 110, 0), ('pallet', 'EL15', 1500, 1500, 120, 0),
  ('pallet', 'EL18', 1800, 1600, 130, 0), ('pallet', 'EL20', 1960, 1960, 140, 0), ('pallet', 'PA11', 1100, 800, 150, 0),
  ('pallet', 'PA12', 1285, 955, 160, 0), ('pallet', 'W09', 1100, 900, 170, 0), ('pallet', 'C95', 950, 950, 180, 0),
  ('pallet', 'C11', 1100, 1100, 190, 0);

ALTER TABLE dispatches
  ADD COLUMN pallet_type VARCHAR(30) NULL COMMENT '파렛트 유형' AFTER vehicle_type;
