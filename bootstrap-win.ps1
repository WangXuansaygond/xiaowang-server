# 小王智能桌面 云端服务 —— 免 git 引导部署脚本
# ============================================================
# 用途：服务器上没有安装 git 时，用「下载 zip + 解压」代替 git clone，
#       然后调用 deploy-win.ps1 完成部署。
#
# 用法（服务器上，管理员权限 PowerShell，一行即可）：
#   powershell -ExecutionPolicy Bypass -File .\bootstrap-win.ps1
#
# 可选参数：
#   -Dir  "C:\xiaowang\server"   部署目录（默认 C:\xiaowang\server）
# ============================================================

param(
  [string]$Dir = "C:\xiaowang\server",
  [string]$Branch = "main"
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Repo = "WangXuansaygond/xiaowang-server"

function Write-Step($msg) { Write-Host ""; Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg)   { Write-Host "  OK   $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "  WARN $msg" -ForegroundColor Yellow }
function Write-Err($msg)  { Write-Host "  ERR  $msg" -ForegroundColor Red }

Write-Host "==============================================" -ForegroundColor Cyan
Write-Host "  小王智能桌面 云端服务 引导部署（免 git）" -ForegroundColor Cyan
Write-Host "  目标目录：$Dir" -ForegroundColor Gray
Write-Host "==============================================" -ForegroundColor Cyan

# ---------- 0. 管理员权限 ----------
$isAdmin = ([Security.Principal.WindowsPrincipal] `
  [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Err "请用「以管理员身份运行」打开 PowerShell 后重试"
  exit 1
}

# ---------- 1. 下载 zip（多镜像依次尝试） ----------
Write-Step "下载服务端代码（zip，无需 git）"

$urls = @(
  "https://codeload.github.com/$Repo/zip/refs/heads/$Branch",
  "https://github.com/$Repo/archive/refs/heads/$Branch.zip",
  "https://gh-proxy.com/https://github.com/$Repo/archive/refs/heads/$Branch.zip",
  "https://ghfast.top/https://github.com/$Repo/archive/refs/heads/$Branch.zip"
)

$zip = Join-Path $env:TEMP "xiaowang-server.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }

$downloaded = $false
foreach ($u in $urls) {
  Write-Host "  尝试：$u" -ForegroundColor Gray
  try {
    Invoke-WebRequest -Uri $u -OutFile $zip -UseBasicParsing -TimeoutSec 120
    $len = (Get-Item $zip).Length
    if ($len -gt 20000) {
      Write-Ok "下载成功（$([math]::Round($len/1KB,1)) KB）"
      $downloaded = $true
      break
    } else {
      Write-Warn "文件过小（$len 字节），换下一个镜像"
      Remove-Item $zip -Force -ErrorAction SilentlyContinue
    }
  } catch {
    Write-Warn "失败：$($_.Exception.Message)"
  }
}

if (-not $downloaded) {
  Write-Err "所有镜像均下载失败"
  Write-Host "  请检查服务器能否访问 github.com / codeload.github.com" -ForegroundColor Yellow
  exit 1
}

# ---------- 2. 解压 ----------
Write-Step "解压到 $Dir"

$tmp = Join-Path $env:TEMP ("xiaowang-extract-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null
Expand-Archive -Path $zip -DestinationPath $tmp -Force

$inner = Get-ChildItem -Path $tmp -Directory | Select-Object -First 1
if (-not $inner) {
  Write-Err "压缩包结构异常：未找到顶层目录"
  exit 1
}
Write-Ok "解压完成：$($inner.Name)"

# ---------- 3. 放入部署目录 ----------
Write-Step "同步文件到部署目录"

if (-not (Test-Path $Dir)) {
  New-Item -ItemType Directory -Path $Dir -Force | Out-Null
  Write-Ok "已创建目录 $Dir"
}

# 逐项复制（保留已有 .env，避免覆盖已生成配置）
Get-ChildItem -Path $inner.FullName -Force | ForEach-Object {
  $dest = Join-Path $Dir $_.Name
  if ($_.PSIsContainer) {
    if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
    Copy-Item $_.FullName -Destination $dest -Recurse -Force
  } else {
    Copy-Item $_.FullName -Destination $dest -Force
  }
}
Write-Ok "代码已就位"

# 关键：Windows PowerShell 5.1 按本地 ANSI 代码页读取 .ps1，
# UTF-8 无 BOM 的中文注释会被读成乱码并吞掉引号，导致 ParserError。
# 这里统一把所有 .ps1 重写为 UTF-8 with BOM + CRLF，彻底规避编码问题。
$utf8Bom = New-Object System.Text.UTF8Encoding($true)
Get-ChildItem -Path $Dir -Filter *.ps1 -Recurse -Force | ForEach-Object {
  $text = [System.IO.File]::ReadAllText($_.FullName, [System.Text.Encoding]::UTF8)
  $text = $text -replace "`r`n", "`n" -replace "`n", "`r`n"
  [System.IO.File]::WriteAllText($_.FullName, $text, $utf8Bom)
}
Write-Ok "脚本编码已统一为 UTF-8 BOM"

if (-not (Test-Path (Join-Path $Dir "deploy-win.ps1"))) {
  Write-Err "部署目录中缺少 deploy-win.ps1"
  exit 1
}

Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue

# ---------- 4. 执行正式部署 ----------
Write-Step "执行 deploy-win.ps1"
Set-Location $Dir
& powershell -ExecutionPolicy Bypass -File (Join-Path $Dir "deploy-win.ps1")
$code = $LASTEXITCODE

if ($code -ne 0) {
  Write-Err "deploy-win.ps1 退出码 $code"
  exit $code
}

Write-Host ""
Write-Ok "引导部署完成"
