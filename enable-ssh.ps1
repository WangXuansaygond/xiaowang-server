# 在服务器上开启 SSH（Windows Server 2025）
# 用法：管理员 PowerShell 执行
#   powershell -ExecutionPolicy Bypass -File .\enable-ssh.ps1

$ErrorActionPreference = 'Continue'

Write-Host "=== 1. 本机公网 IP ===" -ForegroundColor Cyan
try {
  $ip = (Invoke-WebRequest -Uri "https://ifconfig.me" -UseBasicParsing -TimeoutSec 15).Content.Trim()
  Write-Host "  公网 IP: $ip" -ForegroundColor Green
} catch {
  Write-Host "  获取失败（不影响后续）: $($_.Exception.Message)" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "=== 2. 安装 OpenSSH 服务端 ===" -ForegroundColor Cyan
$sshd = Get-Service sshd -ErrorAction SilentlyContinue
if ($sshd) {
  Write-Host "  已安装" -ForegroundColor Green
} else {
  Write-Host "  正在安装（需联网到 Windows Update，可能 1-3 分钟）..."
  try {
    Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 | Out-Null
    Write-Host "  安装完成" -ForegroundColor Green
  } catch {
    Write-Host "  安装失败: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host "  备选：下载 https://github.com/PowerShell/Win32-OpenSSH/releases" -ForegroundColor Yellow
    exit 1
  }
}

Write-Host ""
Write-Host "=== 3. 启动 sshd 并设开机自启 ===" -ForegroundColor Cyan
Start-Service sshd
Set-Service -Name sshd -StartupType Automatic
$svc = Get-Service sshd
Write-Host "  sshd 状态: $($svc.Status) / 启动类型: $($svc.StartType)" -ForegroundColor Green

Write-Host ""
Write-Host "=== 4. 开放防火墙 22 端口 ===" -ForegroundColor Cyan
$rule = Get-NetFirewallRule -Name "sshd" -ErrorAction SilentlyContinue
if ($rule) {
  Write-Host "  规则已存在" -ForegroundColor Green
} else {
  New-NetFirewallRule -Name "sshd" -DisplayName "OpenSSH Server (22)" `
    -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null
  Write-Host "  已放行 TCP 22" -ForegroundColor Green
}

Write-Host ""
Write-Host "=== 5. 验证监听 ===" -ForegroundColor Cyan
$conn = Get-NetTCPConnection -LocalPort 22 -State Listen -ErrorAction SilentlyContinue
if ($conn) {
  Write-Host "  正在监听 22 端口" -ForegroundColor Green
  $conn | Select-Object LocalAddress, LocalPort, State | Format-Table -AutoSize
  Write-Host ""
  Write-Host "SSH 已就绪，可以远程连接" -ForegroundColor Green
} else {
  Write-Host "  未检测到 22 端口监听" -ForegroundColor Red
  Write-Host "  排查：Get-Service sshd ; Get-WinEvent -LogName 'OpenSSH/Operational' -MaxEvents 10" -ForegroundColor Yellow
}
