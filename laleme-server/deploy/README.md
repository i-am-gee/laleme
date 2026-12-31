# 部署手册

> 本手册中的 `<SERVER_IP>`、`<DEPLOY_KEY>`、`<API_DOMAIN>` 为占位符：真实 IP、SSH 密钥与域名只保存在部署机和密码管理器里，不要提交回仓库。

**环境**：Ubuntu 22.04（OpenSSH 8.9p1）　**服务**：Node + MySQL + nginx　**代码**：`/opt/laleme-server`

---

## 零、两个必须先解决的阻断项

### 1）小程序正式版不能用 IP + HTTP

微信小程序 `wx.request` 只认 **HTTPS + 已备案域名**，并且域名要填进「开发管理 → 服务器域名 → request 合法域名」。IP 地址不能作为合法域名。

所以：

| 阶段 | 能否用 IP | 做法 |
|---|---|---|
| 开发者工具 / 体验版 | 能 | 勾「不校验合法域名」，直连 `http://<SERVER_IP>:3000` |
| 正式版 | **不能** | 必须有域名 + 备案 + HTTPS 证书 |

**域名路径**：域名 A 记录指向 <SERVER_IP> → 签证书。

> **签证书不能走 `certbot --nginx`（HTTP-01）。** 这台机器上，云厂商对未接入备案的域名在 80 端口直接返回 403，
> ACME 的 HTTP 校验必然失败。实测 443 的 TLS 握手不受影响，因此改用 **TLS-ALPN-01**，脚本已内置该路径。

> 备案要求服务器在腾讯云且有余量：现在这台机器就满足条件，别先解绑。

### 2）安全组要收口

默认安全组常把端口放得很宽。上线前请确认只放行 **22 / 80 / 443**，MySQL 的 3306 绝不能对公网开放（脚本里数据库只监听 127.0.0.1）。

---

## 一、先把部署公钥装上（一次性）

本机生成部署专用密钥（私钥留在本机 `~/.ssh/`，不要入库、不要外发）：

```bash
ssh-keygen -t ed25519 -f ~/.ssh/<DEPLOY_KEY> -C "laleme-deploy"
```

在腾讯云控制台点「登录」（网页终端），把上面生成的 `~/.ssh/<DEPLOY_KEY>.pub` 内容贴进服务器：

```bash
mkdir -p ~/.ssh && chmod 700 ~/.ssh
echo "<粘贴 <DEPLOY_KEY>.pub 的内容>" >> ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
```

并在服务器启用仅密钥登录（写入 `/etc/ssh/sshd_config.d/99-hardening.conf` 后 `systemctl reload ssh`）：

```
PermitRootLogin prohibit-password
PasswordAuthentication no
PubkeyAuthentication yes
```

装好之后，本机即可免密执行：

```bash
ssh -i ~/.ssh/<DEPLOY_KEY> root@<SERVER_IP>
```

---

## 二、上传代码并安装

```bash
# 本机
scp -i ~/.ssh/<DEPLOY_KEY> -r laleme-server root@<SERVER_IP>:/opt/

# 服务器
ssh -i ~/.ssh/<DEPLOY_KEY> root@<SERVER_IP>
bash /opt/laleme-server/deploy/install.sh            # 无域名：只起服务，监听 127.0.0.1:3000
bash /opt/laleme-server/deploy/install.sh api.xxx.com  # 有域名：同时配 nginx + 证书
```

脚本做七件事：装 nginx/mysql/node20 → 建库建账号（随机密码写进 `/etc/laleme-server.env`，权限 600）→ `npm install` → 写 systemd 单元 → 起服务并自检 `/api/health` → 配 nginx 反代 → 申请证书。

---

## 二·补、配置小程序密钥（必做）

服务端用 `wx.login` 的 code 换 openid，需要 AppID 与 AppSecret：

