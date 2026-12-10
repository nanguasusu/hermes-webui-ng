#!/usr/bin/env bash
# 检查「仓库里写的」与「机器上跑的」是否一致，并跑端到端探活。
#   用法：./deploy/browser-stream/check.sh    （外部探活需要网络，离线时只影响最后一项）
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
ETC=/etc/hermes-browser-proxy
UNIT_DIR=/etc/systemd/system
SERVICES=(xvfb99 selkies-screen hermes-browser-proxy)
fail=0

ok()  { printf '  \033[32m✓\033[0m %s\n' "$*"; }
bad() { printf '  \033[31m✗\033[0m %s\n' "$*"; fail=1; }

pair() { # src dst label
  local src=$1 dst=$2 label=$3
  if [[ ! -f $dst ]]; then bad "$label 缺失：$dst"
  elif cmp -s "$src" "$dst"; then ok "$label 一致"
  else bad "$label 漂移：仓库与 $dst 不同（跑 install.sh）"
  fi
}

echo "一、文件一致性（仓库 ↔ 机器）"
pair "$HERE/nginx.conf"       "$ETC/nginx.conf"       "nginx.conf"
pair "$HERE/auth.js"          "$ETC/auth.js"          "auth.js"
pair "$HERE/upstream-auth.py" "$ETC/upstream-auth.py" "upstream-auth.py"
for asset in "$HERE"/skin/*.css "$HERE"/skin/*.js; do
  [[ -f $asset ]] || continue
  pair "$asset" "$ETC/skin/$(basename "$asset")" "skin/$(basename "$asset")"
done
for svc in "${SERVICES[@]}"; do
  pair "$HERE/systemd/$svc.service" "$UNIT_DIR/$svc.service" "$svc.service"
done

echo "二、服务状态"
for svc in "${SERVICES[@]}"; do
  if systemctl is-active --quiet "$svc"; then ok "$svc"; else bad "$svc 未运行"; fi
done
systemctl is-enabled --quiet hermes-webui && ok "hermes-webui enabled" || bad "hermes-webui 未 enable（重启会掉）"

echo "三、端口与内部探活"
for port in 8787 16083 16084 9334; do
  if ss -ltn "sport = :$port" 2>/dev/null | grep -q LISTEN; then ok "端口 $port 监听"; else bad "端口 $port 无监听"; fi
done

[[ -e $ETC/mobile-mode.mjs ]] && bad "mobile-mode.mjs 仍残留" || ok "手机版控制器已清理"
[[ -e $UNIT_DIR/hermes-browser-mode.service ]] && bad "hermes-browser-mode.service 仍残留" || ok "手机版服务单元已清理"

proxy_code=$(curl -s -o /dev/null -w '%{http_code}' -m 8 http://127.0.0.1:16084/browser-view/ || true)
if [[ $proxy_code == 401 ]]; then ok "反代未登录返回 401（鉴权生效）"
else bad "反代返回 $proxy_code（期望 401）"; fi

status_code=$(curl -s -o /dev/null -w '%{http_code}' -m 8 http://127.0.0.1:16084/browser-view/status || true)
if [[ $status_code == 401 ]]; then ok "状态端点未登录返回 401（鉴权生效）"
elif [[ $status_code == 404 ]]; then bad "状态端点 404（nginx 里没这条 location，跑 install.sh）"
else bad "状态端点返回 $status_code（期望 401）"; fi

skin_code=$(curl -s -o /dev/null -w '%{http_code}' -m 8 http://127.0.0.1:16084/browser-view/_skin/fill.css || true)
if [[ $skin_code == 401 ]]; then ok "串流皮肤资源受鉴权保护（401）"
elif [[ $skin_code == 404 ]]; then bad "串流皮肤 404（nginx 缺 /browser-view/_skin/ location，跑 install.sh）"
else bad "串流皮肤返回 $skin_code（期望 401）"; fi

if grep -q "sub_filter '</body>'" "$ETC/nginx.conf"; then ok "nginx 已配置皮肤注入（sub_filter）"
else bad "nginx 未配置皮肤注入（sub_filter）"; fi

life_body=$(curl -s -m 5 --unix-socket /run/chrome-lifecycle/control.sock http://x/status || true)
if [[ $life_body == *'"running"'* ]]; then ok "生命周期状态可读：$life_body"
else bad "生命周期状态无响应：${life_body:-<空>}（面板圆点会一直是灰的）"; fi

if curl -s -m 5 http://127.0.0.1:9334/json/version | grep -q webSocketDebuggerUrl; then
  ok "Chrome CDP 可达"
else bad "Chrome CDP 不可达"; fi

echo "四、外部入口（依赖 CF 隧道）"
ext_code=$(curl -s -o /dev/null -w '%{http_code}' -m 12 https://hermes.nnann.cc/browser-view/ || true)
case $ext_code in
  401) ok "公网 /browser-view/ 401（未登录被拦，符合预期）" ;;
  000|'') bad "公网不可达（隧道或 DNS 问题，不影响本机使用）" ;;
  *) bad "公网返回 $ext_code" ;;
esac

echo
if (( fail )); then echo "结果：有问题（见上方 ✗）"; exit 1; fi
echo "结果：全部通过"
