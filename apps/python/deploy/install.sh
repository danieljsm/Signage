#!/usr/bin/env bash
set -euo pipefail

if [[ "$EUID" -ne 0 ]]; then
  printf 'Run this installer with sudo: sudo bash deploy/install.sh\n' >&2
  exit 1
fi

SOURCE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="/opt/signage"
CONFIG_DIR="/etc/signage"
DESKTOP_USER="${SUDO_USER:-}"

if [[ -z "$DESKTOP_USER" || "$DESKTOP_USER" == "root" ]]; then
  read -r -p 'Ubuntu desktop username for kiosk autostart: ' DESKTOP_USER </dev/tty
fi
if ! getent passwd "$DESKTOP_USER" >/dev/null; then
  printf 'Desktop user "%s" does not exist.\n' "$DESKTOP_USER" >&2
  exit 1
fi

apt-get update
if apt-cache show gir1.2-webkit2-4.1 >/dev/null 2>&1; then
  WEBKIT_GIR_PACKAGE="gir1.2-webkit2-4.1"
elif apt-cache show gir1.2-webkit2-4.0 >/dev/null 2>&1; then
  WEBKIT_GIR_PACKAGE="gir1.2-webkit2-4.0"
else
  printf 'No supported WebKitGTK package was found for the desktop manager.\n' >&2
  exit 1
fi
DEBIAN_FRONTEND=noninteractive apt-get install -y \
  python3 python3-venv python3-tk python3-gi python3-gi-cairo \
  gir1.2-gtk-3.0 "$WEBKIT_GIR_PACKAGE" \
  chromium-browser x11-xserver-utils openssl

if ! id signage >/dev/null 2>&1; then
  useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin signage
fi

install -d -o signage -g signage "$APP_DIR"
install -d -o root -g root "$CONFIG_DIR"
cp -a "$SOURCE_DIR/app.py" "$SOURCE_DIR/desktop_app.py" "$SOURCE_DIR/requirements.txt" "$APP_DIR/"
cp -a "$SOURCE_DIR/templates" "$SOURCE_DIR/static" "$SOURCE_DIR/deploy" "$APP_DIR/"
chown -R signage:signage "$APP_DIR"

if [[ ! -x "$APP_DIR/venv/bin/python" ]]; then
  python3 -m venv --system-site-packages "$APP_DIR/venv"
else
  python3 -m venv --upgrade --system-site-packages "$APP_DIR/venv"
fi
"$APP_DIR/venv/bin/pip" install -r "$APP_DIR/requirements.txt"

if [[ ! -f "$CONFIG_DIR/signage.env" ]]; then
  umask 077
  printf 'SIGNAGE_SECRET_KEY=%s\n' "$(openssl rand -hex 32)" > "$CONFIG_DIR/signage.env"
  chmod 600 "$CONFIG_DIR/signage.env"
fi

install -m 644 "$APP_DIR/deploy/signage.service" /etc/systemd/system/signage.service
systemctl daemon-reload
systemctl enable --now signage.service

DESKTOP_HOME="$(getent passwd "$DESKTOP_USER" | cut -d: -f6)"
DESKTOP_GROUP="$(id -gn "$DESKTOP_USER")"
AUTOSTART_DIR="$DESKTOP_HOME/.config/autostart"
install -d -o "$DESKTOP_USER" -g "$DESKTOP_GROUP" "$AUTOSTART_DIR"
install -o "$DESKTOP_USER" -g "$DESKTOP_GROUP" -m 644 \
  "$APP_DIR/deploy/signage-player.desktop" "$AUTOSTART_DIR/signage-player.desktop"
install -m 644 "$APP_DIR/deploy/signage-manager.desktop" /usr/share/applications/signage-manager.desktop

printf '\nSignage server installed and enabled.\n'
printf 'Admin page: http://localhost:8080\n'
printf 'Display:    http://localhost:8080/display\n'
printf 'First-login username: admin. If SIGNAGE_ADMIN_PASSWORD is not set in %s/signage.env, the server generates a random initial password and prints it once in the service log (journalctl -u signage); you will be required to change it.\n' "$CONFIG_DIR"
printf 'Session signing key is stored in %s/signage.env\n' "$CONFIG_DIR"
printf 'Enable desktop auto-login for %s to start the HDMI-2 player on login.\n' "$DESKTOP_USER"
printf 'Launch FRAME/WORK Signage from the desktop Applications menu to manage it in a window.\n'