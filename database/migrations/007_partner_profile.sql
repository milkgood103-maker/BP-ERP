-- 거래처 사업자 정보: 약칭, 대표자명, 업태, 종목
-- 주 이용 센터(customers.center_id)는 화면에서 뺐고, 적혀 있던 값은 지우지 않고 그대로 둠

ALTER TABLE partners
  ADD COLUMN short_name VARCHAR(50) NULL COMMENT '약칭' AFTER name,
  ADD COLUMN ceo_name VARCHAR(50) NULL COMMENT '대표자명' AFTER biz_no,
  ADD COLUMN biz_type VARCHAR(100) NULL COMMENT '업태' AFTER ceo_name,
  ADD COLUMN biz_item VARCHAR(100) NULL COMMENT '종목' AFTER biz_type;
