-- 추가 정산의 하불 구조 (2027-01-02 사용자 "기타정산의 경우 계약구조가 매번 바뀔수가 있으니 하불 구조를 선택할 수 있게"):
-- 한 건을 계약사·1~5차로 나눈 줄들은 chain_id 가 같음(첫 줄의 id). 한 단계뿐인 줄과 예전 줄은 비어 있음.
-- 나머지는 정산서의 "기타정산" 시트에 나가는 칸 (사용자 "기타 정산도 정산시트가 나오게")
ALTER TABLE settlement_extras
  ADD COLUMN chain_id INT UNSIGNED NULL COMMENT '하불 구조가 있는 건의 첫 줄 id' AFTER party_role,
  ADD COLUMN tier TINYINT UNSIGNED NULL COMMENT '0 계약사, 1~5차 협력사. 비우면 단계를 정하지 않음' AFTER chain_id,
  ADD COLUMN item_date DATE NULL COMMENT '등록일' AFTER item,
  ADD COLUMN recipient VARCHAR(100) NULL COMMENT '고객명' AFTER item_date,
  ADD COLUMN goods VARCHAR(200) NULL COMMENT '품목명' AFTER recipient,
  ADD COLUMN remark VARCHAR(200) NULL COMMENT '특이사항. 정산서에 나감' AFTER goods,
  ADD KEY ix_extra_chain (chain_id);
