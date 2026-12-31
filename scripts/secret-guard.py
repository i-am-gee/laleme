#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""敏感信息守卫（零依赖）。

用法：
  scripts/secret-guard.py --staged   # pre-commit：扫暂存区
  scripts/secret-guard.py --all      # pre-push：扫 HEAD 已提交树
  脚本自身、.githooks/、.workbuddy/ 不参与扫描；二进制/图片跳过。

拦截项：
  1. 公网 IPv4（排除回环/私网/CGNAT/文档示例/组播等保留段）
  2. 私钥块（-----BEGIN ... PRIVATE KEY-----）
  3. SSH 公钥（ssh-ed25519 / ssh-rsa / ssh-dss + AAAA 开头）
  4. AKIA 访问密钥、ghp_/gho_/ghu_/ghs_/ghr_ 令牌、JWT
  5. 企业微信 webhook 真实 key
  6. 真实密钥赋值（WX_SECRET / TOKEN_SECRET / DB_PASSWORD / MYSQL_PWD /
     CRON_SECRET / API_KEY / APPSECRET 后跟长字面量；环境变量引用、
     占位符、test* 值放行）

命中时打印文件:行号 与规则名，退出码 1 阻止提交/推送。
"""
import os
import re
import subprocess
import sys

BINARY_EXT = (
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp',
    '.ttf', '.otf', '.woff', '.woff2', '.zip', '.gz', '.tgz',
    '.mp3', '.mp4', '.m4a', '.pdf',
)
SKIP_EXACT = ('scripts/secret-guard.py',)
SKIP_PREFIX = ('.githooks/', '.workbuddy/', 'docs/annual-report/', 'docs/annual-rank-posters/')

RULES = [
    ('private-key', re.compile(rb'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----')),
    ('ssh-public-key', re.compile(rb'ssh-(?:ed25519|rsa|dss) AAAA[A-Za-z0-9+/=]{20,}')),
    ('aws-access-key', re.compile(rb'AKIA[0-9A-Z]{16}')),
    ('github-token', re.compile(rb'gh[pousr]_[A-Za-z0-9]{36,}')),
    ('jwt', re.compile(rb'eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}')),
    ('wecom-webhook', re.compile(rb'qyapi\.weixin\.qq\.com/cgi-bin/webhook/send\?key=(?!xxxx)[0-9a-fA-F-]{16,}')),
]
ASSIGN_RE = re.compile(
    rb'(WX_SECRET|TOKEN_SECRET|DB_PASSWORD|MYSQL_PWD|CRON_SECRET|API_KEY|APPSECRET)'
    rb'\s*[=:]\s*[\'"]?([^\s\'"#;]{8,})'
)
IPV4_RE = re.compile(
    rb'(?<![0-9.])((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})(?![0-9.])'
)
PLACEHOLDER_HINTS = (
    b'$', b'<', b'{', b'xxxx', b'test', b'example', b'placeholder',
    b'changeme', b'your', b'process.env', b'os.environ', b'env.', b'redacted', b'none', b'null',
)


def is_public_ip(raw):
    try:
        text = raw.decode('ascii') if isinstance(raw, bytes) else raw
        a, b, c, d = [int(x) for x in text.split('.')]
    except Exception:
        return False
    if a in (0, 10, 127) or a >= 224:
        return False
    if a == 100 and 64 <= b <= 127:
        return False
    if a == 169 and b == 254:
        return False
    if a == 172 and 16 <= b <= 31:
        return False
    if a == 192 and b == 168:
        return False
    if a == 192 and b == 0 and c in (0, 2):
        return False
    if a == 198 and b in (18, 19):
        return False
    if a == 198 and b == 51 and c == 100:
        return False
    if a == 203 and b == 0 and c == 113:
        return False
    if a == 255 or b == 255:
        return False
    return True


def scan_bytes(data):
    """返回 [(行号, 规则名)]。"""
    hits = []
    for name, rx in RULES:
        for m in rx.finditer(data):
            hits.append((data.count(b'\n', 0, m.start()) + 1, name))
    for m in ASSIGN_RE.finditer(data):
        value = m.group(2)
        lower = value.lower()
        if any(hint in lower for hint in PLACEHOLDER_HINTS):
            continue
        try:
            value.decode('ascii')
        except UnicodeDecodeError:
            continue
        hits.append((data.count(b'\n', 0, m.start()) + 1, 'secret-assign:' + m.group(1).decode('ascii', 'ignore')))
    for m in IPV4_RE.finditer(data):
        if is_public_ip(m.group(1)):
            hits.append((data.count(b'\n', 0, m.start()) + 1, 'public-ip:' + m.group(1).decode()))
    return hits


def should_skip(path):
    if path in SKIP_EXACT:
        return True
    if any(path.startswith(p) for p in SKIP_PREFIX):
        return True
    return path.lower().endswith(BINARY_EXT)


def git(*args):
    return subprocess.check_output(('git',) + args, stderr=subprocess.DEVNULL)


def collect(mode):
    items = []  # (path, bytes)
    if mode == '--staged':
        names = git('diff', '--cached', '--name-only', '--diff-filter=ACM', '-z').split(b'\0')
        for raw in names:
            if not raw:
                continue
            path = raw.decode('utf-8', 'surrogateescape')
            if should_skip(path):
                continue
            try:
                blob = git('show', ':' + path)
            except subprocess.CalledProcessError:
                continue
            items.append((path, blob))
    else:
        names = git('ls-tree', '-r', '--name-only', '-z', 'HEAD').split(b'\0')
        for raw in names:
            if not raw:
                continue
            path = raw.decode('utf-8', 'surrogateescape')
            if should_skip(path):
                continue
            try:
                blob = git('show', 'HEAD:' + path)
            except subprocess.CalledProcessError:
                continue
            items.append((path, blob))
    return items


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else '--staged'
    if mode not in ('--staged', '--all'):
        print('用法: secret-guard.py --staged | --all', file=sys.stderr)
        return 2
    problems = []
    for path, blob in collect(mode):
        if b'\0' in blob[:8192]:
            continue
        for line, rule in scan_bytes(blob):
            problems.append((path, line, rule))
    if not problems:
        return 0
    print('', file=sys.stderr)
    print('✖ 敏感信息守卫：发现 %d 处疑似不应入库的内容，已阻止。' % len(problems), file=sys.stderr)
    for path, line, rule in problems[:50]:
        print('  %s:%d  [%s]' % (path, line, rule), file=sys.stderr)
    if len(problems) > 50:
        print('  ... 其余 %d 处省略' % (len(problems) - 50), file=sys.stderr)
    print('')
    print('请改用占位符（<SERVER_IP> / <DEPLOY_KEY> / <API_DOMAIN> / <TOKEN>），', file=sys.stderr)
    print('真实值只放部署机环境变量与密码管理器。规则见 CLAUDE.md「敏感信息与脱敏红线」。', file=sys.stderr)
    print('禁止用 --no-verify 绕过。', file=sys.stderr)
    return 1


if __name__ == '__main__':
    sys.exit(main())
