#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 22.04/24.04 KVM server for Clean Ova. Run as root:
#   curl -fsSL https://raw.githubusercontent.com/Rama542/car-wash-app/main/clean-ova/deploy/server-setup.sh | bash
# (or copy this file to the server and run: bash server-setup.sh)
set -euo pipefail

echo "== Updating the system"
apt-get update -y && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
apt-get install -y ca-certificates curl git ufw unattended-upgrades

echo "== Installing Docker"
if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh; fi
systemctl enable --now docker

echo "== Firewall: only SSH, HTTP and HTTPS are open"
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

echo "== Swap (helps a 2-4 GB server during builds)"
if ! swapon --show | grep -q .; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== Getting the code"
if [ ! -d /opt/cleanova ]; then git clone https://github.com/Rama542/car-wash-app.git /opt/cleanova; fi
cd /opt/cleanova/clean-ova/deploy
[ -f .env ] || cp .env.example .env
chmod 600 .env

echo "== Daily database backup at 03:00, kept 14 days"
chmod +x /opt/cleanova/clean-ova/deploy/backup.sh
( crontab -l 2>/dev/null | grep -v cleanova-backup ; echo "0 3 * * * /opt/cleanova/clean-ova/deploy/backup.sh # cleanova-backup" ) | crontab -

cat <<'DONE'

Setup finished. Next:
  1. nano /opt/cleanova/clean-ova/deploy/.env      (fill in every value; see LAUNCH.md section 3)
  2. Point the DNS A records of API_DOMAIN and ADMIN_DOMAIN at this server's IP.
  3. cd /opt/cleanova/clean-ova/deploy && docker compose up -d --build
  4. curl https://YOUR_API_DOMAIN/health     ->  "database":true
DONE
