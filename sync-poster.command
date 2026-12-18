#!/usr/bin/env bash
# PosterLab 补丁同步 · macOS 双击封装
# 双击后会在终端里运行 sync-poster.mjs；首次运行会提示输入 PosterLayoutEditor 仓库路径。
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/sync-poster.mjs"

pause_on_error() {
  if [ -t 0 ]; then
    read -r -p "按回车键关闭窗口…" _ || true
  fi
}

if ! command -v node >/dev/null 2>&1; then
  echo "未找到 Node.js。本工具需要 Node.js 22 或更高版本。"
  echo "请先安装：https://nodejs.org（或 brew install node）"
  if command -v osascript >/dev/null 2>&1; then
    osascript -e 'display alert "需要 Node.js 22+" message "请先安装 Node.js（https://nodejs.org），然后重新双击 sync-poster.command。"' >/dev/null 2>&1 || true
  fi
  pause_on_error
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "${NODE_MAJOR:-0}" -lt 22 ]; then
  echo "当前 Node.js 版本过低：$(node -v)（需要 ≥ 22）。"
  pause_on_error
  exit 1
fi

if [ ! -f "$SCRIPT" ]; then
  echo "缺少 $SCRIPT，请把 sync-poster.mjs 与 sync-poster.command 放在同一目录。"
  pause_on_error
  exit 1
fi

node "$SCRIPT" "$@"
CODE=$?

if [ "$CODE" -ne 0 ]; then
  echo ""
  echo "同步失败（退出码 $CODE）。仓库未被改动，或已回滚到原分支。"
  pause_on_error
fi

exit "$CODE"
