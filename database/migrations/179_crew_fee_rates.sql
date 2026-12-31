-- 설치팀 하불 수수료율 (12-31 사용자): 고객사(계약)마다, 권역별로. 지급단가 = 설치팀 단가 − 단가 × 수수료율. NULL·빈칸 = 정하지 않음(0% 아님)
ALTER TABLE contract_sections ADD COLUMN crew_rates VARCHAR(200) NULL COMMENT '설치비: 설치팀 수수료율 % JSON {metro, local, jeju}';
-- 월 정산의 설치비·수수료를 고객사·권역으로 나눠 적은 내역. NULL = 직접 입력. 저장한 때의 요율과 금액이라 계약을 고쳐도 안 바뀜
ALTER TABLE crew_settlements ADD COLUMN fee_lines MEDIUMTEXT NULL COMMENT '[{contract_id, customer, region, amount, rate, fee}]';
