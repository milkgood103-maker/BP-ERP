-- 배차 목적: 기준정보(transport_options, kind = purpose)에서 고른 이름을 배차에 저장 (내부용)

INSERT IGNORE INTO transport_options (kind, name, sort) VALUES
  ('purpose', '고객사 요청', 10), ('purpose', '지방간선', 20), ('purpose', '쿠팡센터', 30);

ALTER TABLE dispatches
  ADD COLUMN purpose VARCHAR(30) NULL COMMENT '배차 목적 (내부용)' AFTER customer_id;
