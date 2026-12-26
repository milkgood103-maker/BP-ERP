-- 임시직 주급 지급 (12-23 사용자: 월~토를 계산해 그 주 토요일에 지급). 월 손익은 labor_months, 지급은 주마다
CREATE TABLE IF NOT EXISTS labor_weeks (
  due DATE PRIMARY KEY COMMENT '지급 예정일(토요일). 앞 일요일부터 이 날까지 일한 것',
  pays MEDIUMTEXT NULL COMMENT '실제 지급 내역과 증빙 유무 (JSON)',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- 거래처 구분 '인력업체': 임시직을 보내는 곳. 협력사(수송사)와 섞이면 배차·수송 단가의 선택 목록에 나오므로 따로 둠
ALTER TABLE partners ADD COLUMN is_labor TINYINT(1) NOT NULL DEFAULT 0 COMMENT '구분: 인력업체 (임시직 관리)' AFTER is_carrier;
