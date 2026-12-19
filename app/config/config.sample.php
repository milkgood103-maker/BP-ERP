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
    // 테이블 이름 앞에 붙는 글자. 카페24는 기존 프로그램과 같은 DB를 쓰므로 'erp_' (개발 PC는 '' 가능)
    'table_prefix' => 'erp_',
    // 업로드 파일 저장 위치. 카페24: erp/storage (이 파일은 erp/app/config/, storage/.htaccess 로 웹 접근 차단)
    'storage_path' => __DIR__ . '/../../storage',
    'token_days' => 30,              // 로그인 유지 기간(일)
    'timezone' => 'Asia/Seoul',
    // 설치 키는 같은 폴더의 setup.key 파일에서 읽습니다. 파일이 없으면 설치 화면(setup.php)이 잠깁니다.
    'setup_key' => is_file(__DIR__ . '/setup.key') ? trim((string)file_get_contents(__DIR__ . '/setup.key')) : '',
    // 웹 주소 (협력사 입력 링크를 만들 때 사용). 끝에 / 없이
    'base_url' => 'https://bpfriends.mycafe24.com/erp',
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