```bash
ssh -i ~/.ssh/<DEPLOY_KEY> root@<SERVER_IP>
# AppID 已写入，只需补 AppSecret（在公众平台「开发管理 → 开发设置」里重置后复制）
sed -i 's|^WX_SECRET=.*|WX_SECRET=你的AppSecret|' /etc/laleme-server.env
systemctl restart laleme-server
```

> 身份鉴权已从「信任 X-WX-OPENID 头」改为「微信登录 + 服务端签名令牌」。
> 原因是自建服务器上任何客户端都能伪造该头，等于任何人可冒充任意用户。

## 三、验证

```bash
systemctl status laleme-server
curl http://127.0.0.1:3000/api/health          # {"ok":true,"driver":"mysql"}
curl https://<域名>/api/health                  # 经 nginx + 证书
tail -f /var/log/laleme-server.log
```

---

## 四、小程序端切换

小程序启动后，在 `storage` 里写一次配置（或在代码里写死默认值）：

```js
wx.setStorageSync('laleme_cloud', {
  enabled: true,
  mode: 'http',                    // 直连模式（含 https）
  baseUrl: 'https://api.xxx.com',  // 没域名前：http://<SERVER_IP>:3000 + 开发者工具关校验
  cursor: 0,
  lastSync: 0,
});
```

然后在「我的 → 云同步」打开开关，首次会弹窗说明并全量上传。

---

## 四·补、告警与体检

每 5 分钟自动体检一次（`systemctl list-timers 'laleme-*'` 可看下次时间）：

| 检查项 | 触发条件 |
|---|---|
| 三个服务是否在跑 | `laleme-server` / `nginx` / `mysql` 任一不是 active |
| 接口可用性 | `/api/health` 无响应或 `driver` 不是 mysql |
| 磁盘 / 内存 | 磁盘 ≥85% 或可用内存 <80MB |
| 证书 | 剩余 <7 天；另检查 443 是否仍返回 200 |
| 备份 | 最近备份超过 36 小时或没有 |
| 日志 | 5xx 超过 20 条、推送失败超过 50 条（仅提示） |

配置推送（企业微信群机器人）：

```bash
vi /etc/laleme-alert.env
# WEBHOOK_URL=https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxxx
```

不填也可以，告警会写进 `/var/log/laleme-alert.log`。

机制：状态变化时立刻推送；**持续故障每 60 分钟重提醒一次**；恢复时发一条「已恢复」；状态不变且不是故障时不写日志、不推送。

状态文件 `/var/lib/laleme-health.state` 为三段式 `结论|故障起始|上次推送`，第二、三段分别只在状态变化与真正推送时更新——**这是重提醒能工作的前提**（早期版本每次都刷新时间戳，导致长故障只会响一次）。

可调环境变量（调试与自测用）：

| 变量 | 默认 | 用途 |
|---|---|---|
| `HEALTH_URL` | `http://127.0.0.1:3000/api/health` | 改指向一个关闭的端口即可造出 error 状态，无需停真实服务 |
| `HEALTH_REPEAT_SECONDS` | `3600` | 重提醒间隔 |
| `HEALTH_DRY_RUN` | `0` | 设 1 则只写日志、不推群 |
| `STATE_FILE` / `ALERT_LOG` | `/var/lib/laleme-health.state` / `/var/log/laleme-alert.log` | 沙箱测试时改到 `/tmp`，不影响线上状态 |

自测示例（不打扰群）：

```bash
env STATE_FILE=/tmp/t.state ALERT_LOG=/tmp/t.log HEALTH_DRY_RUN=1 \
  HEALTH_URL=http://127.0.0.1:9 HEALTH_REPEAT_SECONDS=1 \
  /usr/local/bin/laleme-healthcheck.sh
```

## 五、日常运维

| 事项 | 命令 |
|---|---|
| 看状态 | `systemctl status laleme-server` |
| 重启 | `systemctl restart laleme-server` |
| 看日志 | `tail -f /var/log/laleme-server.log` |
| 改配置 | 编辑 `/etc/laleme-server.env` 后重启 |
| 手动立即备份 | `systemctl start laleme-backup.service`（日志 `/var/log/laleme-backup.log`） |
| 查看备份 | `ls -la /var/backups/laleme/`（最近 30 天） |
| 续证书 | 无需手工：`acme.sh` 已装 cron（每天 4 次检查），到期前自动续；续期会先停 nginx 独占 443，签完自动拉起 |

