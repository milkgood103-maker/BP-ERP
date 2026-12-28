-- 앱에 나올 근무조 (12-28 사용자): 센터마다, 센터 안에서는 정규직·임시직·도급사마다 등록. 고른 근무조는 지금처럼 attendance_scans.shift 에 저장
-- 구분에 등록한 것이 없으면 센터 전체(all)를 따르고, 그것도 없으면 예전처럼 최근 설문에 나온 근무조를 모두 보여 줌
CREATE TABLE IF NOT EXISTS attendance_shifts (
  site_id INT UNSIGNED NOT NULL COMMENT 'attendance_sites.id',
  kind VARCHAR(10) NOT NULL COMMENT 'all 센터 전체, regular 정규직, temp 임시직, outsource 도급사',
  shift CHAR(11) NOT NULL COMMENT '09:00~18:00. 끝이 시작보다 이르면 다음 날',
  main TINYINT(1) NOT NULL DEFAULT 0 COMMENT '처음부터 골라져 있는 근무조',
  PRIMARY KEY (site_id, kind, shift)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- 처음 값 (12-28 사용자): 원삼센터는 모두 08~17시, 백암센터는 도급사·임시직 08~17시, 정규직 09~18시. 조기 출근 06~15시는 어디서나 고를 수 있게 함
INSERT IGNORE INTO attendance_shifts (site_id, kind, shift, main) SELECT id, 'all', '08:00~17:00', 1 FROM attendance_sites WHERE name = '원삼센터';
INSERT IGNORE INTO attendance_shifts (site_id, kind, shift, main) SELECT id, 'regular', '09:00~18:00', 1 FROM attendance_sites WHERE name = '백암센터';
INSERT IGNORE INTO attendance_shifts (site_id, kind, shift, main) SELECT id, 'temp', '08:00~17:00', 1 FROM attendance_sites WHERE name = '백암센터';
INSERT IGNORE INTO attendance_shifts (site_id, kind, shift, main) SELECT id, 'outsource', '08:00~17:00', 1 FROM attendance_sites WHERE name = '백암센터';
INSERT IGNORE INTO attendance_shifts (site_id, kind, shift, main) SELECT DISTINCT h.site_id, h.kind, '06:00~15:00', 0 FROM attendance_shifts h WHERE h.main = 1;
