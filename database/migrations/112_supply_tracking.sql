-- 비품 배송 조회와 도착 등록 (12-24 사용자). 택배사·운송장번호, 스마트택배 조회 결과, 받은 수량, 도착 사진(한 건에 4장)
ALTER TABLE supply_requests
  ADD COLUMN order_no VARCHAR(50) NULL COMMENT '쇼핑몰 주문번호',
  ADD COLUMN carrier VARCHAR(20) NULL COMMENT 'Tracking::CARRIERS 의 키',
  ADD COLUMN tracking_no VARCHAR(40) NULL,
  ADD COLUMN track_level TINYINT UNSIGNED NULL COMMENT '0 정보 없음 / 1 준비 / 2 집화 / 3 배송 중 / 4 지점 도착 / 5 배송 출발 / 6 배달 완료. 비면 조회 전',
  ADD COLUMN track_text VARCHAR(200) NULL COMMENT '마지막 진행 상태와 위치',
  ADD COLUMN track_on DATETIME NULL COMMENT '택배사가 적은 마지막 진행 시각',
  ADD COLUMN track_log TEXT NULL COMMENT '진행 내역 JSON. 기사 이름·전화번호는 저장하지 않음',
  ADD COLUMN track_at DATETIME NULL COMMENT '마지막으로 조회한 시각',
  ADD COLUMN arrived_qty INT UNSIGNED NULL COMMENT '받은 수량. 구매 수량과 다르면 화면에 표시',
  ADD COLUMN arrived_by VARCHAR(50) NULL COMMENT '도착을 등록한 사람',
  ADD COLUMN arrive_note VARCHAR(500) NULL;

CREATE TABLE IF NOT EXISTS supply_photos (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  request_id INT UNSIGNED NOT NULL,
  stored_name VARCHAR(100) NOT NULL,
  mime VARCHAR(50) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  uploaded_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_supply_photo (request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 배송 조회 서비스 설정 한 줄(id = 1)
CREATE TABLE IF NOT EXISTS supply_tracker (
  id TINYINT UNSIGNED PRIMARY KEY,
  api_key VARCHAR(1000) NULL COMMENT '암호문',
  used_total INT UNSIGNED NULL COMMENT '이용권 전체 건수 (스마트택배가 알려 준 값)',
  used_left INT UNSIGNED NULL,
  used_end VARCHAR(30) NULL COMMENT '이용권 끝나는 때',
  used_at DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
