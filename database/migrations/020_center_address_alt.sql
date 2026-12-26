-- 센터 주소의 다른 표기 (12-21 사용자 요청): 도로명으로 적었으면 지번, 지번으로 적었으면 도로명.
-- 센터 조회·중복 주소 검사·배차 센터 찾기에서 어느 표기로 적어도 같은 곳으로 맞추기 위함. 저장할 때 지도 검색으로 채움
ALTER TABLE centers
  ADD COLUMN address_alt VARCHAR(255) NULL COMMENT '도로명↔지번 다른 표기' AFTER address_detail;
