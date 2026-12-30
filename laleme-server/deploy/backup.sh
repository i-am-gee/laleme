#!/usr/bin/env bash
# 拉了么 · 每日全量备份（服务端代码 + MySQL 全库）
# 独立备份区：/var/backups/laleme/YYYY-MM-DD/{code.tar.gz,db.sql.gz,SHA256SUMS}
# 保留最近 30 天；成功后经 /etc/laleme-alert.env 的 WEBHOOK_URL 推送消息。
#
# 自测可调（不影响线上）：
#   BACKUP_ROOT=/tmp/test BACKUP_DRY_RUN=1 bash backup.sh
#   BACKUP_KEEP_DAYS / BACKUP_WEBHOOK / BACKUP_APP_DIR / BACKUP_ENV_FILE /
#   BACKUP_ALERT_ENV / BACKUP_LOG

set -uo pipefail
umask 077

APP_DIR="${BACKUP_APP_DIR:-/opt/laleme-server}"
ROOT="${BACKUP_ROOT:-/var/backups/laleme}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-30}"
LOG="${BACKUP_LOG:-/var/log/laleme-backup.log}"
ENV_FILE="${BACKUP_ENV_FILE:-/etc/laleme-server.env}"
ALERT_ENV="${BACKUP_ALERT_ENV:-/etc/laleme-alert.env}"
DRY_RUN="${BACKUP_DRY_RUN:-0}"

[[ "$KEEP_DAYS" =~ ^[0-9]+$ && "$KEEP_DAYS" -ge 1 ]] || KEEP_DAYS=30
mkdir -p "$(dirname "$LOG")" 2>/dev/null || true

log() {
  printf '%s %s\n' "$(date '+%F %T')" "$*" >> "$LOG" 2>/dev/null || true
}

notify() {
  local msg="$1"
  [[ "$DRY_RUN" == "1" ]] && { log "dry-run 跳过推送"; return 0; }
  local url="${BACKUP_WEBHOOK:-${WEBHOOK_URL:-}}"
  if [[ -z "$url" ]]; then
    log "未配置 WEBHOOK_URL，跳过推送"
    return 0
  fi
  local payload resp
  payload=$(printf '%s' "$msg" | python3 -c 'import json,sys; print(json.dumps({"msgtype":"text","text":{"content":sys.stdin.read()}}))' 2>/dev/null)
  if [[ -z "$payload" ]]; then
    log "推送失败：消息编码失败"
    return 1
  fi
  resp=$(curl -s -m 10 -X POST "$url" -H 'content-type: application/json' -d "$payload" 2>/dev/null)
  if echo "$resp" | grep -q '"errcode":0'; then
    log "推送成功"
    return 0
  fi
  log "推送失败：${resp:-无响应}"
  return 1
}

fail() {
  local reason="$1"
  log "备份失败：$reason"
  notify "【拉了么】每日备份失败
时间：$(date '+%F %T')
原因：${reason}" || true
  exit 1
}

[[ -d "$APP_DIR" ]] || fail "代码目录不存在：${APP_DIR}"
[[ -f "$ENV_FILE" ]] || fail "缺少环境配置：${ENV_FILE}"
# shellcheck disable=SC1090
. "$ENV_FILE"
[[ -f "$ALERT_ENV" ]] && . "$ALERT_ENV"

: "${DB_USER:?DB_USER 未配置}"
: "${DB_NAME:?DB_NAME 未配置}"
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-3306}"

mkdir -p "$ROOT" || fail "无法创建备份根目录：${ROOT}"
chmod 700 "$ROOT" 2>/dev/null || true

DAY="$(date +%F)"
STAMP="$(date '+%F %T')"
STAGE="$ROOT/.tmp-${DAY}-$$"
FINAL="$ROOT/$DAY"
rm -rf -- "$STAGE"
mkdir -p "$STAGE" || fail "无法创建临时目录"
trap 'rm -rf -- "$STAGE"' EXIT

# 1) 全量代码（含 src / test / deploy / package*.json，排除 node_modules 依赖）
if ! tar --exclude='./node_modules' -czf "$STAGE/code.tar.gz" -C "$APP_DIR" . ; then
  fail "代码打包失败"
fi
tar -tzf "$STAGE/code.tar.gz" >/dev/null 2>&1 || fail "代码包校验失败"
[[ -s "$STAGE/code.tar.gz" ]] || fail "代码包为空"

# 2) 全量数据库（一致性快照，含存储过程/触发器）
if ! MYSQL_PWD="${DB_PASSWORD:-}" mysqldump -h"$DB_HOST" -P"$DB_PORT" -u"$DB_USER" \
  --no-tablespaces --single-transaction --quick --routines --triggers \
  "$DB_NAME" 2>>"$LOG" | gzip -9 > "$STAGE/db.sql.gz"; then
  fail "数据库导出失败"
fi
gzip -t "$STAGE/db.sql.gz" 2>/dev/null || fail "数据库备份压缩包损坏"
zcat "$STAGE/db.sql.gz" 2>/dev/null | tail -5 | grep -q 'Dump completed' || fail "数据库备份不完整（缺少结束标记）"
[[ -s "$STAGE/db.sql.gz" ]] || fail "数据库备份为空"

# 3) 校验和
( cd "$STAGE" && sha256sum code.tar.gz db.sql.gz > SHA256SUMS ) || fail "生成校验和失败"

# 4) 落盘（只在校验通过后替换当天目录，失败不破坏上一份）
rm -rf -- "$FINAL"
mv -- "$STAGE" "$FINAL" || fail "备份落盘失败：${FINAL}"
trap - EXIT

# 5) 保留最近 KEEP_DAYS 天（含今天），按日期目录名清理
cutoff="$(date -d "-$((KEEP_DAYS - 1)) days" +%F)"
pruned=0
for d in "$ROOT"/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]; do
  [[ -d "$d" ]] || continue
  name="$(basename "$d")"
  if [[ "$name" < "$cutoff" ]]; then
    rm -rf -- "$d" && pruned=$((pruned + 1))
  fi
done
count="$(find "$ROOT" -mindepth 1 -maxdepth 1 -type d -name '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' | wc -l | tr -d ' ')"

code_sz="$(du -h "$FINAL/code.tar.gz" | cut -f1)"
db_sz="$(du -h "$FINAL/db.sql.gz" | cut -f1)"
log "备份完成 code=${code_sz} db=${db_sz} 保留=${count}份 清理=${pruned} 路径=${FINAL}"

# 6) 推送成功消息（失败只记日志，不影响备份结果）
notify "【拉了么】每日备份成功
时间：${STAMP}
代码：code.tar.gz（${code_sz}）
数据库：db.sql.gz（${db_sz}）
保留：最近 ${KEEP_DAYS} 天（当前 ${count} 份）
位置：${FINAL}" || true

exit 0
