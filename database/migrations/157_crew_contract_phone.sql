-- 전자계약 본인 확인을 계좌 뒤 4자리 대신 휴대폰 뒤 4자리로 (12-30 사용자)
ALTER TABLE crew_contracts ADD COLUMN phone_tail CHAR(4) NULL COMMENT '서명할 사람 휴대폰 뒤 4자리, 본인 확인용' AFTER birth_on;
