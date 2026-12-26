-- 수송단가: 상차지 여러 곳을 한 번에 넣은 묶음끼리 같은 group_id (금액 등을 고치면 함께 반영)
ALTER TABLE rate_sets ADD COLUMN group_id INT UNSIGNED NULL AFTER id, ADD KEY idx_rate_sets_group (group_id);
