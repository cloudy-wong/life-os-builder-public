#!/bin/sh
# life-os user-level installer for Arch Linux (and other Linux distributions). No root required.
# Installs the application into ${XDG_DATA_HOME:-$HOME/.local/share}/life-os/app and a launcher
# into ${XDG_BIN_HOME:-$HOME/.local/bin}/life-os. User data stays in ${XDG_DATA_HOME:-$HOME/.local/share}/life-os.
# Usage: sh platforms/arch/install.sh [--app-dir DIR] [--bin-dir DIR] [--help]
# Upgrade: run this script again (the app directory is replaced; your data is untouched).
# Uninstall: rm -rf <app-dir> <bin-dir>/life-os; delete the data directory only if you want your data gone.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SRC_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/life-os/app"
BIN_DIR="${XDG_BIN_HOME:-$HOME/.local/bin}"

usage() {
  cat <<'EOF'
life-os installer (Arch Linux / Linux, user-level, no root)
用法：sh install.sh [--app-dir DIR] [--bin-dir DIR]
  --app-dir DIR   应用安装目录，默认 ${XDG_DATA_HOME:-$HOME/.local/share}/life-os/app
  --bin-dir DIR   启动器目录，默认 ${XDG_BIN_HOME:-$HOME/.local/bin}
依赖：Node.js >= 20（Arch: sudo pacman -S nodejs，或 yay -S nodejs；运行时不需要 root）。
数据：默认 ${XDG_DATA_HOME:-$HOME/.local/share}/life-os（可用 LIFE_OS_HOME 覆盖）。
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --app-dir) [ $# -ge 2 ] || { echo "--app-dir 需要参数" >&2; exit 2; }; APP_DIR=$2; shift 2 ;;
    --bin-dir) [ $# -ge 2 ] || { echo "--bin-dir 需要参数" >&2; exit 2; }; BIN_DIR=$2; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$1" >&2; usage >&2; exit 2 ;;
  esac
done

if ! command -v node >/dev/null 2>&1; then
  echo "需要 Node.js >= 20，但 PATH 中没有 node。Arch Linux: sudo pacman -S nodejs（或 yay -S nodejs）。" >&2
  exit 1
fi
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
case "$NODE_MAJOR" in ''|*[!0-9]*) NODE_MAJOR=0 ;; esac
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "需要 Node.js >= 20（当前 $(node -v 2>/dev/null || echo unknown)）。Arch Linux: sudo pacman -S nodejs。" >&2
  exit 1
fi
if [ ! -f "$SRC_ROOT/bin/life-os.mjs" ]; then
  echo "找不到源码树（$SRC_ROOT/bin/life-os.mjs）。请在 life-os 源码目录中运行本脚本。" >&2
  exit 1
fi

mkdir -p "$APP_DIR" "$BIN_DIR"
# 升级：替换应用文件，保留同级的用户数据（data.json、journal.ndjson、backups/ 等）。
rm -rf "$APP_DIR"
mkdir -p "$APP_DIR"
for d in bin core features services extensions platforms scripts docs; do
  if [ -d "$SRC_ROOT/$d" ]; then cp -a "$SRC_ROOT/$d" "$APP_DIR/"; fi
done
for f in package.json README.md LICENSE CHANGELOG.md; do
  if [ -f "$SRC_ROOT/$f" ]; then cp -a "$SRC_ROOT/$f" "$APP_DIR/"; fi
done

LAUNCHER="$BIN_DIR/life-os"
cat > "$LAUNCHER" <<EOF
#!/bin/sh
exec node "$APP_DIR/bin/life-os.mjs" "\$@"
EOF
chmod 755 "$LAUNCHER"

mkdir -p "$HOME/.config/life-os" "$HOME/.local/state/life-os"
echo "已安装 life-os"
echo "  启动器: $LAUNCHER"
echo "  应用:   $APP_DIR"
echo "  数据:   ${LIFE_OS_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/life-os}"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "提示：$BIN_DIR 不在 PATH 中。请把 export PATH=\"$BIN_DIR:\$PATH\" 加入 ~/.bashrc 或 ~/.zshrc，然后重新打开终端。" ;;
esac
echo "运行：life-os    （或直接执行 $LAUNCHER）"
echo "升级：再次运行本脚本即可（保留数据）。卸载：rm -rf \"$APP_DIR\" \"$LAUNCHER\"；数据目录请按需自行删除。"
