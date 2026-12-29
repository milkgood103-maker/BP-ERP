-- 배차번호를 날마다 하나씩 차례로 (12-29): 동시에 등록해도 오류가 없고, 지운 번호를 다시 쓰지 않음
CREATE TABLE IF NOT EXISTS dispatch_numbers (
  day DATE NOT NULL PRIMARY KEY,
  last INT UNSIGNED NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- 합적 청구 비율을 더 잘게 (4자리에서는 큰 금액에서 몇 원씩 어긋남). 이미 적은 비율은 그대로
ALTER TABLE dispatch_charges MODIFY ratio DECIMAL(9,6) NOT NULL DEFAULT 1;
