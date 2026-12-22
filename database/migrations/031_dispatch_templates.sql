-- 자주쓰는 배차 (12-22 사용자): 배차 등록 때 불러오는 구간·고객사·톤수 등. 운임·날짜·기사는 담지 않음
CREATE TABLE IF NOT EXISTS dispatch_templates (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  customer_id INT UNSIGNED NULL,
  data TEXT NOT NULL COMMENT '배차 입력값 JSON',
  use_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL,
  KEY idx_tpl_customer (customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
