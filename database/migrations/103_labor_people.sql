-- 임시직을 보낸 곳 (12-23 사용자: 한 센터에 두 곳일 수 있고 단가가 다름). 한 번 고르면 기억하고, 바뀌면 바뀐 날부터
CREATE TABLE IF NOT EXISTS labor_people (
  worker_key VARCHAR(80) NOT NULL COMMENT '근태의 이름 키',
  from_on DATE NOT NULL COMMENT '이 날부터 적용. 처음 정한 것은 2000-01-01',
  supplier_id INT UNSIGNED NOT NULL COMMENT '인력을 보낸 곳 (partners.id)',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (worker_key, from_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
