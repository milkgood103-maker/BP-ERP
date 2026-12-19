-- 센터와 자주 쓰는 장소를 centers 하나로 합침. 화면의 [센터 등록] 은 모두 centers 에 저장
-- places 테이블은 지우지 않고 그대로 둠 (옮기기 전 자료 보관용, 프로그램은 더 이상 쓰지 않음)

ALTER TABLE centers
  MODIFY name VARCHAR(100) NOT NULL,
  ADD COLUMN customer_id INT UNSIGNED NULL COMMENT '특정 고객사 센터면 지정 (NULL = 공통)' AFTER name,
  ADD COLUMN contact_name VARCHAR(50) NULL AFTER dong,
  ADD COLUMN contact_phone VARCHAR(30) NULL AFTER contact_name,
  ADD COLUMN memo VARCHAR(255) NULL COMMENT '예: 하차 07~16시, 도크 3번' AFTER contact_phone,
  ADD COLUMN updated_at DATETIME NULL,
  ADD KEY idx_centers_customer (customer_id);

-- 이름이 같은 센터가 이미 있으면 빈 칸만 채움 (주소와 지역은 한 묶음이라 주소가 비어 있을 때만 함께 채움)
UPDATE centers c
  JOIN (SELECT name AS pname, MIN(id) AS pid FROM places GROUP BY name) m ON m.pname = c.name
  JOIN places p ON p.id = m.pid
SET c.sido = IF(c.address IS NULL, p.sido, c.sido),
    c.sigungu = IF(c.address IS NULL, p.sigungu, c.sigungu),
    c.dong = IF(c.address IS NULL, p.dong, c.dong),
    c.address = COALESCE(c.address, p.address),
    c.customer_id = p.customer_id,
    c.contact_name = p.contact_name,
    c.contact_phone = p.contact_phone,
    c.memo = p.memo;

-- 나머지는 새 센터로 옮김. 장소끼리 이름이 같으면 두 번째부터 이름 뒤에 번호를 붙임
INSERT INTO centers (name, customer_id, address, sido, sigungu, dong, contact_name, contact_phone, memo, active, created_at, updated_at)
SELECT IF(p.id = m.pid, p.name, CONCAT(LEFT(p.name, 85), ' (', p.id, ')')),
       p.customer_id, p.address, p.sido, p.sigungu, p.dong, p.contact_name, p.contact_phone, p.memo, p.active, p.created_at, p.updated_at
FROM places p
  JOIN (SELECT name AS pname, MIN(id) AS pid FROM places GROUP BY name) m ON m.pname = p.name
  LEFT JOIN centers c ON c.name = p.name
WHERE c.id IS NULL OR p.id <> m.pid;
