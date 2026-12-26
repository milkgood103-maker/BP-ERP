-- 거래처 통합: 고객사·운영사·협력사를 "거래처" 하나로 관리
-- 기존 customers / carriers 표와 번호는 그대로 둠 (배차·정산·단가·외부 계정이 그 번호를 씀).
-- 거래처(partners)가 그 위에 얹혀 customer_id / carrier_id 로 연결되고, 거래처를 저장하면 연결된 줄이 함께 갱신됨.
-- 옛 표·자료는 지우지 않음.

CREATE TABLE IF NOT EXISTS partners (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL COMMENT '상호명',
  biz_no VARCHAR(20) NULL COMMENT '사업자번호',
  is_customer TINYINT(1) NOT NULL DEFAULT 0 COMMENT '구분: 고객사',
  is_operator TINYINT(1) NOT NULL DEFAULT 0 COMMENT '구분: 운영사 (센터 운영)',
  is_carrier TINYINT(1) NOT NULL DEFAULT 0 COMMENT '구분: 협력사 (수송사)',
  customer_id INT UNSIGNED NULL COMMENT '연결된 customers.id',
  carrier_id INT UNSIGNED NULL COMMENT '연결된 carriers.id',
  address VARCHAR(255) NULL,
  sido VARCHAR(20) NULL,
  sigungu VARCHAR(40) NULL,
  dong VARCHAR(40) NULL,
  bank_info VARCHAR(100) NULL COMMENT '협력사 지급 계좌',
  memo VARCHAR(1000) NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'active' COMMENT 'active 거래중 / hold 보류 / ended 거래종료',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL,
  UNIQUE KEY uq_partners_customer (customer_id),
  UNIQUE KEY uq_partners_carrier (carrier_id),
  KEY idx_partners_name (name),
  KEY idx_partners_biz (biz_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 담당자 (여러 명). 연락처·이메일은 이후 이메일·카톡 발송 대상
CREATE TABLE IF NOT EXISTS partner_contacts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  partner_id INT UNSIGNED NOT NULL,
  name VARCHAR(50) NULL,
  phone VARCHAR(30) NULL,
  email VARCHAR(150) NULL,
  duty VARCHAR(50) NULL COMMENT '담당 업무 (예: 배차, 정산, 계산서)',
  is_primary TINYINT(1) NOT NULL DEFAULT 0 COMMENT '대표 담당자',
  recv_email TINYINT(1) NOT NULL DEFAULT 0 COMMENT '이메일 수신',
  recv_kakao TINYINT(1) NOT NULL DEFAULT 0 COMMENT '카톡·문자 수신',
  sort SMALLINT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_contacts_partner (partner_id),
  CONSTRAINT fk_contact_partner FOREIGN KEY (partner_id) REFERENCES partners(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 청구처는 거래처 중에서 선택. 계산서 이메일·마감·결제 조건은 billing_accounts 에 그대로 남음
ALTER TABLE billing_accounts
  ADD COLUMN bill_partner_id INT UNSIGNED NULL COMMENT '청구 받는 거래처 partners.id' AFTER customer_id,
  ADD KEY idx_billing_partner (bill_partner_id);

-- 센터의 운영사 = 구분이 운영사인 거래처
ALTER TABLE centers
  ADD COLUMN operator_id INT UNSIGNED NULL COMMENT '운영사 partners.id' AFTER customer_id,
  ADD KEY idx_centers_operator (operator_id);

-- 1) 고객사 → 거래처
INSERT INTO partners (name, biz_no, is_customer, customer_id, memo, status, created_at, updated_at)
SELECT c.name, c.biz_no, 1, c.id, c.memo, IF(c.active = 1, 'active', 'ended'), c.created_at, c.updated_at
FROM customers c
WHERE c.id NOT IN (SELECT customer_id FROM partners WHERE customer_id IS NOT NULL);

-- 2) 협력사 중 상호와 사업자번호가 모두 같은 고객사가 있으면 같은 거래처로 합침 (각각 가장 앞 번호끼리 한 쌍)
CREATE TEMPORARY TABLE tmp_merge_pc AS
SELECT pp.pid, rr.rid
FROM (SELECT name, biz_no, MIN(id) AS pid FROM partners WHERE biz_no IS NOT NULL AND biz_no <> '' GROUP BY name, biz_no) pp
JOIN (SELECT name, biz_no, MIN(id) AS rid FROM carriers WHERE biz_no IS NOT NULL AND biz_no <> '' GROUP BY name, biz_no) rr
  ON rr.name = pp.name AND rr.biz_no = pp.biz_no;

UPDATE partners p
  JOIN tmp_merge_pc t ON t.pid = p.id
  JOIN carriers r ON r.id = t.rid
SET p.is_carrier = 1,
    p.carrier_id = r.id,
    p.bank_info = r.bank_info,
    p.memo = IF(r.memo IS NULL OR r.memo = '', p.memo, IF(p.memo IS NULL OR p.memo = '', r.memo, CONCAT(p.memo, ' / ', r.memo))),
    p.status = IF(p.status = 'active' OR r.active = 1, 'active', 'ended')
WHERE p.carrier_id IS NULL;

DROP TEMPORARY TABLE tmp_merge_pc;

-- 3) 나머지 협력사 → 거래처
INSERT INTO partners (name, biz_no, is_carrier, carrier_id, bank_info, memo, status, created_at, updated_at)
SELECT r.name, r.biz_no, 1, r.id, r.bank_info, r.memo, IF(r.active = 1, 'active', 'ended'), r.created_at, r.updated_at
FROM carriers r
WHERE r.id NOT IN (SELECT carrier_id FROM partners WHERE carrier_id IS NOT NULL);

