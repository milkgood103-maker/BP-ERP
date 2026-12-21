-- 센터 상세 주소 (동·층·호수 등). 주소 검색으로 넣은 도로명 주소 뒤에 붙여 보여 줌. 거리 계산에는 주소만 씀

ALTER TABLE centers
  ADD COLUMN address_detail VARCHAR(100) NULL COMMENT '상세 주소' AFTER address;
