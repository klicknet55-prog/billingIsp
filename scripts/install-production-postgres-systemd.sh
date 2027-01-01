#!/usr/bin/env bash

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

CHECK_ONLY=false
SKIP_HTTPS=false
CERTBOT_EMAIL="${CERTBOT_EMAIL:-}"
SETUP_MODE="${SETUP_MODE:-wizard}"

usage() {
  cat <<'EOF'
Usage: sudo bash scripts/install-production-postgres-systemd.sh [options]

Options:
  --check-only          Jalankan pemeriksaan pra-instalasi saja
  --skip-https          Lewati konfigurasi dan pemeriksaan Certbot/HTTPS
  --setup-mode MODE     wizard (default: tanpa migrasi DB) atau production
  --skip-db-migrate     Alias --setup-mode wizard
  --migrate-db          Alias --setup-mode production
  --email EMAIL         Email registrasi Certbot
  --app-user USER       User OS untuk aplikasi
  --domain DOMAIN       Domain aplikasi
  --db-password PASS   Password PostgreSQL (hindari pada history shell)
  --help                Tampilkan bantuan
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --check-only) CHECK_ONLY=true; shift ;;
    --skip-https) SKIP_HTTPS=true; shift ;;
    --setup-mode)
      SETUP_MODE="${2:-}"
      shift 2
      ;;
    --skip-db-migrate) SETUP_MODE=wizard; shift ;;
    --migrate-db) SETUP_MODE=production; shift ;;
    --email) CERTBOT_EMAIL="${2:-}"; shift 2 ;;
    --app-user) APP_USER="${2:-}"; shift 2 ;;
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --db-password) DB_PASSWORD="${2:-}"; shift 2 ;;
    --help) usage; exit 0 ;;
    *) echo "Opsi tidak dikenal: $1" >&2; usage; exit 2 ;;
  esac
done

case "${SETUP_MODE}" in
  wizard|production) ;;
  *)
    echo "SETUP_MODE tidak valid: ${SETUP_MODE}. Gunakan wizard atau production." >&2
    exit 2
    ;;
esac

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

PASS_COUNT=0
FAIL_COUNT=0

