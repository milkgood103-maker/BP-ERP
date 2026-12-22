-- 견적 표 머리글 이름 바꾸기 (12-22 사용자): 견적마다 저장. 앞으로 쓸 기본 이름은 quote_presets kind 'header'
ALTER TABLE quotes ADD COLUMN labels TEXT NULL COMMENT '바꾼 머리글 JSON {항목: {칸: 이름}}' AFTER remarks;
