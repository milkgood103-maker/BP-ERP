# [시작]을 누를 때마다 새로 읽는 업로드 단계. 고쳐도 창을 닫고 다시 입력할 필요가 없음.
# 서버의 oms 폴더 안에만 올림. 기존 프로그램과 erp 폴더의 파일은 바꾸지 않음. 비밀번호는 기록하지 않음.
$server = 'bpfriends.mycafe24.com'
$ftp = "ftp://$server"
$base = "https://$server/oms"
$curl = "$env:SystemRoot\System32\curl.exe"
if ($env:OMS_DEPLOY_TEST) { . $env:OMS_DEPLOY_TEST }
$utf8 = New-Object Text.UTF8Encoding($false)
$payload = Join-Path $PSScriptRoot 'payload'
$marker = Join-Path $PSScriptRoot 'upload-started.txt'
$log = Join-Path $PSScriptRoot 'deploy.log'

function Write-Log($m) { [IO.File]::AppendAllText($log, "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m`r`n", $utf8) }
function ConvertTo-CurlString($v) { '"' + $v.Replace('\', '\\').Replace('"', '\"') + '"' }

# curl 설정을 표준입력으로 넘겨 비밀번호가 명령줄이나 파일에 남지 않게 함
function Invoke-Ftp($lines) {
    $cfg = "silent`nshow-error`nfail-early`nconnect-timeout = 20`nuser = " + (ConvertTo-CurlString ($f.ftpId.Text.Trim() + ':' + $f.ftpPw.Text)) + "`n" + ($lines -join "`n") + "`n"
    $si = New-Object Diagnostics.ProcessStartInfo($curl, '-q -K -')
    $si.UseShellExecute = $false; $si.CreateNoWindow = $true; $si.WorkingDirectory = $PSScriptRoot
    $si.RedirectStandardInput = $true; $si.RedirectStandardOutput = $true; $si.RedirectStandardError = $true
    $si.StandardOutputEncoding = $utf8
    $p = [Diagnostics.Process]::Start($si)
    $errTask = $p.StandardError.ReadToEndAsync(); $outTask = $p.StandardOutput.ReadToEndAsync()
    $b = $utf8.GetBytes($cfg); $p.StandardInput.BaseStream.Write($b, 0, $b.Length); $p.StandardInput.Close()
    while (-not $p.WaitForExit(100)) { Update-Window }
    [pscustomobject]@{ Code = $p.ExitCode; Out = $outTask.Result; Err = $errTask.Result.Trim() }
}
function Get-FtpNames($path) {
    $r = Invoke-Ftp @('list-only', "url = `"$ftp/$path`"")
    if ($r.Code -eq 67) { throw 'FTP 아이디 또는 비밀번호가 맞지 않습니다.' }
    if ($r.Code -ne 0) { throw "FTP 접속 또는 목록 확인 실패 (curl $($r.Code)) $($r.Err)" }
    @($r.Out -split "`r?`n" | Where-Object { $_ } | ForEach-Object { ($_ -split '/')[-1] })
}
function Send-Files($names) {
    $l = @('ftp-create-dirs')
    foreach ($x in $names) { $l += "upload-file = `"payload/$x`""; $l += "url = `"$ftp/$x`"" }
    $r = Invoke-Ftp $l
    if ($r.Code -ne 0) { throw "업로드 실패 (curl $($r.Code)) $($r.Err)" }
}
function Get-WebStatus($path) { (& $curl -s -m 20 -o ([IO.Path]::GetTempFileName()) -w '%{http_code}' "$base/$path") -join '' }

# 한 번만 쓰는 설치 키를 올리고 setup.php 로 DB 표와 첫 센터장 계정을 만듦. 키는 setup.php 가 지우고, 못 지우면 여기서 지움
function Invoke-Setup {
    $rnd = New-Object byte[] 24
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($rnd)
    $key = -join ($rnd | ForEach-Object { $_.ToString('x2') })
    $keyFile = Join-Path $payload 'oms/app/config/setup.key'
    $gone = $false
    try {
        try {
            [IO.File]::WriteAllText($keyFile, $key, $utf8)
            Send-Files @('oms/app/config/setup.key')
        } finally { Remove-Item -LiteralPath $keyFile -Force -ErrorAction SilentlyContinue }
        $post = @{ key = $key; admin_id = $f.adminId.Text.Trim(); admin_pw = $f.adminPw.Text; admin_name = $f.adminName.Text.Trim() }
        $body = ($post.GetEnumerator() | ForEach-Object { $_.Key + '=' + [Uri]::EscapeDataString($_.Value) }) -join '&'
        try {
            $r = Invoke-WebRequest -UseBasicParsing -Uri "$base/setup.php" -Method Post -ContentType 'application/x-www-form-urlencoded' -Body $utf8.GetBytes($body)
            $html = $utf8.GetString($r.RawContentStream.ToArray())
        } catch { throw "setup.php 응답 오류: $($_.Exception.Message)" }
        $msgs = @([regex]::Matches($html, '(?s)<p style="padding[^>]*>(.*?)</p>') | ForEach-Object { ($_.Groups[1].Value -replace '<[^>]+>', '' -replace "user '[^']*'|user &#039;.*?&#039;", 'user ***' -replace '\s+', ' ').Trim() })
        foreach ($m in $msgs) { if ($m -notmatch '계정을 만들었습니다') { Write-Log "setup: $m" } }
        $gone = $html -match 'setup\.key\)을 지웠습니다'
        if ($html -match '없거나 쓸 수 없음') { Write-Log 'STORAGE_NOT_WRITABLE' }
        if ($html -match '오류:' -or $html -notmatch '테이블 생성/갱신|DB는 최신 상태') { throw ('DB 설정 실패: ' + ($msgs -join ' / ')) }
        if ($html -notmatch '설치 완료') { throw '센터장 계정이 아직 없습니다. 계정 칸을 채워 주세요.' }
    } finally {
        if (-not $gone) {
            $d = Invoke-Ftp @('quote = "DELE oms/app/config/setup.key"', 'list-only', "url = `"$ftp/`"")
            Write-Log "설치 키 삭제 시도: curl $($d.Code)"
        }
    }
}

function Start-Deploy {
    if (-not $f.ftpId.Text.Trim() -or -not $f.ftpPw.Text) { throw 'FTP 아이디와 비밀번호를 입력해 주세요.' }
    if ($f.ftpId.Text.Trim() -notmatch '^[A-Za-z0-9_][A-Za-z0-9_-]*$') { throw 'FTP 아이디 형식이 맞지 않습니다.' }
    if (-not $script:installed -or $f.adminId.Text.Trim()) {
        if ($f.adminId.Text.Trim() -notmatch '^[A-Za-z0-9]{6,}$') { throw '센터장 아이디는 영문과 숫자로 6자리 이상 적어 주세요.' }
        if (-not $f.adminName.Text.Trim()) { throw '센터장 이름을 적어 주세요.' }
        $p = $f.adminPw.Text
        if ($p.Length -lt 8 -or $p -notmatch '[A-Za-z]' -or $p -notmatch '[0-9]' -or $p -notmatch '[^A-Za-z0-9\s]') { throw '센터장 비밀번호는 영문, 숫자, 특수기호를 섞어 8자 이상으로 정해 주세요.' }
        if ($p -cne $f.adminPw2.Text) { throw '센터장 비밀번호 두 칸이 서로 다릅니다.' }
    }
    Show-Status '1/3 서버 접속 확인 중...'
    if (Test-Path -LiteralPath $payload) { Remove-Item -LiteralPath $payload -Recurse -Force }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $PSScriptRoot 'oms-payload.zip'), $payload)
    $top = Get-FtpNames ''
    if (($top -notcontains 'login.php') -or ($top -notcontains 'erp')) { Write-Log ('첫 폴더: ' + ($top -join ', ')); throw 'FTP 첫 폴더가 예상한 웹 폴더가 아니어서 멈췄습니다.' }
    # 우리가 시작한 업로드가 아니면, 같은 이름의 폴더를 덮어쓰지 않음
    if (($top -contains 'oms') -and -not (Test-Path -LiteralPath $marker)) { throw '서버에 oms 폴더가 이미 있어 덮어쓰지 않고 멈췄습니다.' }
    $cut = $payload.Length + 1
    $names = @(Get-ChildItem -LiteralPath $payload -Recurse -Force -File | ForEach-Object { $_.FullName.Substring($cut).Replace('\', '/') })
    if (-not $names.Count -or @($names | Where-Object { -not $_.StartsWith('oms/') }).Count) { throw '업로드 묶음이 올바르지 않아 멈췄습니다.' }
    # 접근 차단 파일부터 올림
    $names = @($names | Where-Object { $_ -like '*.htaccess' }) + @($names | Where-Object { $_ -notlike '*.htaccess' })
    [IO.File]::WriteAllText($marker, (Get-Date -Format s), $utf8)
    Show-Status "2/3 파일 $($names.Count)개 올리는 중... (1~2분 걸릴 수 있습니다)"
    Send-Files $names
    Write-Log "파일 $($names.Count)개 업로드 완료"
    $s1 = Get-WebStatus 'index.html'; $s2 = Get-WebStatus 'app/probe.txt'; $s3 = Get-WebStatus 'storage/probe.txt'
    Write-Log "웹 확인: index=$s1 app=$s2 storage=$s3"
    if ($s1 -ne '200') { throw "올린 화면이 열리지 않습니다 (HTTP $s1)." }
    if ($s2 -ne '403' -or $s3 -ne '403') { throw "비공개 폴더가 막혀 있지 않아 멈췄습니다 (app $s2, storage $s3)." }
    Show-Status '3/3 DB 표와 센터장 계정 만드는 중...'
    Invoke-Setup
    $a = Get-WebStatus 'api/auth/me'; $k = Get-WebStatus 'setup.php'; $o = (& $curl -s -m 20 -o ([IO.Path]::GetTempFileName()) -w '%{http_code}' ($base -replace '/oms$', '/login.php')) -join ''
    Write-Log "마지막 확인: api=$a(401 정상) setup=$k(403 잠김) 기존 프로그램=$o(200 정상)"
    if ($a -ne '401' -or $k -ne '403') { throw "올린 뒤 확인에 문제가 있습니다 (api $a, setup $k)." }
}
