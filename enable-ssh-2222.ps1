# 在服务器上开启 SSH（Windows Server 2025）—— 使用 2222 端口
# 原因：公网 22 端口被另一台 Ubuntu 机器应答，无法用于本机
# 用法：管理员 PowerShell 执行
#   powershell -ExecutionPolicy Bypass -File .\enable-ssh-2222.ps1

$ErrorActionPreference = 'Continue'
$Port = 2222

Write-Host "=== 1. 安装 OpenSSH 服务端 ===" -ForegroundColor Cyan
$sshd = Get-Service sshd -ErrorAction SilentlyContinue
if ($sshd) {
  Write-Host "  已安装" -ForegroundColor Green
} else {
  Write-Host "  安装中（需联网 Windows Update，1-3 分钟）..."
  try {
    Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 | Out-Null
    Write-Host "  安装完成" -ForegroundColor Green
  } catch {
    Write-Host "  安装失败: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
  }
}

Write-Host ""
Write-Host "=== 2. 改端口为 $Port ===" -ForegroundColor Cyan
$cfg = "$env:ProgramData\ssh\sshd_config"
if (Test-Path $cfg) {
  $c = Get-Content $cfg -Raw
  if ($c -match '(?m)^#?\s*Port\s+\d+') {
    $c = $c -replace '(?m)^#?\s*Port\s+\d+.*$', "Port $Port"
  } else {
    $c = "Port $Port`r`n" + $c
  }
  Set-Content -Path $cfg -Value $c -Encoding UTF8
  Write-Host "  已写入 Port $Port" -ForegroundColor Green
} else {
  Write-Host "  未找到 $cfg" -ForegroundColor Red
  exit 1
}

Write-Host ""
Write-Host "=== 3. 启动 sshd 并设开机自启 ===" -ForegroundColor Cyan
Set-Service -Name sshd -StartupType Automatic
Restart-Service sshd -ErrorAction SilentlyContinue
Start-Service sshd -ErrorAction SilentlyContinue
Start-Sleep -Seconds 3
$svc = Get-Service sshd
Write-Host "  sshd: $($svc.Status) / $($svc.StartType)" -ForegroundColor Green

Write-Host ""
Write-Host "=== 4. 放行防火墙 $Port ===" -ForegroundColor Cyan
$rule = Get-NetFirewallRule -Name "sshd2222" -ErrorAction SilentlyContinue
if (-not $rule) {
  New-NetFirewallRule -Name "sshd2222" -DisplayName "OpenSSH Server ($Port)" `
    -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort $Port | Out-Null
}
Write-Host "  已放行 TCP $Port" -ForegroundColor Green

Write-Host ""
Write-Host "=== 5. 验证监听 ===" -ForegroundColor Cyan
$conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($conn) {
  Write-Host "  正在监听 $Port" -ForegroundColor Green
  Write-Host ""
  Write-Host "SSH 已就绪" -ForegroundColor Green
} else {
  Write-Host "  未检测到 $Port 监听" -ForegroundColor Red
  Write-Host "  排查: Get-Service sshd ; Get-WinEvent -LogName 'OpenSSH/Operational' -MaxEvents 10" -ForegroundColor Yellow
}
