#!/usr/bin/env bash
set -euo pipefail

# Digital Signage Server setup for Ubuntu Server (22.04 / 24.04 LTS)
# Run from the repository root: sudo bash deploy/ubuntu/setup-server.sh

if [ "$EUID" -ne 0 ]; then
  echo "Please run as root (e.g. sudo bash deploy/ubuntu/setup-server.sh)"
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

echo "=== 1. Installing Docker & Compose (if missing) ==="
if ! command -v docker >/dev/null 2>&1; then
  apt-get update
  apt-get install -y ca-certificates curl gnupg git
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
  . /etc/os-release
  echo \
    "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu \
    $VERSION_CODENAME stable" | tee /etc/apt/sources.list.d/docker.list > /dev/null
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  systemctl enable --now docker
else
  echo "Docker already installed: $(docker --version)"
fi

if [ -n "${SUDO_USER:-}" ]; then
  usermod -aG docker "$SUDO_USER" || true
fi

echo "=== 2. Opening firewall ports 80 & 3000 (if UFW is active) ==="
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp comment "Digital Signage HTTP"
  ufw allow 3000/tcp comment "Digital Signage Server"
fi

echo "=== 3. Starting Signage Server container ==="
mkdir -p "$REPO_DIR/data"
cd "$REPO_DIR"
docker compose up -d --build

echo ""
echo "Done! Server is running:"
echo "  Admin Dashboard: http://$(hostname -I | awk '{print $1}')"
echo "  Health check:    curl -s http://localhost/api/system/status"
