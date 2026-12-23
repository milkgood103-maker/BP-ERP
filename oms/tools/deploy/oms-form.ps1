# BP프렌즈 OMS 업로드 창. 비밀번호는 이 창에만 입력되고 기록 파일(deploy.log)에는 남지 않습니다.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$script:finished = $false
$done = Join-Path $PSScriptRoot 'installed.txt'
$script:installed = Test-Path -LiteralPath $done
function Update-Window { [Windows.Forms.Application]::DoEvents() }
function Show-Status($m, $color = 'Black') { $status.ForeColor = [Drawing.Color]::FromName($color); $status.Text = $m; Update-Window }
. (Join-Path $PSScriptRoot 'oms-steps.ps1')

$form = New-Object Windows.Forms.Form
$form.Text = 'BP프렌즈 OMS 올리기'
$form.Font = New-Object Drawing.Font('Malgun Gothic', 10)
$form.StartPosition = 'CenterScreen'; $form.FormBorderStyle = 'FixedDialog'; $form.MaximizeBox = $false
$f = @{}; $script:y = 14
function Add-Title($text) {
    $l = New-Object Windows.Forms.Label
    $l.Text = $text; $l.Location = New-Object Drawing.Point(16, $script:y); $l.Size = New-Object Drawing.Size(490, 24)
    $l.Font = New-Object Drawing.Font('Malgun Gothic', 10, [Drawing.FontStyle]::Bold); $l.ForeColor = [Drawing.Color]::FromArgb(11, 47, 107)
    $form.Controls.Add($l); $script:y += 28
}
function Add-Field($key, $label, $value, [bool]$secret) {
    $l = New-Object Windows.Forms.Label
    $l.Text = $label; $l.Location = New-Object Drawing.Point(24, ($script:y + 3)); $l.Size = New-Object Drawing.Size(190, 24)
    $t = New-Object Windows.Forms.TextBox
    $t.Location = New-Object Drawing.Point(220, $script:y); $t.Size = New-Object Drawing.Size(276, 26); $t.Text = $value; $t.UseSystemPasswordChar = $secret
    $form.Controls.Add($l); $form.Controls.Add($t); $f[$key] = $t; $script:y += 34
}
Add-Title '1. 카페24 FTP 정보'
Add-Field 'ftpId' 'FTP 아이디' 'bpfriends' $false
Add-Field 'ftpPw' 'FTP 비밀번호' '' $true
if ($script:installed) {
    foreach ($k in 'adminId', 'adminName', 'adminPw', 'adminPw2') { $f[$k] = [pscustomobject]@{ Text = '' } }
} else {
    $script:y += 6
    Add-Title '2. OMS 센터장 계정 (새로 정해 주세요)'
    Add-Field 'adminId' '아이디 (영문·숫자 6자리 이상)' '' $false
    Add-Field 'adminName' '이름' '' $false
    Add-Field 'adminPw' '비밀번호 (특수기호 포함 8자)' '' $true
    Add-Field 'adminPw2' '비밀번호 한 번 더' '' $true
}
$status = New-Object Windows.Forms.Label
$status.Location = New-Object Drawing.Point(16, ($script:y + 8)); $status.Size = New-Object Drawing.Size(490, 64)
$status.Text = '공용 와이파이에서는 올리지 마세요. 카페24 FTP는 암호화되지 않습니다.'
$form.Controls.Add($status)
$btn = New-Object Windows.Forms.Button
$btn.Text = '올리기'; $btn.Location = New-Object Drawing.Point(346, ($script:y + 78)); $btn.Size = New-Object Drawing.Size(150, 38)
$form.Controls.Add($btn); $form.AcceptButton = $btn
$form.ClientSize = New-Object Drawing.Size(520, ($script:y + 130))
$form.Add_Shown({ $form.Activate(); $f.ftpPw.Focus() | Out-Null })
$btn.Add_Click({
    if ($script:finished) { $form.Close(); return }
    $btn.Enabled = $false
    try {
        . (Join-Path $PSScriptRoot 'oms-steps.ps1')
        Start-Deploy
        $script:finished = $true
        [IO.File]::WriteAllText($done, (Get-Date -Format s), $utf8)
        Write-Log 'RESULT=OK'
        Show-Status "끝났습니다. 주소: $base/" 'DarkGreen'
        $btn.Text = '닫기'
    } catch {
        Write-Log "RETRY $($_.Exception.Message)"
        Show-Status ($_.Exception.Message + ' 창을 닫지 말고, 고친 뒤 [올리기]를 다시 눌러 주세요.') 'Firebrick'
    } finally { $btn.Enabled = $true }
})
Write-Log '=== 창 열림'
[void]$form.ShowDialog()
if (-not $script:finished) { Write-Log 'RESULT=CLOSED' }
