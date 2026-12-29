#!/usr/bin/env bash
set -euo pipefail

# Optional: Sets up a minimal local Kiosk display on Ubuntu Server
# so the Dell OptiPlex 3020 can also drive a connected monitor.
# Usage: sudo bash deploy/ubuntu/setup-kiosk.sh [display-id] [rotation]
#   rotation: normal (default), left (90° CCW), right (90° CW), inverted (180°)

if [ "$EUID" -ne 0 ]; then
  echo "Please run as root (e.g. sudo bash deploy/ubuntu/setup-kiosk.sh optiplex-main right)"
  exit 1
fi

DISPLAY_ID="${1:-optiplex-main}"
ROTATION="${2:-normal}"
KIOSK_USER="kiosk"

echo "=== 1. Installing minimal Xorg, Openbox, and Chromium ==="
apt-get update
apt-get install -y --no-install-recommends xserver-xorg x11-xserver-utils xinit openbox unclutter curl
snap install chromium || apt-get install -y chromium-browser || true

echo "=== 2. Creating kiosk user and auto-login on tty1 ==="
if ! id "$KIOSK_USER" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$KIOSK_USER"
fi

mkdir -p /etc/systemd/system/getty@tty1.service.d
cat >/etc/systemd/system/getty@tty1.service.d/autologin.conf <<EOF
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin $KIOSK_USER --noclear %I \$TERM
EOF

echo "=== 3. Configuring Openbox kiosk session ==="
KIOSK_HOME="/home/$KIOSK_USER"
mkdir -p "$KIOSK_HOME/.config/openbox"

cat >"$KIOSK_HOME/.config/openbox/autostart" <<EOF
# Disable screen blanking and power saving
xset s off
xset -dpms
xset s noblank

# Rotate display output if requested (normal, left, right, inverted)
if [ "$ROTATION" != "normal" ]; then
  CONNECTED_OUTPUT=\$(xrandr --query | awk '/ connected/{print \$1; exit}')
  if [ -n "\$CONNECTED_OUTPUT" ]; then
    xrandr --output "\$CONNECTED_OUTPUT" --rotate "$ROTATION"
  fi
fi

# Hide mouse cursor when idle
unclutter -idle 0.5 -root &

# Wait for local signage server before launching browser
until curl -sf http://localhost:3000/api/system/status >/dev/null 2>&1; do
  sleep 2
done

BROWSER_BIN=\$(command -v chromium || command -v chromium-browser || command -v google-chrome)
exec "\$BROWSER_BIN" \\
  --kiosk \\
  --noerrdialogs \\
  --disable-infobars \\
  --disable-session-crashed-bubble \\
  --autoplay-policy=no-user-gesture-required \\
  "http://localhost:3000/display.html?id=$DISPLAY_ID"
EOF

cat >"$KIOSK_HOME/.bash_profile" <<'EOF'
if [ -z "${DISPLAY:-}" ] && [ "$(tty)" = "/dev/tty1" ]; then
  exec startx -- -nocursor
fi
EOF

chown -R "$KIOSK_USER:$KIOSK_USER" "$KIOSK_HOME"
systemctl daemon-reload

echo ""
echo "Kiosk setup complete for display ID '$DISPLAY_ID'."
echo "Reboot the OptiPlex 3020 to launch the local display automatically: sudo reboot"
