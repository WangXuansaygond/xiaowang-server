# 小王智能桌面 云端服务 —— Windows Server 部署指南

> 目标服务器：**腾讯云 Windows Server-hgc**
> 规格：4 核 4G / SSD 40GB / 北京一区 / 公网 `82.156.233.233`
> 系统盘已用 16.79GB（42.1%），剩余约 23GB

---

## 一、当前服务器状况（实测）

| 项 | 实测结果 | 说明 |
|----|---------|------|
| 公网 IP | `82.156.233.233` | ping 22ms，链路正常 |
| 22 (SSH) | **开放** | 唯一可用的远程入口 |
| 80 / 443 | **未开放** | 需在腾讯云防火墙放行 |
| 3389 (RDP) | 未开放 | 无远程桌面，只能走 SSH |
| 3080 | 未开放 | 服务端口，待启动后放行 |
| 系统盘 | 16.79 / 40 GB | 剩余约 23GB，够用但不宽裕 |

**结论**：只能用 SSH 部署，没有远程桌面。好消息是 Node.js 在 Windows 上有官方 MSI，
`better-sqlite3` 在 Windows x64 有**预编译包**，不需要装几个 GB 的 Visual Studio Build Tools。

---

## 二、与原 Ubuntu 方案的关键差异

| 项 | Ubuntu（原先假设） | Windows Server（实际） |
|----|------------------|----------------------|
| 包管理 | `apt` | 直接下载 MSI / 官方安装包 |
| 进程守护 | PM2 | **Windows 计划任务**（开机自启 + 失败重试 3 次） |
| 反向代理 | Nginx | 初期不用；后续可用 IIS + ARR |
| 防火墙 | `ufw` | `New-NetFirewallRule` + **腾讯云控制台防火墙**（两层都要配） |
| 编译工具 | `build-essential` | **不需要**（有预编译包） |
| 路径分隔 | `/` | `\`（SQLite 路径用绝对路径避免踩坑） |

> ⚠️ 两层防火墙：腾讯云控制台的「防火墙/安全组」是**第一层**，
> Windows 系统自带的防火墙是**第二层**。两层都放行端口才能从外网访问。
> 脚本会自动处理第二层，**第一层需要你在控制台手动点**。

---

## 三、部署步骤

### 3.1 腾讯云控制台：放行端口（必做，先做）

进入轻量应用服务器 → 你的实例 → **防火墙** → 添加规则：

| 应用类型 | 来源 | 协议端口 | 策略 | 用途 |
|---------|------|---------|------|------|
| 自定义 | `0.0.0.0/0` | TCP:`3080` | 允许 | 云端服务 + 管理后台 |
| SSH(22) | **你的办公 IP** | TCP:`22` | 允许 | 建议收紧来源，别用 0.0.0.0/0 |

> 暂不开放 80/443：没有域名和证书时用不上，开放反而增加暴露面。

### 3.2 上传服务端到服务器

在**你的本地电脑**执行（Git Bash / PowerShell 均可）：

```bash
# 打包服务端源码（排除 node_modules）
cd /c/Users/Administrator/WorkBuddy/2026-12-06-19-17-57/xiaozhi-desktop
tar --exclude='server/node_modules' --exclude='server/data' \
    --exclude='server/backups' --exclude='server/.env' \
    -czf /tmp/server.tar.gz server/

# 上传（会提示输入密码）
scp /tmp/server.tar.gz Administrator@82.156.233.233:C:/server.tar.gz
```

在**服务器上**解压（SSH 登录后，PowerShell）：

```powershell
New-Item -ItemType Directory -Force -Path C:\xiaowang | Out-Null
tar -xzf C:\server.tar.gz -C C:\xiaowang
cd C:\xiaowang\server
dir
```

### 3.3 一键部署

```powershell
# 管理员权限 PowerShell
cd C:\xiaowang\server
powershell -ExecutionPolicy Bypass -File .\deploy-win.ps1
```

脚本自动完成 8 步：

1. 检查 Node.js（未装则下载安装 Node 20 LTS）
2. 配置 npm 国内镜像
3. 安装依赖（预编译包，无需编译工具）
4. 生成 `.env`（**自动生成 64 位 JWT_SECRET 和 16 位管理员密码**）
5. 初始化数据库 + 创建管理员
6. 开放 Windows 防火墙 3080 端口
7. 注册计划任务（开机自启 + 失败重试 3 次）并启动
8. 健康检查验证

**脚本会打印管理员密码，务必立刻保存。**

期望最终输出：

```text
[8] 验证服务
  OK   服务已启动

==============================================
  部署完成
==============================================

  健康检查 : http://127.0.0.1:3080/health
  管理后台 : http://<服务器公网IP>:3080/admin
