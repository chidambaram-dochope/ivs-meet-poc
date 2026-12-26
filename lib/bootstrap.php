<?php
declare(strict_types=1);

date_default_timezone_set('UTC');
require_once __DIR__ . '/../vendor/autoload.php';
require_once __DIR__ . '/calls.php';
require_once __DIR__ . '/aws.php';

if (PHP_SAPI !== 'cli' && session_status() === PHP_SESSION_NONE) {
    session_name('ivspoc');
    session_set_cookie_params([
        'lifetime' => 0,
        'path'     => '/',
        'secure'   => cfg('cookie_secure') !== false,
        'httponly' => true,
        'samesite' => 'Strict',
    ]);
    session_start();
}

function cfg(?string $key = null)
{
    static $c = null;
    if ($c === null) {
        $c = require __DIR__ . '/../config.php';
    }
    return $key === null ? $c : ($c[$key] ?? null);
}

function db(): PDO
{
    static $pdo = null;
    if ($pdo === null) {
        $d = cfg('db');
        $pdo = new PDO(
            "mysql:host={$d['host']};dbname={$d['name']};charset=utf8mb4",
            $d['user'],
            $d['pass'],
            [
                PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES   => true,
            ]
        );
        $pdo->exec("SET time_zone = '+00:00'");
    }
    return $pdo;
}

function q(string $sql, array $params = []): PDOStatement
{
    $st = db()->prepare($sql);
    $st->execute($params);
    return $st;
}

function h(?string $s): string
{
    return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
}

function json_out(array $data, int $code = 200): never
{
    http_response_code($code);
    header('Content-Type: application/json');
    header('Cache-Control: no-store');
    echo json_encode($data);
    exit;
}

function json_err(string $msg, int $code = 400): never
{
    json_out(['error' => $msg], $code);
}

function csrf_token(): string
{
    if (empty($_SESSION['csrf'])) {
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
    }
    return $_SESSION['csrf'];
}

function csrf_valid(): bool
{
    $sent = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($_POST['_csrf'] ?? '');
    return is_string($sent) && !empty($_SESSION['csrf']) && hash_equals($_SESSION['csrf'], $sent);
}

function current_user(): ?array
{
    if (empty($_SESSION['uid'])) {
        return null;
    }
    $u = q('SELECT id, email, display_name FROM users WHERE id = ?', [$_SESSION['uid']])->fetch();
    return $u ?: null;
}

/** For HTML pages: redirect to login if not signed in. */
function require_login_page(): array
{
    $u = current_user();
    if (!$u) {
        header('Location: /index.php');
        exit;
    }
    return $u;
}

/** For API endpoints: POST + CSRF + login. Returns [user, json body]. */
function api_init(): array
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
        json_err('POST only', 405);
    }
    if (!csrf_valid()) {
        json_err('Bad CSRF token', 403);
    }
    $u = current_user();
    if (!$u) {
        json_err('Not logged in', 401);
    }
    $raw = file_get_contents('php://input');
    $in  = json_decode($raw ?: '[]', true);
    if (!is_array($in)) {
        $in = [];
    }
    return [$u, $in];
}
