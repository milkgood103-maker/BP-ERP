-- 비품관리 (12-23 사용자: 구글 시트 "비품 구매 요청 리스트"를 ERP로). 요청 → 구매 → 도착을 한 줄에 적음
CREATE TABLE IF NOT EXISTS supply_requests (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  asked_on DATE NOT NULL COMMENT '구매 요청일',
  center VARCHAR(50) NOT NULL,
  user_id INT UNSIGNED NULL COMMENT '신청자 계정. 시트에서 가져온 줄은 이름이 같은 직원이 있을 때만',
  asked_by VARCHAR(50) NOT NULL COMMENT '신청자 이름',
  customer_id INT UNSIGNED NULL COMMENT '청구처 고객사 (customers.id)',
  bill_name VARCHAR(100) NULL COMMENT '청구처 이름. 비면 당사 부담',
  item VARCHAR(50) NOT NULL,
  qty INT UNSIGNED NULL COMMENT '요청 수량',
  note VARCHAR(500) NULL,
  url VARCHAR(1000) NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'wait' COMMENT 'wait 구매 대기 / bought 도착 대기 / arrived 도착 / rejected 구매 안 함',
  bought_on DATE NULL,
  shop VARCHAR(50) NULL,
  buy_qty INT UNSIGNED NULL COMMENT '실제로 들어온 낱개 수 (1박스 요청 → 12개)',
  price INT UNSIGNED NULL COMMENT '구매가액',
  shipping INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '배송비',
  buy_note VARCHAR(500) NULL COMMENT '구매 비고 또는 구매 안 하는 이유',
  arrived_on DATE NULL COMMENT '시트에서 가져온 줄은 날짜를 몰라 비어 있음',
  src_key CHAR(40) NULL COMMENT '시트에서 가져온 줄 (같은 줄을 두 번 넣지 않게)',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NULL,
  UNIQUE KEY uq_supply_src (src_key),
  KEY ix_supply_asked (asked_on),
  KEY ix_supply_bought (bought_on),
  KEY ix_supply_status (status),
  KEY ix_supply_item (item, bought_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- 시트의 '마스터' 탭: 고를 수 있는 품목·센터·쇼핑몰
CREATE TABLE IF NOT EXISTS supply_options (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(8) NOT NULL COMMENT 'item / center / shop',
  name VARCHAR(50) NOT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY uq_supply_option (kind, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT IGNORE INTO supply_options (kind, name) VALUES
  ('center', '원삼센터'), ('center', '백암센터'),
  ('shop', '네이버쇼핑'), ('shop', '박스몰'), ('shop', '빅원'),
  ('item', '접착스프레이'), ('item', '우비'), ('item', '종이컵'), ('item', '커피믹스'), ('item', '빗자루'), ('item', '화장지'),
  ('item', '밀대걸레'), ('item', '점보롤화장지'), ('item', '파레트비닐'), ('item', '폼텍라벨'), ('item', '택배부자재'), ('item', '사무용비품'),
  ('item', '사무용가구'), ('item', '냉각패드'), ('item', '헤이즐넛시럽'), ('item', '컴퓨터본체'), ('item', '라면'), ('item', '컴퓨터모니터'),
  ('item', '반코팅장갑'), ('item', '랩-12'), ('item', '랩-15'), ('item', 'NBR장갑'), ('item', '포장덮개'), ('item', '택배봉투'),
  ('item', '컴퓨터용품'), ('item', '컵라면'), ('item', '랩봉'), ('item', '선물세트'), ('item', '외장하드'), ('item', '페이퍼타올');
