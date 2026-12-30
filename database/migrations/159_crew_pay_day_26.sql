-- 설치팀 지급일 "다음 달 25일" → "다음 달 26일" (12-30 사용자, 계약서의 익월 26일과 같게). 다른 지급일 조건은 그대로
-- 이미 적힌 정산도 옮기되, 확정한 달과 지급 완료·급여에서 확정한 팀은 그대로 둠. 바꾼 팀은 이력에 남김
INSERT INTO audit_logs (module, entity, entity_id, action, detail)
SELECT 'crew', 'team', s.partner_id, 'update', CONCAT('{"setup":159,"ym":"', s.ym, '","pay_on":["', s.pay_on, '","', DATE_ADD(s.pay_on, INTERVAL 1 DAY), '"]}')
FROM crew_settlements s JOIN crew_teams t ON t.partner_id = s.partner_id
LEFT JOIN crew_months m ON m.ym = s.ym LEFT JOIN crew_payrolls p ON p.ym = s.ym AND p.partner_id = s.partner_id
WHERE t.pay_month = 1 AND t.pay_day = 25 AND s.pay_on = DATE_ADD(CONCAT(s.ym, '-25'), INTERVAL 1 MONTH) AND s.paid_on IS NULL AND m.confirmed_at IS NULL AND p.ym IS NULL;
UPDATE crew_settlements s JOIN crew_teams t ON t.partner_id = s.partner_id
LEFT JOIN crew_months m ON m.ym = s.ym LEFT JOIN crew_payrolls p ON p.ym = s.ym AND p.partner_id = s.partner_id
SET s.pay_on = DATE_ADD(s.pay_on, INTERVAL 1 DAY)
WHERE t.pay_month = 1 AND t.pay_day = 25 AND s.pay_on = DATE_ADD(CONCAT(s.ym, '-25'), INTERVAL 1 MONTH) AND s.paid_on IS NULL AND m.confirmed_at IS NULL AND p.ym IS NULL;
INSERT INTO audit_logs (module, entity, entity_id, action, detail)
SELECT 'crew', 'team', partner_id, 'update', '{"setup":159,"pay_day":[25,26]}' FROM crew_teams WHERE pay_month = 1 AND pay_day = 25;
UPDATE crew_teams SET pay_day = 26 WHERE pay_month = 1 AND pay_day = 25;
