-- 설치팀에 사진 말고 파일도 등록 (12-30 사용자). 사진과 같은 표에 두고 name 이 있으면 파일
ALTER TABLE crew_photos ADD COLUMN name VARCHAR(200) NULL COMMENT '원래 파일 이름. 비면 사진' AFTER partner_id;
