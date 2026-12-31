-- 거래처 지급 계좌 (12-31 사용자). 급여·설치팀 계좌처럼 암호문만 저장. 직영설치팀(이었던 곳 포함)의 계좌는 여기가 아니라 crew_teams 한 곳에만 둠 (PartnerAccount.php)
CREATE TABLE IF NOT EXISTS partner_accounts (
  partner_id INT UNSIGNED NOT NULL PRIMARY KEY,
  bank TEXT NULL COMMENT '은행 (AES-256-GCM)',
  account TEXT NULL COMMENT '계좌번호 (AES-256-GCM)',
  holder TEXT NULL COMMENT '예금주 (AES-256-GCM)',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- 새 권한 master.account 는 기본이 대표·수석매니저. 수석의 권한을 화면에서 바꿔 둔 경우에는 파일 기본값이 쓰이지 않으므로 저장된 목록에도 넣음 (기준정보 등록·수정이 켜져 있을 때만)
UPDATE permission_overrides SET permissions = CONCAT('["master.account",', SUBSTRING(permissions, 2))
WHERE permissions LIKE '[%' AND permissions LIKE '%"master.edit"%' AND permissions NOT LIKE '%"master.account"%'
  AND ((scope = 'role' AND target = 'lead') OR (scope = 'user' AND target IN (SELECT CONVERT(id USING utf8mb4) COLLATE utf8mb4_unicode_ci FROM users WHERE role = 'lead')));