log_info() { echo -e "${BLUE}[INFO]${NC} $*"; }
log_ok() { echo -e "${GREEN}[ OK ]${NC} $*"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $*"; }
log_fail() { echo -e "${RED}[FAIL]${NC} $*"; }

on_error() {
  local exit_code=$?
  log_fail "Instalasi berhenti pada baris ${BASH_LINENO[0]} (exit ${exit_code})."
  exit "${exit_code}"
}
trap on_error ERR

need_command() {
  command -v "$1" >/dev/null 2>&1
}

set_env_value() {
  local file="$1"
  local key="$2"
  local value="$3"
  local escaped
  escaped=$(printf '%s' "$value" | sed 's/[&|]/\\&/g')
  if grep -q "^${key}=" "$file"; then
    sed -i "s|^${key}=.*|${key}=${escaped}|" "$file"
  else
    printf '%s=%s\n' "$key" "$value" >> "$file"
  fi
}

require_root() {
  if [[ ${EUID} -ne 0 ]]; then
    log_fail "Jalankan sebagai root: sudo bash scripts/install-production-postgres-systemd.sh"
    exit 1
  fi
}

detect_os() {
  if [[ ! -f /etc/os-release ]]; then
    log_fail "Tidak dapat mendeteksi OS."
    exit 1
  fi
  # shellcheck disable=SC1091
  source /etc/os-release
  if [[ ${ID:-} != "ubuntu" && ${ID:-} != "debian" ]]; then
    log_fail "Installer ini mendukung Debian/Ubuntu (terdeteksi: ${PRETTY_NAME:-unknown})."
    exit 1
  fi
  log_ok "OS: ${PRETTY_NAME:-unknown}"
}

check_app_stack() {
  echo
  log_info "Cek aplikasi dan stack yang diperlukan..."

  if [[ -f "${PROJECT_ROOT}/package.json" && -f "${PROJECT_ROOT}/.env.example" ]]; then
    log_ok "Root aplikasi ditemukan: ${PROJECT_ROOT}"
  else
    log_fail "package.json atau .env.example tidak ditemukan di ${PROJECT_ROOT}"
    exit 1
  fi

  if need_command git; then log_ok "git tersedia"; else log_warn "git belum tersedia"; fi
  if need_command node; then
    log_ok "Node.js tersedia: $(node --version)"
  else
    log_warn "Node.js belum tersedia"
  fi
  if need_command npm; then log_ok "npm tersedia: $(npm --version)"; else log_warn "npm belum tersedia"; fi
  if need_command psql; then log_ok "PostgreSQL client tersedia"; else log_warn "PostgreSQL client belum tersedia"; fi
  if need_command redis-cli; then log_ok "Redis client tersedia"; else log_warn "Redis belum tersedia"; fi
  if need_command nginx; then log_ok "Nginx tersedia"; else log_warn "Nginx belum tersedia"; fi
  if need_command systemctl; then log_ok "systemd tersedia"; else log_fail "systemd tidak tersedia"; exit 1; fi
  if need_command systemd-run; then log_ok "systemd-run tersedia"; else log_fail "systemd-run tidak tersedia"; exit 1; fi
}

configure_inputs() {
  APP_USER="${APP_USER:-${SUDO_USER:-}}"
  if [[ -z "${APP_USER}" ]]; then
    if [[ "${CHECK_ONLY}" == true ]]; then
      APP_USER="$(id -un)"
    elif [[ ${EUID} -eq 0 ]]; then
      read -r -p "Username OS untuk menjalankan aplikasi [root]: " APP_USER
      APP_USER="${APP_USER:-root}"
    else
      APP_USER="$(id -un)"
    fi
  fi
  if ! id "${APP_USER}" >/dev/null 2>&1; then
    log_fail "User aplikasi tidak ditemukan: ${APP_USER}"
    exit 1
  fi
  if [[ "${APP_USER}" == "root" ]]; then
    log_warn "Aplikasi akan dijalankan sebagai root; ini didukung, tetapi user aplikasi non-root juga tetap didukung."
  fi

  DOMAIN="${DOMAIN:-}"
  if [[ -z "${DOMAIN}" ]]; then
    read -r -p "Domain aplikasi (contoh: bill.example.com): " DOMAIN
  fi
  if [[ -z "${DOMAIN}" ]]; then
    log_fail "Domain wajib diisi."
    exit 1
  fi

  DB_NAME="${DB_NAME:-netmanage}"
  DB_USER="${DB_USER:-netmanage}"
  if [[ "${CHECK_ONLY}" != true && -z "${DB_PASSWORD:-}" ]]; then
    read -r -s -p "Password PostgreSQL untuk user ${DB_USER}: " DB_PASSWORD
    echo
  fi
  if [[ "${CHECK_ONLY}" != true && -z "${DB_PASSWORD:-}" ]]; then
    log_fail "Password PostgreSQL wajib diisi."
    exit 1
  fi

  APP_PORT="${APP_PORT:-3000}"
  AUTH_SECRET="${AUTH_SECRET:-$(openssl rand -base64 48 | tr -d '\n')}"
  CRON_SECRET="${CRON_SECRET:-$(openssl rand -base64 48 | tr -d '\n')}"
  REDIS_DB="${REDIS_DB:-0}"
  log_ok "Konfigurasi: user=${APP_USER}, app=${PROJECT_ROOT}, domain=${DOMAIN}, port=${APP_PORT}"
}

install_packages() {
  echo
  log_info "Memasang paket OS..."
  apt-get update
  apt-get install -y git curl ca-certificates openssl build-essential \
    postgresql postgresql-contrib postgresql-client redis-server nginx \
    certbot python3-certbot-nginx

  if need_command node; then
    local major
    major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
    if (( major >= 20 )); then
      log_ok "Node.js $(node --version) sudah memadai."
      return
    fi
  fi

  log_info "Memasang Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs

  log_ok "Node.js $(node --version), npm $(npm --version)"
}

enable_services() {
  systemctl enable --now postgresql
  systemctl enable --now redis-server
  systemctl enable --now nginx
  systemctl is-active --quiet postgresql
  systemctl is-active --quiet redis-server
  log_ok "PostgreSQL dan Redis aktif."
}

urlencode() {
  if need_command python3; then
    python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""), end="")' "$1"
  else
    sed 's/%/%25/g;s/@/%40/g;s/:/%3A/g;s/\//%2F/g;s/#/%23/g;s/?/%3F/g;s/+/%2B/g' <<<"$1"
  fi
}

