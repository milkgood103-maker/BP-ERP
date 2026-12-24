-- 비품 신청 승인 요청 메일 (12-24 사용자, 아웃룩으로 보냄). ERP 는 메일 파일만 만들므로 mail_at 은 보낸 때가 아니라 만든 때
ALTER TABLE supply_requests
  ADD COLUMN mail_at DATETIME NULL COMMENT '승인 요청 메일을 만든 때',
  ADD COLUMN mail_by VARCHAR(50) NULL;

-- 승인 요청 메일 설정 한 줄(id = 1)
CREATE TABLE IF NOT EXISTS supply_mail (
  id TINYINT UNSIGNED PRIMARY KEY,
  mail_to VARCHAR(1000) NOT NULL COMMENT '기본 받는 사람. 쉼표로 여러 명'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 처음 값 (12-24 사용자: 두 주소 모두 받는 사람). 바꾸는 것은 승인 요청 메일 창에서
INSERT IGNORE INTO supply_mail (id, mail_to) VALUES (1, 'milkgood104@bpfriends.co.kr, tax1@bpfriends.co.kr');
