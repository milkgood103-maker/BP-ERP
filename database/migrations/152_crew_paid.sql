-- 설치팀 정산 지급 완료 처리 (12-30 사용자). 확정한 달의 팀마다. 이체는 하지 않고 지급했다는 표시만 남김
ALTER TABLE crew_settlements
  ADD COLUMN paid_on DATE NULL COMMENT '실제 지급한 날. 있으면 지급 완료이고 그 달 확정을 풀지 못함' AFTER pay_on,
  ADD COLUMN paid_at DATETIME NULL COMMENT '지급 완료로 처리한 시각' AFTER paid_on,
  ADD COLUMN paid_by INT UNSIGNED NULL COMMENT '처리한 사람 users.id' AFTER paid_at;
-- 설치팀 정보의 차종·차량번호 (12-30 사용자). 한 팀에 여러 대일 수 있어 목록으로 둠
ALTER TABLE crew_teams ADD COLUMN cars VARCHAR(1000) NULL COMMENT 'JSON [{type 차종, no 차량번호}]' AFTER team_name;
-- 임시직(3.3%) 설치팀의 주민등록번호 (12-30 사용자). 직원 번호와 같은 키로 암호문만
ALTER TABLE crew_teams ADD COLUMN rrn VARCHAR(255) NULL COMMENT '암호문. 원천세 신고용, 임시직만' AFTER holder;
-- 계약서·약정서·개인정보 동의서를 대표자 개인으로 받음 (12-30 사용자)
ALTER TABLE crew_teams
  ADD COLUMN rep_name VARCHAR(50) NULL COMMENT '대표자 성명' AFTER cars,
  ADD COLUMN birth_on DATE NULL COMMENT '대표자 생년월일. 설치팀 정보 화면에서만' AFTER rep_name;
