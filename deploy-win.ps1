# 小王智能桌面 云端服务 —— Windows Server 部署脚本
# ============================================================
# 适用：Windows Server 2019 / 2022（腾讯云 CVM / 轻量应用服务器）
#
# 用法（在服务器上，管理员权限 PowerShell）：
#   powershell -ExecutionPolicy Bypass -File .\deploy-win.ps1
#
# 做的事：
#   1. 检查 Node.js，未安装则自动下载安装 Node 20 LTS
#   2. 安装依赖（better-sqlite3 用预编译包，无需 VS Build Tools）
#   3. 生成 .env（自动生成 JWT_SECRET、管理员密码）
#   4. 初始化数据库 + 创建管理员
#   5. 开放防火墙端口
#   6. 注册开机自启（计划任务），启动服务
# ============================================================

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$ServerDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ServerDir

function Write-Step($n, $msg) {
  Write-Host ""
  Write-Host "[$n] $msg" -ForegroundColor Cyan
}
function Write-Ok($msg)   { Write-Host "  OK   $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "  WARN $msg" -ForegroundColor Yellow }
function Write-Err($msg)  { Write-Host "  ERR  $msg" -ForegroundColor Red }

# ---------- 0. 管理员权限 ----------
$isAdmin = ([Security.Principal.WindowsPrincipal] `
  [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Err "请用「以管理员身份运行」打开 PowerShell 后重试"
  exit 1
}

Write-Host "==============================================" -ForegroundColor Cyan
Write-Host "  小王智能桌面 云端服务 部署（Windows）" -ForegroundColor Cyan
Write-Host "  目录：$ServerDir" -ForegroundColor Gray
Write-Host "==============================================" -ForegroundColor Cyan

# ---------- 1. Node.js ----------
Write-Step 1 "检查 Node.js"
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) {
  $ver = (& node -v).Trim()
  $major = [int](($ver -replace '^v','') -split '\.')[0]
  if ($major -ge 18) {
    Write-Ok "已安装 Node $ver"
  } else {
    Write-Warn "Node $ver 版本过低（需 >=18），将安装 Node 20 LTS"
    $node = $null
  }
}

if (-not $node) {
  Write-Host "  正在下载 Node 20 LTS 安装包..."
  $url = "https://npmmirror.com/mirrors/node/v20.18.1/node-v20.18.1-x64.msi"
  $msi = Join-Path $env:TEMP "node-v20.18.1-x64.msi"
  try {
    Invoke-WebRequest -Uri $url -OutFile $msi -UseBasicParsing
    Write-Ok "下载完成"
  } catch {
    Write-Err "下载失败：$($_.Exception.Message)"
    Write-Host "  请手动安装 Node 20 LTS：https://nodejs.org/download/" -ForegroundColor Yellow
    exit 1
  }
  Write-Host "  正在静默安装..."
  $p = Start-Process msiexec.exe -ArgumentList "/i `"$msi`" /qn /norestart" -Wait -PassThru
  if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) {
    Write-Err "Node 安装失败，退出码 $($p.ExitCode)"
    exit 1
  }
  # 刷新 PATH
  $env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" +
              [System.Environment]::GetEnvironmentVariable("Path","User")
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Err "Node 安装后仍找不到 node，请重新打开 PowerShell 再执行本脚本"
    exit 1
  }
  Write-Ok "Node 安装完成：$((& node -v).Trim())"
}

# ---------- 2. npm 镜像 ----------
Write-Step 2 "配置 npm 镜像（国内加速）"
& npm config set registry https://registry.npmmirror.com
Write-Ok "registry = https://registry.npmmirror.com"

# ---------- 3. 依赖 ----------
Write-Step 3 "安装依赖"
# better-sqlite3 在 Windows 上有预编译包，通常无需 VS Build Tools
& npm install --omit=dev
if ($LASTEXITCODE -ne 0) {
  Write-Err "依赖安装失败"
  Write-Host ""
  Write-Host "  若报错与 better-sqlite3 编译相关，需安装 VS Build Tools：" -ForegroundColor Yellow
  Write-Host "  https://visualstudio.microsoft.com/downloads/ (选 桌面开发 C++)" -ForegroundColor Yellow
  exit 1
}
Write-Ok "依赖安装完成"

