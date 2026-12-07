#!/usr/bin/env bash
# 安装「浏览器串流」部署层到系统。
# 幂等：内容一致的文件不重装，没有变化的服务不重启（重启 Selkies 会断正在看的画面）。
#   用法：sudo ./deploy/browser-stream/install.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
ETC=/etc/hermes-browser-proxy
UNIT_DIR=/etc/systemd/system
SERVICES=(xvfb99 chrome-me selkies-screen hermes-browser-proxy hermes-browser-mode)

die() { printf '错误: %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "请用 root 运行：sudo $0"
[[ -f /etc/selkies/hermes-password ]] || die "缺少 /etc/selkies/hermes-password（Selkies basic auth 口令）"
[[ -x /usr/bin/node ]] || die "缺少 /usr/bin/node（设备模式控制器运行时要）"
[[ -x /usr/sbin/nginx ]] || die "缺少 /usr/sbin/nginx"
[[ -x /usr/bin/Xvfb ]] || die "缺少 /usr/bin/Xvfb"
[[ -x /usr/bin/google-chrome ]] || die "缺少 Google Chrome"
[[ -d /opt/selkies ]] || die "缺少 /opt/selkies（Selkies 发行包）"

declare -a CHANGED=()

sync_file() { # src dst mode label
  local src=$1 dst=$2 mode=$3 label=$4
  [[ -f $src ]] || die "缺少源文件 $src"
  if [[ -f $dst ]] && cmp -s "$src" "$dst"; then
    [[ $(stat -c %a "$dst") == "$mode" ]] || chmod "$mode" "$dst"
    printf '  = %s\n' "$label"
    return 0
  fi
  install -o root -g root -m "$mode" "$src" "$dst"
  printf '  + %s\n' "$label"
  CHANGED+=("$label")
}

has() {
  local name
  for name in ${CHANGED[@]+"${CHANGED[@]}"}; do
    [[ $name == "$1" ]] && return 0
  done
  return 1
}

echo "同步到 /etc ..."
install -d -m 0755 "$ETC"
sync_file "$HERE/nginx.conf"       "$ETC/nginx.conf"       0644 nginx.conf
sync_file "$HERE/auth.js"          "$ETC/auth.js"          0644 auth.js
sync_file "$HERE/upstream-auth.py" "$ETC/upstream-auth.py" 0644 upstream-auth.py
# 控制器唯一源在仓库 scripts/，这里只负责安装，不要在 /etc 里改。
sync_file "$REPO/scripts/browser-mobile-mode.mjs" "$ETC/mobile-mode.mjs" 0644 mobile-mode.mjs

for svc in "${SERVICES[@]}"; do
  sync_file "$HERE/systemd/$svc.service" "$UNIT_DIR/$svc.service" 0644 "$svc.service"
done

if (( ${#CHANGED[@]} == 0 )); then
  echo "已是最新，没有重启任何服务。"
  exit 0
fi

systemctl daemon-reload
for svc in "${SERVICES[@]}"; do
  systemctl enable --now "$svc" >/dev/null 2>&1 || true
done

# 只动受影响的：nginx 配置可 reload 不断连接，控制器/串流要 restart。
has nginx.conf && systemctl reload hermes-browser-proxy
has auth.js && systemctl reload hermes-browser-proxy
has upstream-auth.py && systemctl restart hermes-browser-proxy
has mobile-mode.mjs && systemctl restart hermes-browser-mode
has xvfb99.service && systemctl restart xvfb99
has chrome-me.service && systemctl restart chrome-me
has selkies-screen.service && systemctl restart selkies-screen
has hermes-browser-proxy.service && systemctl restart hermes-browser-proxy
has hermes-browser-mode.service && systemctl restart hermes-browser-mode

echo "完成。验证：$HERE/check.sh"