-- 4) 담당자: 고객사·협력사에 적혀 있던 담당자를 대표 담당자로
INSERT INTO partner_contacts (partner_id, name, phone, is_primary, recv_kakao, sort)
SELECT p.id, c.contact_name, c.contact_phone, 1, IF(c.contact_phone IS NULL OR c.contact_phone = '', 0, 1), 0
FROM partners p JOIN customers c ON c.id = p.customer_id
WHERE COALESCE(c.contact_name, '') <> '' OR COALESCE(c.contact_phone, '') <> '';

INSERT INTO partner_contacts (partner_id, name, phone, is_primary, recv_kakao, sort)
SELECT p.id, r.contact_name, r.contact_phone,
       IF(EXISTS (SELECT 1 FROM partner_contacts x WHERE x.partner_id = p.id), 0, 1),
       IF(r.contact_phone IS NULL OR r.contact_phone = '', 0, 1), 1
FROM partners p JOIN carriers r ON r.id = p.carrier_id
WHERE (COALESCE(r.contact_name, '') <> '' OR COALESCE(r.contact_phone, '') <> '')
  AND NOT EXISTS (SELECT 1 FROM partner_contacts y
                  WHERE y.partner_id = p.id AND COALESCE(y.name, '') = COALESCE(r.contact_name, '') AND COALESCE(y.phone, '') = COALESCE(r.contact_phone, ''));

-- 5) 청구처 → 거래처 연결
--    a. 청구처명이 그 고객사 상호와 같으면 고객사 본인
UPDATE billing_accounts b
  JOIN customers c ON c.id = b.customer_id
  JOIN partners p ON p.customer_id = c.id
SET b.bill_partner_id = p.id
WHERE b.bill_partner_id IS NULL AND b.name = c.name;

--    b. 사업자번호가 같은 거래처
UPDATE billing_accounts b
  JOIN (SELECT biz_no, MIN(id) AS pid FROM partners WHERE biz_no IS NOT NULL AND biz_no <> '' GROUP BY biz_no) m ON m.biz_no = b.biz_no
SET b.bill_partner_id = m.pid
WHERE b.bill_partner_id IS NULL;

--    c. 상호가 같은 거래처
UPDATE billing_accounts b
  JOIN (SELECT name, MIN(id) AS pid FROM partners GROUP BY name) m ON m.name = b.name
SET b.bill_partner_id = m.pid
WHERE b.bill_partner_id IS NULL;

--    d. 그래도 없으면 청구처를 새 거래처로 (구분은 비워 둠 → 화면에서 지정)
INSERT INTO partners (name, biz_no, memo, status)
SELECT b.name, MIN(NULLIF(b.biz_no, '')), '기존 청구처에서 옮김. 구분(고객사·운영사·협력사)을 지정해 주세요.', 'active'
FROM billing_accounts b
WHERE b.bill_partner_id IS NULL
GROUP BY b.name;

UPDATE billing_accounts b
  JOIN (SELECT name, MIN(id) AS pid FROM partners GROUP BY name) m ON m.name = b.name
SET b.bill_partner_id = m.pid
WHERE b.bill_partner_id IS NULL;

--    청구처 이름이 연결된 거래처 상호와 다르면 (예: '○○ 본사') 원래 이름을 메모(구분)에 남김
UPDATE billing_accounts b JOIN partners p ON p.id = b.bill_partner_id
SET b.note = IF(b.note IS NULL OR b.note = '', b.name, CONCAT(b.note, ' / ', b.name))
WHERE b.name <> p.name;

--    청구처의 계산서 이메일은 그 거래처의 계산서 담당자로도 남김 (같은 이메일이 없을 때)
INSERT INTO partner_contacts (partner_id, email, duty, recv_email, sort)
SELECT DISTINCT b.bill_partner_id, b.tax_email, '세금계산서', 1, 9
FROM billing_accounts b
WHERE b.tax_email IS NOT NULL AND b.tax_email <> '' AND b.bill_partner_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM partner_contacts x WHERE x.partner_id = b.bill_partner_id AND x.email = b.tax_email);

-- 6) 센터 운영사: 기존 센터의 고객사 지정을 이어받고, 그 거래처를 운영사로도 표시
UPDATE centers ce JOIN partners p ON p.customer_id = ce.customer_id
SET ce.operator_id = p.id
WHERE ce.customer_id IS NOT NULL AND ce.operator_id IS NULL;

UPDATE partners p JOIN centers ce ON ce.operator_id = p.id
SET p.is_operator = 1;
