#!/usr/bin/env bash
# 检查 Chrome 生命周期层：仓库↔机器一致性、服务、端口归属、模式与租约。
#   ./deploy/chrome-lifecycle/check.sh            只读检查
#   ./deploy/chrome-lifecycle/check.sh --wake-test 额外验证「休眠后被连接唤醒」
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ETC=/etc/chrome-lifecycle
UNIT_DIR=/etc/systemd/system
CONF=/etc/chrome-lifecycle.conf
SOCK=/run/chrome-lifecycle/control.sock
wake_test=0
[[ ${1:-} == --wake-test ]] && wake_test=1
fail=0

ok()  { printf '  \033[32m✓\033[0m %s\n' "$*"; }
bad() { printf '  \033[31m✗\033[0m %s\n' "$*"; fail=1; }

pair() {
  local src=$1 dst=$2 label=$3
  if [[ ! -f $dst ]]; then bad "$label 缺失：$dst"
  elif cmp -s "$src" "$dst"; then ok "$label 一致"
  else bad "$label 漂移：跑 install.sh"
  fi
}

echo "一、文件一致性"
pair "$HERE/wake-proxy.py" "$ETC/wake-proxy.py" "wake-proxy.py"
pair "$HERE/lifecycle.py"  "$ETC/lifecycle.py"  "lifecycle.py"
for svc in chrome-me chrome-wake chrome-lifecycle; do
  pair "$HERE/systemd/$svc.service" "$UNIT_DIR/$svc.service" "$svc.service"
done
[[ -f $CONF ]] && ok "chrome-lifecycle.conf" || bad "缺少 $CONF"
pair "$HERE/chrome-desktop" /usr/local/bin/chrome-desktop "chrome-desktop 启动器"
for f in /root/.local/share/applications/google-chrome.desktop /root/Desktop/google-chrome.desktop; do
  if [[ ! -f $f ]]; then bad "缺少桌面入口 $f"
  elif grep -q '^Exec=/usr/bin/google-chrome-stable' "$f"; then bad "$f 仍指向默认 profile（会没有登录态）"
  elif grep -q '^Exec=/usr/local/bin/chrome-desktop' "$f"; then ok "$f 走 chrome-desktop"
  else bad "$f 的 Exec 不符合预期"
  fi
done

echo "二、服务"
for svc in chrome-lifecycle chrome-wake; do
  systemctl is-active --quiet "$svc" && ok "$svc" || bad "$svc 未运行"
done
systemctl is-enabled --quiet chrome-lifecycle && ok "chrome-lifecycle enabled" || bad "chrome-lifecycle 未 enable"
systemctl is-enabled --quiet chrome-wake && ok "chrome-wake enabled" || bad "chrome-wake 未 enable"

mode=$(awk -F= '/^MODE=/{print $2}' "$CONF" 2>/dev/null)
idle=$(awk -F= '/^IDLE_MINUTES=/{print $2}' "$CONF" 2>/dev/null)
running=$(systemctl is-active chrome-me 2>/dev/null || true)
echo "  模式：${mode:-?}（空闲 ${idle:-?} 分钟） Chrome：${running:-unknown}"
if [[ $mode == manual ]]; then
  systemctl is-enabled --quiet chrome-me && bad "manual 模式下 chrome-me 仍 enabled（开机会自动起）" || ok "chrome-me 未设开机自启"
fi
if (( ${idle:-0} > 0 )); then
  ok "空闲回收已启用（${idle} 分钟）"
else
  ok "空闲回收关闭：Chrome 是否关闭由你决定"
fi

echo "三、端口归属（9334 必须是代理，不是 Chrome）"
owner934=$(ss -ltnpH 'sport = :9334' 2>/dev/null | grep -o 'users:(("[^"]*"' | head -1 | cut -d'"' -f2)
if [[ -z $owner934 ]]; then bad "9334 无监听（browser_exec 会连不上）"
elif [[ $owner934 == python* ]]; then ok "9334 由唤醒代理持有（$owner934）"
else bad "9334 被 $owner934 占用，应为唤醒代理"; fi

if [[ $running == active ]]; then
  owner935=$(ss -ltnpH 'sport = :9335' 2>/dev/null | grep -o 'users:(("[^"]*"' | head -1 | cut -d'"' -f2)
  [[ $owner935 == chrome ]] && ok "9335 由 Chrome 持有" || bad "9335 持有者异常：${owner935:-无}"
else
  ok "Chrome 休眠中（9335 未监听属正常）"
fi

echo "四、控制端点"
status=$(curl -s -m 5 --unix-socket "$SOCK" http://x/status || true)
if [[ $status == *'"mode"'* ]]; then ok "GET /status：$status"
else bad "控制端点无响应：${status:-<空>}"; fi

if (( wake_test )); then
  echo "五、唤醒测试（会先停掉 Chrome）"
  before=$(curl -s -m 5 http://127.0.0.1:9334/json/version | grep -o '"Browser": *"[^"]*"' || true)
  if [[ -n $before ]]; then ok "唤醒前 CDP 可达：$before"; else bad "唤醒前 CDP 不可达（代理本身有问题）"; fi
  systemctl stop chrome-me
  sleep 1
  [[ $(systemctl is-active chrome-me) == inactive ]] && ok "已停掉 Chrome" || bad "停不掉 Chrome"
  t0=$(date +%s%N)
  after=$(curl -s -m 20 http://127.0.0.1:9334/json/version | grep -o '"Browser": *"[^"]*"' || true)
  t1=$(date +%s%N)
  if [[ -n $after ]]; then ok "连接后自动唤醒：$(( (t1-t0)/1000000 )) ms，$after"
  else bad "连接 9334 未能唤醒 Chrome"; fi
fi

echo
if (( fail )); then echo "结果：有问题（见上方 ✗）"; exit 1; fi
echo "结果：全部通过"
