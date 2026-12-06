#!/bin/bash
# R595：云端 DSH 升级脚本（幂等、可回滚）。
#
# 为什么要有：2026-12-06 那次从 0.2.2-rc.5 升到 0.2.3-alpha.4 是手工做的——
# 装宿主、对齐 profile 依赖、重装 file: 插件、重启、验几个端点，步骤一多就会漏。
# 这次升级暴露的坑也写在这里，下次不用重新踩：
#   1) 宿主与 profile 的 @deepseek-ai/dsh-base | dsh-web-app 版本必须一致；
#   2) profile 的 @kpeace/* 是 file: 依赖的**拷贝**，必须删掉重装才生效；
#   3) 0.2.3 起宿主对未声明 auth 的路由默认 required，插件必须显式 anonymous；
#   4) 升级前先停世界，避免带着 ticker 换二进制。
set -euo pipefail

HOST=${HOST:-gundam00}
TARGET=${1:-0.2.3-alpha.4}
ROOT=/mnt/data/xcity-cloud
PROFILE="$ROOT/home/profiles/xcity-cloud"

echo "[1/6] 停世界（避免带 ticker 换二进制）"
ssh -o BatchMode=yes "$HOST" "curl -s -m 8 -X POST http://127.0.0.1:7799/agent-world/api/lifecycle -H 'content-type: application/json' -d '{\"action\":\"stop\"}'" >/dev/null 2>&1 || true

echo "[2/6] 备份并安装宿主 $TARGET"
ssh -o BatchMode=yes "$HOST" "set -e
  cd $ROOT
  export PATH=$ROOT/node/bin:\$PATH
  STAMP=\$(date +%H%M%S)
  cp -a package.json package.json.bak-\$STAMP
  [ -f package-lock.json ] && cp -a package-lock.json package-lock.json.bak-\$STAMP || true
  [ -d node_modules ] && mv node_modules node_modules.bak-\$STAMP
  npm i @deepseek-ai/dsh@$TARGET --no-audit --no-fund 2>&1 | tail -2
  ./node_modules/.bin/dsh --version"

echo "[3/6] 对齐 profile 依赖并重装 file: 插件"
ssh -o BatchMode=yes "$HOST" "set -e
  cd $PROFILE
  export PATH=$ROOT/node/bin:\$PATH
  cp -a package.json package.json.bak-\$(date +%H%M%S)
  npm pkg set dependencies.@deepseek-ai/dsh-base=$TARGET dependencies.@deepseek-ai/dsh-web-app=$TARGET
  rm -rf node_modules/@kpeace
  pnpm install --silent 2>&1 | tail -2
  node -e \"const p=require('./package.json');console.log(JSON.stringify(p.dependencies))\""

echo "[4/6] 重启"
ssh -o BatchMode=yes "$HOST" "$ROOT/start.sh 2>&1 | tail -3"

echo "[5/6] 冒烟（不启世界、不花钱）"
bash "$(dirname "$0")/cloud-smoke.sh"

echo "[6/6] 插件路由鉴权（0.2.3 起默认 required，必须是 200）"
for p in /agent-world/api/health /xcity-monitor/api/health; do
  printf "%-28s" "$p"
  curl -s -m 10 -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:7799$p"
done

echo
echo "完成。回滚：把 $ROOT/node_modules.bak-* 搬回 node_modules，profile 的 package.json.bak-* 搬回，再跑 start.sh。"
