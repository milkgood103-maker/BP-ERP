-- 차량 구분 (윙바디 / 카고). 톤수 다음에 고름. 새 배차의 기본값은 화면에서 윙바디

ALTER TABLE dispatches
  ADD COLUMN body_type VARCHAR(20) NULL COMMENT '차량 구분: 윙바디 / 카고' AFTER vehicle_type;
