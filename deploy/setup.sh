#!/usr/bin/env bash
# Run on the Oracle Ubuntu VM:  bash setup.sh <your-name>.duckdns.org
set -euo pipefail
DOMAIN="${1:?usage: bash setup.sh your-name.duckdns.org}"
REPO="https://github.com/Octaves0911/personal-routine-tracker.git"
APP=/opt/routine-tracker

sudo apt-get update -y
sudo apt-get install -y git curl debian-keyring debian-archive-keyring apt-transport-https gpg

# Node 22
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

# Caddy (automatic HTTPS)
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
  sudo apt-get update -y && sudo apt-get install -y caddy
fi

# App code
if [ -d "$APP/.git" ]; then sudo git -C "$APP" pull --ff-only; else sudo git clone "$REPO" "$APP"; fi
sudo mkdir -p /var/lib/routine-tracker
sudo chown -R ubuntu:ubuntu /var/lib/routine-tracker

# Service
sudo tee /etc/systemd/system/routine-tracker.service >/dev/null <<EOF
[Unit]
Description=Routine Tracker
After=network.target
[Service]
WorkingDirectory=$APP
Environment=PORT=3000
Environment=DATA_DIR=/var/lib/routine-tracker
ExecStart=/usr/bin/node server.js
Restart=always
User=ubuntu
[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now routine-tracker
sudo systemctl restart routine-tracker

# HTTPS reverse proxy
sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
$DOMAIN {
  reverse_proxy 127.0.0.1:3000
}
EOF
sudo systemctl restart caddy

# Open ports 80/443 in the VM firewall (Oracle Ubuntu images block them by default)
sudo iptables -I INPUT 5 -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 5 -p tcp --dport 443 -j ACCEPT
sudo apt-get install -y iptables-persistent >/dev/null 2>&1 || true
sudo netfilter-persistent save 2>/dev/null || true

echo; echo "Done. Open https://$DOMAIN"