setup_postgres() {
  echo
  log_info "Menyiapkan PostgreSQL..."
  local escaped_password="${DB_PASSWORD//\'/\'\'}"

  runuser -u postgres -- psql -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${DB_USER}') THEN
    CREATE ROLE ${DB_USER} LOGIN PASSWORD '${escaped_password}';
  ELSE
    ALTER ROLE ${DB_USER} WITH LOGIN PASSWORD '${escaped_password}';
  END IF;
END
\$\$;
SELECT 'CREATE DATABASE ${DB_NAME} OWNER ${DB_USER}'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${DB_NAME}')\gexec
ALTER DATABASE ${DB_NAME} OWNER TO ${DB_USER};
SQL

  runuser -u postgres -- psql -v ON_ERROR_STOP=1 -d "${DB_NAME}" <<SQL
GRANT ALL ON SCHEMA public TO ${DB_USER};
ALTER SCHEMA public OWNER TO ${DB_USER};
SQL

  local encoded_password
  encoded_password="$(urlencode "${DB_PASSWORD}")"
  export DATABASE_URL="postgresql://${DB_USER}:${encoded_password}@127.0.0.1:5432/${DB_NAME}"

  if PGPASSWORD="${DB_PASSWORD}" psql "postgresql://${DB_USER}@127.0.0.1:5432/${DB_NAME}" -tAc 'SELECT 1' >/dev/null; then
    log_ok "Koneksi PostgreSQL berhasil."
  else
    log_fail "Koneksi PostgreSQL gagal. Periksa pg_hba.conf/autentikasi."
    exit 1
  fi
}

prepare_app_env() {
  echo
  log_info "Menyiapkan environment aplikasi..."

  cd "${PROJECT_ROOT}"
  chown -R "${APP_USER}:${APP_USER}" "${PROJECT_ROOT}"
  [[ -f .env ]] || cp .env.example .env

  local encoded_password
  encoded_password="$(urlencode "${DB_PASSWORD}")"
  set_env_value .env NODE_ENV production
  set_env_value .env PORT "${APP_PORT}"
  set_env_value .env NEXT_PUBLIC_APP_URL "https://${DOMAIN}"
  set_env_value .env DATABASE_DRIVER postgres
  set_env_value .env DATABASE_URL "postgresql://${DB_USER}:${encoded_password}@127.0.0.1:5432/${DB_NAME}"
  set_env_value .env AUTH_SECRET "${AUTH_SECRET}"
  set_env_value .env CRON_SECRET "${CRON_SECRET}"
  set_env_value .env APP_TIMEZONE Asia/Jakarta
  set_env_value .env NEXT_PUBLIC_APP_TIMEZONE Asia/Jakarta
  set_env_value .env REDIS_URL "redis://127.0.0.1:6379/${REDIS_DB}"
  set_env_value .env QUEUE_DRIVER redis
  set_env_value .env DEPLOY_USE_SYSTEMD true
  set_env_value .env DEPLOY_ENABLED true
  set_env_value .env DEPLOY_PM2_APP billisp
  set_env_value .env DEPLOY_PM2_WORKER_APP billisp-worker

  chown "${APP_USER}:${APP_USER}" .env
  chmod 600 .env
  log_ok ".env production dibuat."
}

build_app() {
  echo
  log_info "Memasang dependensi dan membangun aplikasi..."
  cd "${PROJECT_ROOT}"
  runuser -u "${APP_USER}" -- env -C "${PROJECT_ROOT}" npm ci --include=dev
  runuser -u "${APP_USER}" -- env -C "${PROJECT_ROOT}" npm run uploads:ensure-dirs
  if [[ "${SETUP_MODE}" == "production" ]]; then
    runuser -u "${APP_USER}" -- env -C "${PROJECT_ROOT}" npm run db:migrate:pg
  else
    log_info "Mode wizard aktif: migrasi database dilewati dan akan dipilih dari /install."
  fi
  runuser -u "${APP_USER}" -- env -C "${PROJECT_ROOT}" npm run build
  if [[ "${SETUP_MODE}" == "production" ]]; then
    log_ok "Migrasi PostgreSQL dan build selesai."
  else
    log_ok "Build selesai (database akan disiapkan lewat wizard)."
  fi
}

