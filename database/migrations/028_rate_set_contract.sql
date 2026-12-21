-- 수송단가 계약사: 고객사와 계약한 거래처 (예: 다이나톤 → 천일택배). 고객사 단가가 계약사 단가
ALTER TABLE rate_sets ADD COLUMN contract_partner_id INT UNSIGNED NULL AFTER customer_id;
