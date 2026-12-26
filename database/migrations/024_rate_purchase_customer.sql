-- 수송단가 묶음의 1차 협력사(매입) 단가에도 고객사를 적어, 다른 고객사 배차에 섞이지 않게
UPDATE transport_rates r JOIN rate_sets s ON s.id = r.set_id
   SET r.customer_id = s.customer_id
 WHERE r.rate_type = 'purchase' AND r.customer_id IS NULL;
