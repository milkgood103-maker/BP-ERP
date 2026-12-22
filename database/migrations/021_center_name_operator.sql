-- 센터명이 같아도 운영사가 다르면 다른 센터 (12-21 사용자 요청). 이름 단독 유일 → 이름+운영사 유일
ALTER TABLE centers
  DROP INDEX uq_centers_name,
  ADD UNIQUE KEY uq_centers_name_operator (name, operator_id);
