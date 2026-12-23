<?php
// 카페24 서버용 설정 (build.sh 가 app/config/config.php 로 넣음).
// DB 접속 정보는 옆에 설치된 ERP 설정을 그대로 읽어 쓰므로 여기에는 비밀번호가 없습니다. ERP 설정 파일을 옮기거나 지우면 OMS도 멈춥니다.
$erp = require __DIR__ . '/../../../erp/app/config/config.php';
return [
    'db' => $erp['db'],
    'table_prefix' => 'oms_',
    'storage_path' => __DIR__ . '/../../storage',
    'token_days' => 30,
    'timezone' => 'Asia/Seoul',
    'setup_key' => is_file(__DIR__ . '/setup.key') ? trim((string)file_get_contents(__DIR__ . '/setup.key')) : '',
    'debug' => false,
];
