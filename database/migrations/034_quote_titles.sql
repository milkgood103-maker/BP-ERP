-- 견적 제목은 목록에서 고름 (12-22 사용자). 처음 고를 제목 5개를 넣어 둠 (이미 있으면 건너뜀)
INSERT INTO quote_presets (kind, data, sort)
SELECT 'title', t.data, t.sort FROM (
  SELECT '{"text":"설치 배송 및 물류 대행 운영 견적"}' AS data, 1 AS sort
  UNION ALL SELECT '{"text":"보관 및 입출고 운영 견적"}', 2
  UNION ALL SELECT '{"text":"센터간 수송 업무 운영 견적"}', 3
  UNION ALL SELECT '{"text":"품질 관리 및 AS 운영 서비스 견적"}', 4
  UNION ALL SELECT '{"text":"택배 발송 대행 서비스 운영 견적"}', 5
) t
WHERE NOT EXISTS (SELECT 1 FROM quote_presets p WHERE p.kind = 'title' AND BINARY p.data = BINARY t.data);