# ---------- 4. .env ----------
Write-Step 4 "生成环境变量配置"
$envFile = Join-Path $ServerDir ".env"
if (Test-Path $envFile) {
  Write-Warn ".env 已存在，保留现有配置（不覆盖）"
} else {
  $example = Join-Path $ServerDir ".env.example"
  if (-not (Test-Path $example)) {
    Write-Err "缺少 .env.example"
    exit 1
  }
  $content = Get-Content $example -Raw -Encoding UTF8

  # 生成 JWT_SECRET（64 位 hex）
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $jwt = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""

  # 生成管理员密码（去掉易混淆字符）
  $chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
  $rnd = New-Object System.Random
  $adminPwd = -join (1..16 | ForEach-Object { $chars[$rnd.Next($chars.Length)] })

  $content = $content -replace '(?m)^JWT_SECRET=.*$', "JWT_SECRET=$jwt"
  $content = $content -replace '(?m)^ADMIN_PASSWORD=.*$', "ADMIN_PASSWORD=$adminPwd"
  $content = $content -replace '(?m)^NODE_ENV=.*$', "NODE_ENV=production"
  # SQLite 路径：必须用正斜杠！
  # dotenv 会把 C:\xiaowang\... 解析成 C://xiaowang//...（反斜杠被当转义符吃掉，
  # 末尾 \n 还会变成字母 n），导致数据库建到错误路径、服务起不来。
  # Node.js 在 Windows 上完全支持正斜杠路径。
  $dbPath = (Join-Path $ServerDir "data\xiaowang.db") -replace '\\', '/'
  $content = $content -replace '(?m)^SQLITE_PATH=.*$', "SQLITE_PATH=$dbPath"
  $content = $content -replace '(?m)^LLM_PROVIDER=.*$', "LLM_PROVIDER=mock"

  # 写入（UTF8 无 BOM，避免 dotenv 解析问题）
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($envFile, $content, $utf8NoBom)

  Write-Ok "已生成 .env"
  Write-Host ""
  Write-Host "  ┌────────────────────────────────────────────┐" -ForegroundColor Yellow
  Write-Host "  │ 管理员账号：admin                          │" -ForegroundColor Yellow
  Write-Host "  │ 管理员密码：$adminPwd" -ForegroundColor Yellow
  Write-Host "  └────────────────────────────────────────────┘" -ForegroundColor Yellow
  Write-Host "  请立刻保存该密码，之后可在 .env 中查看或用 reset-admin 重置" -ForegroundColor Gray
}

# ---------- 5. 初始化数据库 ----------
Write-Step 5 "初始化数据库与管理员"
& node scripts/init-db.js
if ($LASTEXITCODE -ne 0) {
  Write-Err "数据库初始化失败"
  exit 1
}
Write-Ok "数据库就绪"

# ---------- 6. 防火墙 ----------
Write-Step 6 "开放防火墙端口"
$port = 3080
$ruleName = "XiaowangServer-$port"
$existing = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
if ($existing) {
  Write-Warn "防火墙规则已存在：$ruleName"
} else {
  New-NetFirewallRule -DisplayName $ruleName `
    -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port | Out-Null
  Write-Ok "已放行 TCP $port（入站）"
}

# ---------- 7. 开机自启 + 启动 ----------
Write-Step 7 "注册开机自启并启动服务"
$taskName = "XiaowangServer"
$nodeExe = (Get-Command node).Source
$mainJs = Join-Path $ServerDir "src\index.js"

$action = New-ScheduledTaskAction -Execute $nodeExe `
  -Argument "`"$mainJs`"" -WorkingDirectory $ServerDir
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero)
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest

$old = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($old) { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false }

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
  -Settings $settings -Principal $principal | Out-Null
Write-Ok "已注册计划任务：$taskName（开机自启，异常自动重启 3 次）"

Start-ScheduledTask -TaskName $taskName
Start-Sleep -Seconds 4

# ---------- 8. 验证 ----------
Write-Step 8 "验证服务"
$ok = $false
for ($i = 1; $i -le 10; $i++) {
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$port/health" -UseBasicParsing -TimeoutSec 3
    if ($r.StatusCode -eq 200) { $ok = $true; break }
  } catch { Start-Sleep -Seconds 2 }
}

if ($ok) {
  Write-Ok "服务已启动"
  Write-Host ""
  Write-Host "==============================================" -ForegroundColor Green
  Write-Host "  部署完成" -ForegroundColor Green
  Write-Host "==============================================" -ForegroundColor Green
  Write-Host ""
  Write-Host "  健康检查 : http://127.0.0.1:$port/health"
  Write-Host "  管理后台 : http://<服务器公网IP>:$port/admin"
  Write-Host ""
  Write-Host "  客户端 config.json 的 cloud.baseUrl 填："
  Write-Host "    http://<服务器公网IP>:$port" -ForegroundColor Yellow
  Write-Host ""
  Write-Host "  别忘了在腾讯云控制台「防火墙/安全组」放行 $port 端口！" -ForegroundColor Yellow
  Write-Host ""
  Write-Host "  后续：配置真实 AI Key 请编辑 .env 的 LLM_PROVIDER 等项" -ForegroundColor Gray
} else {
  Write-Err "服务未能在 30 秒内启动"
  Write-Host ""
  Write-Host "  排查：手动运行看报错" -ForegroundColor Yellow
  Write-Host "    cd `"$ServerDir`"" -ForegroundColor Yellow
  Write-Host "    node src\index.js" -ForegroundColor Yellow
  exit 1
}