setup_systemd_services() {
  echo
  log_info "Menyiapkan unit systemd..."
  cd "${PROJECT_ROOT}"

  if [[ -f scripts/setup-systemd.sh ]]; then
    if need_command pm2 && runuser -u "${APP_USER}" -- pm2 list 2>/dev/null | grep -q "online"; then
      log_warn "PM2 terdeteksi; menghentikan proses lama sebelum setup systemd."
      runuser -u "${APP_USER}" -- pm2 stop all || true
      runuser -u "${APP_USER}" -- pm2 delete all || true
      runuser -u "${APP_USER}" -- pm2 kill || true
    fi
    env SUDO_USER="${APP_USER}" bash scripts/setup-systemd.sh --yes --app-user "${APP_USER}" --stop-pm2 >/tmp/netmanage-systemd-setup.log 2>&1 || {
      cat /tmp/netmanage-systemd-setup.log
      log_fail "Setup systemd gagal."
      exit 1
    }
  else
    log_fail "scripts/setup-systemd.sh tidak ditemukan."
    exit 1
  fi

  systemctl daemon-reload
  systemctl enable --now billisp.service billisp-worker.service billisp-cron.timer billisp-backup.timer
  log_ok "Unit systemd dibuat dan diaktifkan."
}

configure_nginx() {
  echo
  log_info "Menyiapkan Nginx..."

  if [[ "${SKIP_HTTPS}" != true ]]; then
    if ! getent ahostsv4 "${DOMAIN}" >/dev/null 2>&1; then
      log_fail "Domain ${DOMAIN} tidak dapat di-resolve. Periksa DNS sebelum Certbot."
      exit 1
    fi
  fi

  local available="/etc/nginx/sites-available/${DOMAIN}"
  cat >"${available}" <<NGINX
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:${APP_PORT};
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
NGINX

  ln -sfn "${available}" "/etc/nginx/sites-enabled/${DOMAIN}"
  nginx -t
  systemctl reload nginx

  if [[ "${SKIP_HTTPS}" == true ]]; then
    log_warn "HTTPS dilewati sesuai --skip-https."
    return
  fi

  if ! need_command certbot; then
    log_fail "Certbot belum tersedia."
    exit 1
  fi

  local certbot_args=(--nginx --non-interactive --agree-tos --redirect -d "${DOMAIN}")
  if [[ -n "${CERTBOT_EMAIL}" ]]; then
    certbot_args+=(--email "${CERTBOT_EMAIL}")
  else
    certbot_args+=(--register-unsafely-without-email)
    log_warn "Email Certbot tidak diberikan; gunakan --email untuk production."
  fi

  if certbot "${certbot_args[@]}"; then
    log_ok "Certbot berhasil."
  else
    log_fail "Certbot gagal. Periksa port 80/443, DNS, dan routing provider."
    exit 1
  fi

  log_ok "Konfigurasi Nginx untuk ${DOMAIN} dibuat."
}

checklist_item() {
  local label="$1"
  local condition="$2"
  if eval "${condition}"; then
    echo -e "${GREEN}[PASS]${NC} ${label}"
    PASS_COUNT=$((PASS_COUNT + 1))
  else
    echo -e "${RED}[FAIL]${NC} ${label}"
    FAIL_COUNT=$((FAIL_COUNT + 1))
  fi
}

check_deploy_restart_permission() {
  local restart_command="/usr/bin/systemd-run --unit=billisp-deploy-restart.service --collect --wait --pipe /usr/bin/systemctl restart billisp billisp-worker"

  if [[ "${APP_USER}" == "root" ]]; then
    echo -e "${GREEN}[PASS]${NC} Izin updater untuk restart systemd tersedia"
    PASS_COUNT=$((PASS_COUNT + 1))
    return
  fi

  local sudo_rules
  if sudo_rules="$(sudo -l -U "${APP_USER}" 2>/dev/null)" &&
    grep -Fq "${restart_command}" <<<"${sudo_rules}"; then
    echo -e "${GREEN}[PASS]${NC} Izin updater untuk restart systemd tersedia"
    PASS_COUNT=$((PASS_COUNT + 1))
    return
  fi

  echo -e "${RED}[FAIL]${NC} Izin NOPASSWD systemd-run updater tidak tersedia untuk ${APP_USER}"
  FAIL_COUNT=$((FAIL_COUNT + 1))
}

