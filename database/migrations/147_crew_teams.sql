-- 설치팀의 계약일·지급 방식·지급일과 지급 계좌 (12-30 사용자). 계좌는 급여 계좌처럼 암호문만 저장. partners.bank_info 는 암호화되지 않고 거래처 조회 권한에 보여 쓰지 않음
CREATE TABLE IF NOT EXISTS crew_teams (
  partner_id INT UNSIGNED NOT NULL PRIMARY KEY,
  contract_on DATE NULL COMMENT '계약일',
  tax VARCHAR(10) NULL COMMENT '지급 방식: vat 사업자 / income 임시직 3.3% / none. NULL = 정하지 않음(지난 달과 같게)',
  pay_month TINYINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '지급일이 정산월의 몇 달 뒤인지 (0 그달, 1 다음 달)',
  pay_day TINYINT UNSIGNED NULL COMMENT '지급일 1~30, 31 = 말일. NULL = 정하지 않음',
  bank TEXT NULL COMMENT '은행 (AES-256-GCM)',
  account TEXT NULL COMMENT '계좌번호 (AES-256-GCM)',
  holder TEXT NULL COMMENT '예금주 (AES-256-GCM)',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE crew_settlements ADD COLUMN pay_on DATE NULL COMMENT '지급일. 처음에는 팀의 지급일 조건대로' AFTER memo;
