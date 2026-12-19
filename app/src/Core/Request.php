<?php
declare(strict_types=1);

namespace App\Core;

class Request
{
    public string $method;
    public string $path;
    public array $params = [];
    private ?array $json = null;

    public function __construct()
    {
        $this->method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
        $uri = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
        // /api/... 앞부분(설치 하위 폴더 포함)을 잘라 냄
        $pos = strpos($uri, '/api/');
        $path = $pos === false ? $uri : substr($uri, $pos + 4);
        // .htaccess 주소 변환이 안 되는 서버에서는 /api/index.php/... 로도 동작
        $path = preg_replace('#^/index\.php#', '', $path);
        $this->path = '/' . trim($path, '/');
    }

    public function input(): array
    {
        if ($this->json === null) {
            $type = $_SERVER['CONTENT_TYPE'] ?? '';
            if (stripos($type, 'application/json') !== false) {
                $decoded = json_decode(file_get_contents('php://input') ?: '', true);
                $this->json = is_array($decoded) ? $decoded : [];
            } else {
                $this->json = $_POST;
            }
        }
        return $this->json;
    }

    public function get(string $key, $default = null)
    {
        return $this->input()[$key] ?? $default;
    }

    public function query(string $key, $default = null)
    {
        $v = $_GET[$key] ?? $default;
        return $v === '' ? $default : $v;
    }

    public function param(string $key): string
    {
        return $this->params[$key] ?? '';
    }

    public function id(): int
    {
        return (int)($this->params['id'] ?? 0);
    }

    public function bearerToken(): ?string
    {
        $h = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
        if ($h === '' && function_exists('getallheaders')) {
            foreach (getallheaders() as $k => $v) {
                if (strcasecmp($k, 'Authorization') === 0) {
                    $h = $v;
                }
            }
        }
        if (preg_match('/Bearer\s+(\S+)/i', $h, $m)) {
            return $m[1];
        }
        // 일부 호스팅에서 Authorization 헤더가 지워지는 경우 대비
        return $_SERVER['HTTP_X_AUTH_TOKEN'] ?? null;
    }
}
