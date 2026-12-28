-- 직원 급여 받을 계좌 (12-28 사용자). 주민등록번호와 같이 암호문만 저장함
ALTER TABLE staff_private
  ADD COLUMN bank TEXT NULL COMMENT '은행 (AES-256-GCM)' AFTER address,
  ADD COLUMN account TEXT NULL COMMENT '계좌번호 (AES-256-GCM)' AFTER bank,
  ADD COLUMN holder TEXT NULL COMMENT '예금주 (AES-256-GCM)' AFTER account;
