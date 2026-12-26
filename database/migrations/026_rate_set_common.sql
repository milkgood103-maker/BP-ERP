-- 수송단가 묶음: 고객사를 비우면 모든 고객사에 쓰는 공통 단가
ALTER TABLE rate_sets MODIFY customer_id INT UNSIGNED NULL;
