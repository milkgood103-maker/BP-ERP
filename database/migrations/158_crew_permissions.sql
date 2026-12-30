-- 설치팀 권한을 현황·등록·계좌·정산으로 나눔 (12-30 사용자). 전에 crew.manage 를 켜 둔 직급·직원만 여섯 가지를 모두 이어받고, 나머지는 권한 관리에서 직접 켬
UPDATE permission_overrides SET permissions = REPLACE(permissions, '"crew.manage"', '"crew.view","crew.edit","crew.account","crew.settle.view","crew.settle.edit","crew.settle.confirm"') WHERE permissions LIKE '%"crew.manage"%';
