-- 근무조의 "센터 전체"를 없애고 구분을 다섯으로 (12-31 사용자): regular 정규직, foreign 외국인 임시직, temp 내국인 임시직, night 야간 임시직, outsource 도급사
-- 센터 전체를 따르던 구분에는 그 근무조를, 외국인 임시직에는 임시직의 근무조를 그대로 옮겨 넣어 올린 뒤에도 앱에서 고르는 것이 갑자기 비지 않게 함. 야간은 17:00~21:00
-- 옛 값은 attendance_shifts_v434 에 남김. 되돌리기: DELETE FROM attendance_shifts; INSERT INTO attendance_shifts SELECT * FROM attendance_shifts_v434;
CREATE TABLE IF NOT EXISTS attendance_shifts_v434 AS SELECT * FROM attendance_shifts;
INSERT IGNORE INTO attendance_shifts (site_id, kind, shift, main)
  SELECT a.site_id, k.kind, a.shift, a.main FROM attendance_shifts_v434 a
  JOIN (SELECT 'regular' AS kind UNION SELECT 'temp' UNION SELECT 'outsource') k
  WHERE a.kind = 'all' AND NOT EXISTS (SELECT 1 FROM attendance_shifts_v434 x WHERE x.site_id = a.site_id AND x.kind = k.kind);
DELETE FROM attendance_shifts WHERE kind = 'all';
INSERT IGNORE INTO attendance_shifts (site_id, kind, shift, main) SELECT t.site_id, 'foreign', t.shift, t.main FROM (SELECT * FROM attendance_shifts WHERE kind = 'temp') t;
INSERT IGNORE INTO attendance_shifts (site_id, kind, shift, main) SELECT DISTINCT t.site_id, 'night', '17:00~21:00', 1 FROM (SELECT * FROM attendance_shifts WHERE kind = 'temp') t;