## 每日全量备份（`laleme-backup.timer`，每天 03:30 Asia/Shanghai）

- 独立备份区：`/var/backups/laleme/YYYY-MM-DD/`（root 700，和 `/opt`、`/root` 分开），每天一份：
  - `code.tar.gz`：`/opt/laleme-server` 全量代码（src / test / deploy / package 等，排除 `node_modules`）
  - `db.sql.gz`：MySQL 全库一致性快照（`mysqldump --single-transaction --no-tablespaces --routines --triggers`，gzip）
  - `SHA256SUMS`：上面两个文件的校验和
- 保留最近 **30 天**（按日期目录清理，先校验成功再替换当天目录，失败不会破坏已有备份）。
- 备份成功后通过 `/etc/laleme-alert.env` 的 `WEBHOOK_URL`（现有企业微信/WorkBuddy 机器人通道）推送一条成功消息；失败也会推送原因。推送失败只记日志，不影响备份。
- 体检脚本检查该目录最新 `db.sql.gz` 是否超过 36 小时，并把缺代码包记为警告。
- 旧的 `/etc/cron.daily/laleme-backup`（只备份数据库到 `/root`、保留 14 天、不推送）已停用，避免重复备份。

安装/恢复定时器（新服务器）：

```bash
install -m 755 /opt/laleme-server/deploy/backup.sh /usr/local/bin/laleme-backup.sh
cp /opt/laleme-server/deploy/laleme-backup.service /opt/laleme-server/deploy/laleme-backup.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now laleme-backup.timer
systemctl list-timers laleme-backup.timer
```

---

## 五、更新服务端代码（必做，别只发小程序端）

小程序端发新版后，如果 `laleme-server/src` 也有改动，必须同步更新生产，否则新接口会 404（2026-12-30 曾因生产停在 12-19 旧代码导致 `/api/pk/view` 404 降级、PK 榜排查绕路）。

```bash
# 本机：备份线上源码后覆盖 src 与 package.json，再重启
ssh -i ~/.ssh/<DEPLOY_KEY> root@<SERVER_IP> 'mkdir -p /root/laleme-backup-$(date +%Y%m%d-%H%M%S) && cp -a /opt/laleme-server/src /opt/laleme-server/package.json /root/laleme-backup-$(date +%Y%m%d-%H%M%S)/'
scp -i ~/.ssh/<DEPLOY_KEY> laleme-server/src/*.js laleme-server/package.json root@<SERVER_IP>:/tmp/ 
ssh -i ~/.ssh/<DEPLOY_KEY> root@<SERVER_IP> 'cp /tmp/*.js /opt/laleme-server/src/ && cp /tmp/package.json /opt/laleme-server/ && chown -R www-data:www-data /opt/laleme-server/src /opt/laleme-server/package.json && systemctl restart laleme-server && sleep 2 && systemctl is-active laleme-server && curl -sS http://127.0.0.1:3000/api/health'

# 验证新接口不是 404（用真实令牌，避免对生产账号做任何写操作）
curl -sS -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer <TOKEN>" https://<API_DOMAIN>/api/pk/view
```

> 注意：测试/联调不要用生产账号调用 `/api/pk/leave`、自动推进清理任务或 `/api/account`；这些会真实修改生产数据。

## 六、已知限制

- 服务端是单机部署，没有做高可用；挂了会影响同步，但**不影响本地记录**（本地优先）
- 没有做限流与防刷；用户量上来之前够用，之后要在 nginx 层加 `limit_req`
- MySQL 与应用同机，内存紧张时优先看 `free -m`，2G 机器建议把 `innodb_buffer_pool_size` 调到 256M
