<?php
// 이 파일을 config.php 로 복사한 뒤 값을 채우세요. config.php 는 저장소에 올리지 않습니다.
return [
    'db' => [
        'host' => 'localhost',
        'port' => 3306,
        'name' => 'DB이름',
        'user' => 'DB아이디',
        'pass' => 'DB비밀번호',
    ],
    // 카페24는 기존 프로그램·ERP 와 같은 DB를 쓰므로 테이블 이름 앞에 'oms_' 를 붙여 섞이지 않게 함
    'table_prefix' => 'oms_',
    'storage_path' => __DIR__ . '/../../storage',
    'token_days' => 30,
    'timezone' => 'Asia/Seoul',
    // 설치 키는 같은 폴더의 setup.key 파일에서 읽습니다. 파일이 없으면 설치 화면(setup.php)이 잠깁니다.
    'setup_key' => is_file(__DIR__ . '/setup.key') ? trim((string)file_get_contents(__DIR__ . '/setup.key')) : '',
    'debug' => false,
];
