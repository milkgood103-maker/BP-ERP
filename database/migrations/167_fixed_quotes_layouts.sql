-- 고정비 단가를 협력사 견적과 비교 (12-31 사용자). 품목 이름이 달라 직원이 직접 고른 견적만 기억. 이름이 같아 저절로 맞는 것은 저장하지 않음
CREATE TABLE IF NOT EXISTS fixed_cost_quotes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  partner_id INT UNSIGNED NOT NULL COMMENT '고정비 업체',
  line_key VARCHAR(160) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL COMMENT '구분|품목|단위 (띄어쓰기 뺌, fixed-quotes.js lineKey)',
  quote_ref CHAR(32) NOT NULL DEFAULT '' COMMENT '견적의 협력사·분류·품목·규격·단위 표시. 견적 번호가 아니라서 새 견적을 받으면 새 단가를 따라감. 빈 값 = 비교 안 함',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fixed_quote (partner_id, line_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 업체마다 정산서 양식이 달라 고정비 표의 머리글을 업체별로 둠 (12-31 사용자: 지게차는 협력사 정산 양식의 헤더에 맞게)
CREATE TABLE IF NOT EXISTS fixed_cost_layouts (
  partner_id INT UNSIGNED NOT NULL PRIMARY KEY,
  layout TEXT NOT NULL COMMENT 'JSON {category, columns:[{k, name, on}]}. 순서가 칸 순서, k 는 기본 칸 이름이나 x1~x12(더한 칸)',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE fixed_cost_lines ADD COLUMN extra TEXT NULL COMMENT '업체 양식에 더한 칸의 값 JSON {x1: 값}' AFTER note;
