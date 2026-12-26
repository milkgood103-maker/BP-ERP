-- 배차 비고: 배차 정보 보내기(카톡·문자) 문구 맨 아래 "비고"로 들어가는 안내 (12-21 사용자 요청). 내부 메모(memo)와 따로
-- 즉시 상차·즉시 하차: 시간 없이 날짜 + "즉시상차/즉시하차"로 표시 (12-21 사용자 요청). load_at·requested_arrival_at 은 그 날 00:00 으로 저장

ALTER TABLE dispatches
  ADD COLUMN dispatch_note VARCHAR(500) NULL COMMENT '배차 비고 (보내기 문구에 들어감)' AFTER memo,
  ADD COLUMN load_now TINYINT(1) NOT NULL DEFAULT 0 COMMENT '즉시 상차 (시간 없음)' AFTER load_at,
  ADD COLUMN unload_now TINYINT(1) NOT NULL DEFAULT 0 COMMENT '즉시 하차 (시간 없음)' AFTER requested_arrival_at;
