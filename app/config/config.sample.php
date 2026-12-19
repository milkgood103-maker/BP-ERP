<?php
// 이 파일을 config.php 로 복사한 뒤 값을 채우세요. config.php 는 저장소에 올리지 않습니다.
return [
    'db' => [
        'host' => 'localhost',
        'port' => 3306,
        'name' => 'DB이름',        // 카페24: 보통 FTP 아이디와 같음
        'user' => 'DB아이디',
        'pass' => 'DB비밀번호',
    ],
    // 업로드 파일 저장 위치 (웹에서 직접 열리지 않는 곳). 카페24: www 밖의 홈 폴더
    'storage_path' => __DIR__ . '/../../storage',
    'token_days' => 30,              // 로그인 유지 기간(일)
    'timezone' => 'Asia/Seoul',
    // 첫 설치 때만 사용. www/setup.php?key=값 으로 테이블 생성 후 false 로 바꾸세요.
    'setup_key' => '',
    // 웹 주소 (협력사 입력 링크를 만들 때 사용)
    'base_url' => 'https://bpfriends.mycafe24.com',
    'link_days' => 3,               // 협력사 입력 링크 유효 기간(일)

    // 카카오톡 공유하기(채팅방 선택): developers.kakao.com 에서 앱 생성 → JavaScript 키,
    // [플랫폼 > Web] 에 위 base_url 도메인 등록. 비워 두면 휴대폰 공유 창/복사로 대체됩니다.
    'kakao_js_key' => '',

    // 문자 자동 발송. driver: 'none'(발송 안 함, 기록만) / 'aligo'
    // 발신번호는 문자 업체에 사전 등록된 번호여야 합니다.
    'sms' => [
        'driver' => 'none',
        'sender' => '0310000000',
        'aligo' => ['key' => '', 'user_id' => '', 'testmode' => false],
    ],
    'debug' => false,
];
