#!/usr/bin/env bash
# 安装 Chrome 生命周期层（唤醒代理 + 租约守护 + 模式切换）。
# 幂等：内容一致不重装，不重启无变化的服务。
#   用法：sudo ./deploy/chrome-lifecycle/install.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ETC=/etc/chrome-lifecycle
UNIT_DIR=/etc/systemd/system
CONF=/etc/chrome-lifecycle.conf
SERVICES=(chrome-lifecycle chrome-wake chrome-me)

die() { printf '错误: %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "请用 root 运行：sudo $0"
[[ -x /usr/bin/python3 ]] || die "缺少 python3"
[[ -x /usr/bin/google-chrome ]] || die "缺少 Google Chrome"
[[ -x /usr/bin/ss ]] || die "缺少 iproute2（ss 命令用于统计连接）"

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
sync_file "$HERE/wake-proxy.py" "$ETC/wake-proxy.py" 0644 wake-proxy.py
sync_file "$HERE/lifecycle.py"  "$ETC/lifecycle.py"  0644 lifecycle.py

for svc in "${SERVICES[@]}"; do
  sync_file "$HERE/systemd/$svc.service" "$UNIT_DIR/$svc.service" 0644 "$svc.service"
done

# 配置文件只在缺失时初始化，避免覆盖已切换的模式。
if [[ -f $CONF ]]; then
  printf '  = %s\n' "chrome-lifecycle.conf"
else
  install -o root -g root -m 0644 "$HERE/chrome-lifecycle.conf" "$CONF"
  printf '  + %s\n' "chrome-lifecycle.conf"
  CHANGED+=("chrome-lifecycle.conf")
fi

install -o root -g root -m 0755 "$HERE/chrome-mode" /usr/local/bin/chrome-mode
install -o root -g root -m 0755 "$HERE/chrome-desktop" /usr/local/bin/chrome-desktop

# 桌面和菜单入口统一走 chrome-desktop，避免点开一个没有登录态的默认 profile。
# 注意：装包钩子会把 /usr/share/applications 的 .desktop 重新复制到桌面，届时再跑一次本脚本即可。
ensure_desktop_entry() {
  local src=/usr/share/applications/google-chrome.desktop
  local user=/root/.local/share/applications/google-chrome.desktop
  [[ -f $src ]] || return 0
  install -d -m 0755 /root/.local/share/applications
  [[ -f $user ]] || install -o root -g root -m 0755 "$src" "$user"
  local f
  for f in "$user" /root/Desktop/google-chrome.desktop; do
    [[ -f $f ]] || continue
    sed -i \
      -e 's|^Exec=/usr/bin/google-chrome-stable --no-sandbox %U$|Exec=/usr/local/bin/chrome-desktop %U|' \
      -e 's|^Exec=/usr/bin/google-chrome-stable --no-sandbox$|Exec=/usr/local/bin/chrome-desktop|' \
      -e 's|^Exec=/usr/bin/google-chrome-stable --no-sandbox --incognito$|Exec=/usr/local/bin/chrome-desktop --incognito|' "$f"
  done
}
ensure_desktop_entry

if (( ${#CHANGED[@]} == 0 )); then
  echo "已是最新，没有重启任何服务。"
  exit 0
fi

systemctl daemon-reload
systemctl enable chrome-lifecycle chrome-wake >/dev/null 2>&1 || true

# 端口从 9334 换到 9335：先停掉旧 Chrome，否则唤醒代理绑不上 9334。
if has chrome-me.service && systemctl is-active --quiet chrome-me; then
  systemctl stop chrome-me
fi

has lifecycle.py && systemctl restart chrome-lifecycle
has wake-proxy.py && systemctl restart chrome-wake
has chrome-lifecycle.service && systemctl restart chrome-lifecycle
has chrome-wake.service && systemctl restart chrome-wake

# 常驻模式立刻拉起；休眠模式留给第一次连接唤醒。
if grep -q '^MODE=resident' "$CONF"; then
  systemctl start chrome-me
fi

# 开机自启跟随模式：手动模式下 Chrome 不该被自动拉起。
if grep -q '^MODE=manual' "$CONF"; then
  systemctl disable chrome-me >/dev/null 2>&1 || true
else
  systemctl enable chrome-me >/dev/null 2>&1 || true
fi

systemctl start chrome-lifecycle chrome-wake
echo "完成。验证：$HERE/check.sh"
