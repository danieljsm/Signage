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
DEBIAN_FRONTEND=noninteractive apt-get install -y python3 python3-venv chromium-browser x11-xserver-utils openssl

if ! id signage >/dev/null 2>&1; then
  useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin signage
fi

install -d -o signage -g signage "$APP_DIR"
install -d -o root -g root "$CONFIG_DIR"
cp -a "$SOURCE_DIR/app.py" "$SOURCE_DIR/requirements.txt" "$APP_DIR/"
cp -a "$SOURCE_DIR/templates" "$SOURCE_DIR/static" "$SOURCE_DIR/deploy" "$APP_DIR/"
chown -R signage:signage "$APP_DIR"

if [[ ! -x "$APP_DIR/venv/bin/python" ]]; then
  python3 -m venv "$APP_DIR/venv"
fi
"$APP_DIR/venv/bin/pip" install -r "$APP_DIR/requirements.txt"

if [[ ! -f "$CONFIG_DIR/signage.env" ]]; then
  read -r -p 'Admin username [admin]: ' ADMIN_USER </dev/tty
  ADMIN_USER="${ADMIN_USER:-admin}"
  read -r -s -p 'Set an admin password: ' ADMIN_PASSWORD </dev/tty
  printf '\n' >/dev/tty
  if [[ -z "$ADMIN_PASSWORD" ]]; then
    printf 'An admin password is required.\n' >&2
    exit 1
  fi
  umask 077
  printf 'SIGNAGE_ADMIN_USER=%s\nSIGNAGE_ADMIN_PASSWORD=%s\nSIGNAGE_SECRET_KEY=%s\n' \
    "$ADMIN_USER" "$ADMIN_PASSWORD" "$(openssl rand -hex 32)" > "$CONFIG_DIR/signage.env"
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

printf '\nSignage server installed and enabled.\n'
printf 'Admin page: http://localhost:8080\n'
printf 'Display:    http://localhost:8080/display\n'
printf 'Admin credentials are stored in %s/signage.env\n' "$CONFIG_DIR"
printf 'Enable desktop auto-login for %s to start the HDMI-2 player on login.\n' "$DESKTOP_USER"