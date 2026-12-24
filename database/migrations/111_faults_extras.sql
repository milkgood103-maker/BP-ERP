-- 정산운영 (12-24 사용자: 귀책 관리, 추가 정산 관리)
-- 귀책 한 건: 무슨 일이 있었고, 누구 책임이며, 돈이 얼마 들었나. 당사 귀책 배차는 배차에서 그대로 읽고, 처리 내용을 적을 때만 dispatch_id 로 한 줄이 생김
CREATE TABLE IF NOT EXISTS fault_cases (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  dispatch_id INT UNSIGNED NULL COMMENT '당사 귀책 배차에서 만든 건. 운송비는 배차에서 읽음',
  occurred_on DATE NOT NULL,
  customer_id INT UNSIGNED NULL,
  customer_name VARCHAR(100) NOT NULL,
  center VARCHAR(100) NULL,
  work VARCHAR(20) NOT NULL COMMENT '업무 구분',
  reason VARCHAR(50) NOT NULL COMMENT '귀책 사유',
  detail VARCHAR(1000) NOT NULL,
  ref_no VARCHAR(100) NULL COMMENT '주문번호·운송장번호·배차번호',
  fault_by VARCHAR(10) NOT NULL DEFAULT 'unknown' COMMENT 'unknown 확인 중 / own 당사 / partner 협력사 / customer 고객사',
  party_name VARCHAR(100) NULL COMMENT '협력사 귀책일 때 그 협력사',
  comp_amount INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '고객사에 배상(정산에서 뺌)할 금액',
  cost_amount INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '재배송·폐기·인건비 등 처리 비용 (배차 운송비 제외)',
  recover_amount INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '귀책 협력사·고객사에 청구할 금액',
  action VARCHAR(1000) NULL COMMENT '조치·재발 방지',
  status VARCHAR(10) NOT NULL DEFAULT 'open' COMMENT 'open 처리 중 / done 처리 완료',
  version INT UNSIGNED NOT NULL DEFAULT 1 COMMENT '동시에 고칠 때 덮어쓰기 방지',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NULL,
  UNIQUE KEY uq_fault_dispatch (dispatch_id),
  KEY ix_fault_on (occurred_on),
  KEY ix_fault_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 계약에 없는 추가 정산. 정산서에 넣으면 settlement_doc_lines 한 줄이 생기고 line_id 로 이어짐.
-- 정산서 화면에서 그 줄을 지우면 이어진 줄이 없어져 저절로 대기로 돌아옴 (외래키 없음)
CREATE TABLE IF NOT EXISTS settlement_extras (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ym CHAR(7) NOT NULL COMMENT '정산월',
  customer_name VARCHAR(100) NOT NULL,
  party_name VARCHAR(100) NOT NULL COMMENT '문서의 공급자(계약사 또는 협력사)',
  party_role VARCHAR(10) NOT NULL COMMENT 'customer 고객사 청구 / partner 협력사 지급',
  section VARCHAR(20) NOT NULL DEFAULT 'etc',
  item VARCHAR(50) NOT NULL,
  qty DECIMAL(12,2) NULL,
  unit_price DECIMAL(15,0) NULL,
  amount DECIMAL(15,0) NOT NULL COMMENT '공급가액. 빼는 금액은 음수',
  note VARCHAR(200) NULL COMMENT '정산서 비고에 나감',
  memo VARCHAR(500) NULL COMMENT '내부 메모. 밖으로 나가지 않음',
  fault_id INT UNSIGNED NULL COMMENT '귀책 관리에서 넘어온 줄. 금액은 귀책 건에서 고침',
  line_id INT UNSIGNED NULL COMMENT 'settlement_doc_lines.id',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NULL,
  UNIQUE KEY uq_extra_fault (fault_id, party_role),
  KEY ix_extra_ym (ym),
  KEY ix_extra_line (line_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
