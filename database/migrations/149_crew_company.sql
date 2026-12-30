-- 설치팀의 소속사와 팀명 (12-30 사용자). 정산 쪽 칸은 확정할 때의 값: 나중에 소속사를 옮겨도 확정한 달의 소계는 그대로
ALTER TABLE crew_teams ADD COLUMN company VARCHAR(100) NULL COMMENT '소속사', ADD COLUMN team_name VARCHAR(100) NULL COMMENT '팀명';
ALTER TABLE crew_settlements ADD COLUMN company VARCHAR(100) NULL COMMENT '확정한 때의 소속사', ADD COLUMN team_name VARCHAR(100) NULL COMMENT '확정한 때의 팀명';
