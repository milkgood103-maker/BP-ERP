-- 고객사별 정산 마감 (12-31 사용자: 정산서 발송·확정 다음에 정산 마감으로 최종 처리). 줄이 있으면 그 달 그 고객사는 마감한 것
CREATE TABLE IF NOT EXISTS settlement_closes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ym CHAR(7) NOT NULL COMMENT '정산월',
  customer_name VARCHAR(100) NOT NULL COMMENT '고객사 약칭',
  detail TEXT NOT NULL COMMENT '마감한 때의 매출·매입·정산서 금액과, 남은 것을 알고 마감했으면 그 내용 JSON',
  closed_by INT UNSIGNED NULL,
  closed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_settlement_close (ym, customer_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
