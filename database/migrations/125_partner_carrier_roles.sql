-- 협력사 종류 (12-26 사용자: 고객사 → 운영사 → 협력사, 협력사는 수송·택배·설치·운영·보관·인력·기타). 여러 개 가능, 쉼표로. NULL = 미분류
ALTER TABLE partners ADD COLUMN carrier_roles VARCHAR(100) NULL COMMENT '협력사 종류 (haul,parcel,install,operate,storage,labor,etc 쉼표). NULL = 미분류' AFTER is_labor;
