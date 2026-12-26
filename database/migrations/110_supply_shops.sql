-- 쇼핑몰 주소·로그인 정보 (12-24 사용자). 패스워드는 app/config/private_key.php 로 암호화한 글자만 저장
ALTER TABLE supply_options
  ADD COLUMN url VARCHAR(1000) NULL COMMENT '쇼핑몰 주소. 요청에 상품 주소를 안 적으면 이 주소가 들어감',
  ADD COLUMN login_id VARCHAR(100) NULL,
  ADD COLUMN login_pw VARCHAR(1000) NULL COMMENT '암호문';
UPDATE supply_options SET url = 'https://shopping.naver.com/' WHERE kind = 'shop' AND name = '네이버쇼핑';
UPDATE supply_options SET url = 'https://www.boxmall.net/' WHERE kind = 'shop' AND name = '박스몰';
