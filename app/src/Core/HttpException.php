<?php
declare(strict_types=1);

namespace App\Core;

class HttpException extends \RuntimeException
{
    public array $fields;

    public function __construct(int $status, string $message, array $fields = [])
    {
        parent::__construct($message, $status);
        $this->fields = $fields;
    }

    public static function validation(array $fields, string $message = '입력값을 확인하세요.'): self
    {
        return new self(422, $message, $fields);
    }
}
