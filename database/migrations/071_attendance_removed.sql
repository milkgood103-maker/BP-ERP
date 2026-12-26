-- 구글 시트에서 사라진 출퇴근 기록은 지우지 않고 표시만 함 (시트에서 줄을 실수로 지워도 근태 기록이 남도록)
ALTER TABLE attendance_scans ADD COLUMN removed_at DATETIME NULL COMMENT '시트에서 사라진 것을 안 시각. 시트에 다시 나타나면 비움';
