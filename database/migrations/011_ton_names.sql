-- 톤수에서 윙·카고 구분을 뺌: "5톤 윙", "5톤 카고" → "5톤". 냉장·냉동도 목록에서 뺌
-- 지난 배차에 적힌 톤수는 그대로 둠

-- 새 이름(윙·카고를 뺀 이름)과 그 순서
CREATE TEMPORARY TABLE tmp_ton AS
  SELECT TRIM(REPLACE(REPLACE(REPLACE(name, '윙바디', ''), '윙', ''), '카고', '')) AS name, MIN(sort) AS sort
  FROM transport_options
  WHERE kind = 'ton' AND active = 1 AND (name LIKE '%윙%' OR name LIKE '%카고%') AND TRIM(REPLACE(REPLACE(REPLACE(name, '윙바디', ''), '윙', ''), '카고', '')) LIKE '%톤'
  GROUP BY TRIM(REPLACE(REPLACE(REPLACE(name, '윙바디', ''), '윙', ''), '카고', ''));

INSERT IGNORE INTO transport_options (kind, name, sort) SELECT 'ton', name, sort FROM tmp_ton;
-- 같은 이름이 이미 있었으면(예: 단가표에서 들어온 "5톤", 사용 안 함 포함) 사용으로 바꾸고 순서를 앞으로
UPDATE transport_options o JOIN tmp_ton t ON t.name = o.name SET o.active = 1, o.sort = LEAST(o.sort, t.sort) WHERE o.kind = 'ton';
DROP TEMPORARY TABLE tmp_ton;

-- 단가는 지우지 않고 톤수만 바꿈. 원래 톤수는 메모에 남김 (memo 를 먼저 적어야 바꾸기 전 이름이 들어감)
UPDATE transport_rates
  SET memo = LEFT(CONCAT_WS(' · ', NULLIF(memo, ''), CONCAT('이전 톤수: ', vehicle_type)), 255),
      vehicle_type = TRIM(REPLACE(REPLACE(REPLACE(vehicle_type, '윙바디', ''), '윙', ''), '카고', ''))
  WHERE (vehicle_type LIKE '%윙%' OR vehicle_type LIKE '%카고%') AND TRIM(REPLACE(REPLACE(REPLACE(vehicle_type, '윙바디', ''), '윙', ''), '카고', '')) LIKE '%톤';

UPDATE vehicles SET vehicle_type = TRIM(REPLACE(REPLACE(REPLACE(vehicle_type, '윙바디', ''), '윙', ''), '카고', ''))
  WHERE (vehicle_type LIKE '%윙%' OR vehicle_type LIKE '%카고%') AND TRIM(REPLACE(REPLACE(REPLACE(vehicle_type, '윙바디', ''), '윙', ''), '카고', '')) LIKE '%톤';

DELETE FROM transport_options
  WHERE kind = 'ton' AND (name LIKE '%윙%' OR name LIKE '%카고%') AND TRIM(REPLACE(REPLACE(REPLACE(name, '윙바디', ''), '윙', ''), '카고', '')) LIKE '%톤';

-- 냉장·냉동도 고르는 목록에서 뺌. 이 이름으로 적힌 단가·차량은 어느 톤수인지 알 수 없어 그대로 둠
DELETE FROM transport_options
  WHERE kind = 'ton' AND (name LIKE '%냉장%' OR name LIKE '%냉동%') AND name NOT LIKE '%톤%';
