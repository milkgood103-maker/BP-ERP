-- 청구데이터 운송비에 청구처와 추가비 사유 칸 (12-24 사용자: "청구처를 만들어 주고 청구처를 수정할 수 있게", "사유 비고 모두 표시")
ALTER TABLE carrier_bill_rows ADD COLUMN bill_raw VARCHAR(100) NULL COMMENT '파일에 적힌 청구처' AFTER customer_name,
  ADD COLUMN bill_to VARCHAR(100) NULL COMMENT '직원이 정한 청구처 (약칭 또는 당사 귀책). 비어 있으면 bill_raw → 배차 → 고객사' AFTER bill_raw,
  ADD COLUMN reason VARCHAR(100) NULL COMMENT '추가비 사유' AFTER extra;
-- 되살리기: 117 전 비고 = CONCAT_WS(' · ', reason, note) (117 뒤에 새로 올린 줄도 예전 프로그램은 이렇게 저장했음). 두 번 실행해도 이미 나눈 줄은 다시 나누지 않음 (reason IS NULL)
-- 이미 올린 줄: 추가비가 있으면 비고 앞에 "사유 · 비고"로 붙여 저장했으므로 나눔. MySQL 은 앞에서 바꾼 값을 뒤에서 쓰므로 reason 을 먼저
UPDATE carrier_bill_rows SET reason = LEFT(SUBSTRING_INDEX(note, ' · ', 1), 100), note = SUBSTRING(note, CHAR_LENGTH(SUBSTRING_INDEX(note, ' · ', 1)) + 4)
  WHERE bill_id IN (SELECT id FROM carrier_bills WHERE kind = 'transport') AND extra <> 0 AND reason IS NULL AND note LIKE '_% · _%' AND CHAR_LENGTH(SUBSTRING_INDEX(note, ' · ', 1)) <= 100;
-- 사유만 있거나 비고만 있는 줄은 구분이 저장되지 않아, 추가비 이름으로 보이는 짧은 글자만 사유로 옮김
UPDATE carrier_bill_rows SET reason = note, note = NULL
  WHERE bill_id IN (SELECT id FROM carrier_bills WHERE kind = 'transport') AND extra <> 0 AND reason IS NULL AND CHAR_LENGTH(note) <= 20
    AND (note LIKE '%경유%' OR note LIKE '%회차%' OR note LIKE '%대기%' OR note LIKE '%수작업%' OR note LIKE '%추가비%' OR note LIKE '%추가운임%' OR note LIKE '%통행료%' OR note LIKE '%할증%');
