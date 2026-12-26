-- 배차 목표단가: 참고 금액 (매출·매입·정산 계산에는 안 들어감)
ALTER TABLE dispatches ADD COLUMN target_amount INT NULL AFTER purchase_amount;