final_checklist() {
  echo
  echo -e "${GREEN}=========================================="
  echo "       CHECKLIST AKHIR INSTALASI"
  echo -e "==========================================${NC}"

  checklist_item "OS Debian/Ubuntu terdeteksi" '[[ -f /etc/os-release ]]'
  checklist_item "Node.js tersedia (>=20)" 'need_command node && [[ $(node -p "process.versions.node.split(\".\")[0]") -ge 20 ]]'
  checklist_item "npm tersedia" 'need_command npm'
  checklist_item "Git tersedia" 'need_command git'
  checklist_item "PostgreSQL terpasang" 'need_command psql'
  checklist_item "PostgreSQL aktif" 'systemctl is-active --quiet postgresql'
  checklist_item "Redis aktif" 'systemctl is-active --quiet redis-server'
  checklist_item "Nginx aktif" 'systemctl is-active --quiet nginx'
  checklist_item "Database dan user aplikasi ada" "runuser -u postgres -- psql -tAc \"SELECT 1 FROM pg_database WHERE datname = '${DB_NAME}'\" | grep -q 1"
  checklist_item "File .env ada dan permission 600" '[[ -f "${PROJECT_ROOT}/.env" ]] && [[ $(stat -c %a "${PROJECT_ROOT}/.env") == 600 ]]'
  checklist_item "Build Next.js tersedia (.next)" '[[ -d "${PROJECT_ROOT}/.next" ]]'
  checklist_item "Service billisp aktif" 'systemctl is-active --quiet billisp'
  checklist_item "Service worker aktif" 'systemctl is-active --quiet billisp-worker'
  checklist_item "NoNewPrivileges nonaktif pada service web" '[[ "$(systemctl show billisp -p NoNewPrivileges --value)" == "no" ]]'
  check_deploy_restart_permission
  checklist_item "Cron timer aktif" 'systemctl is-active --quiet billisp-cron.timer'
  checklist_item "Backup timer aktif" 'systemctl is-active --quiet billisp-backup.timer'
  checklist_item "Aplikasi lokal merespons" 'curl -fsS -m 10 "http://127.0.0.1:${APP_PORT}" >/dev/null'
  checklist_item "Konfigurasi Nginx domain ada" '[[ -f "/etc/nginx/sites-enabled/${DOMAIN}" || -L "/etc/nginx/sites-enabled/${DOMAIN}" ]]'
  if [[ "${SKIP_HTTPS}" != true ]]; then
    checklist_item "Listener HTTPS 443 aktif" 'ss -ltn | grep -qE ":443[[:space:]]"'
    checklist_item "Sertifikat Let's Encrypt tersedia" '[[ -s "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]]'
    checklist_item "HTTPS lokal aplikasi merespons" 'curl -fkI -m 10 "https://127.0.0.1/" >/dev/null'
    checklist_item "Timer pembaruan Certbot aktif" 'systemctl is-active --quiet certbot.timer'
  else
    log_warn "Checklist HTTPS dilewati karena --skip-https."
  fi

  echo
  echo "Pass: ${PASS_COUNT}  Fail: ${FAIL_COUNT}"
  if (( FAIL_COUNT > 0 )); then
    log_warn "Ada item gagal. Periksa log service:"
    echo "  sudo journalctl -u billisp -n 100 --no-pager"
    echo "  sudo journalctl -u billisp-worker -n 100 --no-pager"
    return 1
  fi

  log_ok "Semua checklist lulus."
  echo "Status: https://${DOMAIN}"
  echo "HTTP lokal: http://127.0.0.1:${APP_PORT}"
}

main() {
  echo -e "${GREEN}=========================================="
  echo "  INSTALLER NETMANAGE"
  echo "  PostgreSQL + systemd + Redis + Nginx"
  echo -e "==========================================${NC}"

  if [[ "${CHECK_ONLY}" != true ]]; then
    require_root
  fi
  detect_os
  check_app_stack
  configure_inputs
  if [[ "${CHECK_ONLY}" == true ]]; then
    echo
    log_ok "Pemeriksaan pra-instalasi selesai."
    log_info "Gunakan script tanpa --check-only untuk instalasi."
    exit 0
  fi
  install_packages
  enable_services
  setup_postgres
  prepare_app_env
  build_app
  setup_systemd_services
  configure_nginx
  final_checklist
}

main "$@"