```

### 3.4 外网验证

在**本地电脑**执行：

```bash
curl http://82.156.233.233:3080/health
# 期望：{"code":0,"message":"ok","data":{"status":"healthy","driver":"sqlite","uptime":...}}
```

浏览器打开：

```text
http://82.156.233.233:3080/admin
```

用脚本打印的 `admin` + 密码登录。

> 如果 curl 不通：先确认腾讯云控制台防火墙已放行 3080（第一层），
> 再看 Windows 防火墙规则 `XiaowangServer-3080` 是否存在（第二层）。

---

## 四、客户端接入

修改客户端 `config/config.json`（打包前改，或改用户目录后重启客户端）：

```json
{
  "cloud": {
    "enabled": true,
    "baseUrl": "http://82.156.233.233:3080",
    "apiPrefix": "/api/v1",
    "adminUrl": ""
  }
}
```

然后重新打包：

```bash
cd /c/Users/Administrator/WorkBuddy/2026-12-06-19-17-57/xiaozhi-desktop
npx electron-builder --win --config electron-builder.yml \
    --config.directories.output=release20
```

> ⚠️ 用 HTTP 而非 HTTPS：登录密码和 token 是**明文传输**。
> 正式对外发布前建议上域名 + HTTPS（见第六节）。

---

## 五、服务运维（Windows）

```powershell
# 查看任务状态
Get-ScheduledTask -TaskName XiaowangServer | Get-ScheduledTaskInfo

# 停止 / 启动 / 重启
Stop-ScheduledTask  -TaskName XiaowangServer
Start-ScheduledTask -TaskName XiaowangServer
Restart-ScheduledTask -TaskName XiaowangServer

# 手动前台运行（看实时报错）
cd C:\xiaowang\server
node src\index.js

# 查看进程
Get-Process node -ErrorAction SilentlyContinue

# 备份数据库
cd C:\xiaowang\server
node scripts\backup.js C:\xiaowang\backup

# 重置管理员密码
node scripts\reset-admin.js admin 你的新密码

# 全链路自检
node scripts\smoke-test.js
```

日志：计划任务默认不写日志文件。如需日志，编辑任务把输出重定向：

```powershell
# 改任务动作为带日志重定向
$action = New-ScheduledTaskAction -Execute "cmd.exe" `
  -Argument "/c `"node src\index.js > C:\xiaowang\logs\server.log 2>&1`"" `
  -WorkingDirectory C:\xiaowang\server
Set-ScheduledTask -TaskName XiaowangServer -Action $action
```

---

## 六、后续升级路线

### 6.1 上 HTTPS（强烈建议）

有了域名后：

1. DNSPod 解析 `api.your-domain.com` → `82.156.233.233`
2. 腾讯云「SSL 证书」申请免费 DV 证书，下载 IIS/Nginx 格式
3. 两种方案：
   - **IIS + ARR 反代**：Windows 原生，但配置较繁琐
   - **装 Nginx for Windows**：配置与文档一致，更简单（推荐）
4. 客户端 `baseUrl` 改成 `https://api.your-domain.com`

### 6.2 配置真实 AI

编辑 `C:\xiaowang\server\.env`：

```ini
LLM_PROVIDER=deepseek
DEEPSEEK_API_KEY=sk-你的真实密钥
DEEPSEEK_MODEL=deepseek-chat
```

重启任务：`Restart-ScheduledTask -TaskName XiaowangServer`

### 6.3 迁到 TencentDB MySQL

当前 4C4G + SQLite 单机够用。若后续并发上升：

```ini
DB_DRIVER=mysql
MYSQL_HOST=cdb-xxxxxxxx.sql.tencentcdb.com   # 用内网地址
MYSQL_PORT=3306
MYSQL_USER=xiaowang
MYSQL_PASSWORD=你的密码
MYSQL_DATABASE=xiaowang_desktop
```

需先在腾讯云创建 MySQL 实例，并确保与服务器同地域同 VPC。

---

## 七、磁盘空间提醒

系统盘 40GB 已用 42.1%。预计新增占用：

| 项 | 估算 |
|----|------|
| Node.js 20 | ~200 MB |
| 服务端依赖（含 better-sqlite3） | ~150 MB |
| SQLite 数据库（随用户增长） | 初始 < 10 MB，长期可能数百 MB |
| 备份（保留 7 份） | 每份约数据库大小 |
| 日志（长期累积） | **需关注**，建议定期清理 |

总计约 0.5GB 起步，剩余 23GB 足够。但**日志和备份是长期增长项**，
建议定期清理 `C:\xiaowang\backup` 和 `C:\xiaowang\logs`。

---

## 八、已知限制（Windows 特有）

| 项 | 说明 |
|----|------|
| 无 PM2 | 用计划任务替代，异常退出可自动重试 3 次，但日志能力弱于 PM2 |
| 计划任务日志 | 默认不落盘，需手工配置重定向 |
| 单实例 | 计划任务不适合多进程水平扩展，高并发需迁 MySQL + 多实例 + 负载均衡 |
| HTTP 明文 | 当前无 HTTPS，token 与密码明文传输，正式发布前必须补上 |
| 支付未接入 | `/pay/notify` 为预留实现，只能管理员后台手动确认订单 |
| AI 默认 mock | 生产必须配真实 provider 与 Key |
