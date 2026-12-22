#!/usr/bin/env bash
# EchoStake server setup, for a fresh Ubuntu 24.04 server. Run it once, as root, from the cloned repo:
#
#   sudo bash deploy/setup.sh your-domain.co.ke
#
# It installs Node.js 24, Caddy (automatic HTTPS), SQLite tools and a firewall; creates the "echostake"
# user; builds the site; writes apps/api/.env with fresh random secrets (only if there is none yet); and
# starts the site as a service that restarts by itself. Running it again is safe: it keeps your .env and data.
set -euo pipefail

DOMAIN="${1:-}"
if [[ -z "$DOMAIN" || "$DOMAIN" == -* ]]; then echo "Usage: sudo bash deploy/setup.sh your-domain.co.ke" >&2; exit 1; fi
if [[ ! "$DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]]; then echo "That doesn't look like a domain name: $DOMAIN" >&2; exit 1; fi
if [[ $EUID -ne 0 ]]; then echo "Run as root: sudo bash deploy/setup.sh $DOMAIN" >&2; exit 1; fi

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_USER=echostake
DATA_DIR=/var/lib/echostake
ENV_FILE="$APP_DIR/apps/api/.env"
say() { printf '\n\033[1;33m==> %s\033[0m\n' "$*"; }

say "System packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg git ufw sqlite3 rclone unattended-upgrades fail2ban debian-keyring debian-archive-keyring apt-transport-https

if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]]; then
  say "Node.js 24"
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y -q nodejs
fi

if ! command -v caddy >/dev/null; then
  say "Caddy (web server with automatic HTTPS)"
  curl -fsSL 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q && apt-get install -y -q caddy
fi

say "Automatic security updates"
dpkg-reconfigure -f noninteractive unattended-upgrades

say "Firewall: only SSH, HTTP and HTTPS"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable

say "App user and folders"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin "$APP_USER"
install -d -o "$APP_USER" -g "$APP_USER" -m 750 "$DATA_DIR" "$DATA_DIR/backups"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
git config --system --get-all safe.directory | grep -qx "$APP_DIR" || git config --system --add safe.directory "$APP_DIR"
# The read-only GitHub deploy key from the guide (step 3), so "echostake update" can pull.
if [[ -d "$DATA_DIR/.ssh" ]]; then chown -R "$APP_USER:$APP_USER" "$DATA_DIR/.ssh"; chmod 700 "$DATA_DIR/.ssh"; chmod 600 "$DATA_DIR/.ssh/id_ed25519" 2>/dev/null || true; fi
git -C "$APP_DIR" config core.sshCommand "ssh -o StrictHostKeyChecking=accept-new"

if [[ ! -f "$ENV_FILE" ]]; then
  say "Settings file apps/api/.env (with new random secrets)"
  sed -e "s#__DOMAIN__#$DOMAIN#g" \
      -e "s#__JWT_SECRET__#$(openssl rand -hex 48)#" \
      -e "s#__CALLBACK_SECRET__#$(openssl rand -hex 32)#" \
      -e "s#__SMS_SECRET__#$(openssl rand -hex 24)#" \
      "$APP_DIR/deploy/env.production.example" > "$ENV_FILE"
else
  say "Keeping your existing apps/api/.env"
fi
chown "$APP_USER:$APP_USER" "$ENV_FILE"; chmod 600 "$ENV_FILE"
[[ -f "$APP_DIR/apps/agent/.env" ]] && { chown "$APP_USER:$APP_USER" "$APP_DIR/apps/agent/.env"; chmod 600 "$APP_DIR/apps/agent/.env"; }

say "Installing and building the site (a few minutes)"
sudo -u "$APP_USER" -H bash -c "cd '$APP_DIR' && npm ci --no-audit --no-fund && npm run build"

say "Services"
for unit in echostake.service echostake-agent.service echostake-offsite.service echostake-offsite.timer; do
  sed "s#__APP_DIR__#$APP_DIR#g" "$APP_DIR/deploy/systemd/$unit" > "/etc/systemd/system/$unit"
done
sed "s#__DOMAIN__#$DOMAIN#g" "$APP_DIR/deploy/Caddyfile" > /etc/caddy/Caddyfile
install -m 755 "$APP_DIR/deploy/echostake" /usr/local/bin/echostake
systemctl daemon-reload
systemctl enable --now echostake.service
systemctl reload-or-restart caddy
if [[ -f "$APP_DIR/apps/agent/.env" ]]; then systemctl enable --now echostake-agent.service; fi
if [[ -f /etc/echostake/offsite.env ]]; then systemctl enable --now echostake-offsite.timer; fi

say "Checking the site"
for _ in $(seq 1 30); do curl -fsS http://127.0.0.1:4000/api/v1/health >/dev/null 2>&1 && break; sleep 2; done
if curl -fsS http://127.0.0.1:4000/api/v1/health >/dev/null 2>&1; then
  echo "The site is running. Open https://$DOMAIN once your domain points at this server's address."
  echo "Next: read deploy/README.md, steps 4 to 6 (your keys, your admin account, the odds readers)."
else
  echo "The site did not start. See why with: echostake logs" >&2; exit 1
fi
