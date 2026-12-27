#!/usr/bin/env bash

set -Eeuo pipefail

PSK="${PSK:-}"
L2TP_USER="${L2TP_USER:-}"
L2TP_PASSWORD="${L2TP_PASSWORD:-}"
IP_POOL_START="${IP_POOL_START:-10.10.10.10}"
IP_POOL_END="${IP_POOL_END:-10.10.10.250}"
LOCAL_IP="${LOCAL_IP:-10.10.10.1}"
DNS1="${DNS1:-1.1.1.1}"
DNS2="${DNS2:-8.8.8.8}"
CREDENTIALS_FILE="${CREDENTIALS_FILE:-/root/netmanage-l2tp-credentials.txt}"

usage() {
  cat <<'EOF'
Usage: sudo bash scripts/install-l2tp-ipsec.sh [options]

Options:
  --psk PSK                 IPsec pre-shared key (random jika kosong)
  --l2tp-user USER          User L2TP pertama (random jika kosong)
  --l2tp-password PASS      Password L2TP pertama (random jika kosong)
  --pool-start IP           Awal pool alamat VPN
  --pool-end IP             Akhir pool alamat VPN
  --local-ip IP             IP xl2tpd server
  --dns1 IP
  --dns2 IP
  --credentials-file PATH   File ringkasan credential
  --help

Installer ini menginstal L2TP/IPsec (StrongSwan + xl2tpd), bukan
L2TP plaintext tanpa IPsec.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --psk) PSK="$2"; shift 2 ;;
    --l2tp-user) L2TP_USER="$2"; shift 2 ;;
    --l2tp-password) L2TP_PASSWORD="$2"; shift 2 ;;
    --pool-start) IP_POOL_START="$2"; shift 2 ;;
    --pool-end) IP_POOL_END="$2"; shift 2 ;;
    --local-ip) LOCAL_IP="$2"; shift 2 ;;
    --dns1) DNS1="$2"; shift 2 ;;
    --dns2) DNS2="$2"; shift 2 ;;
    --credentials-file) CREDENTIALS_FILE="$2"; shift 2 ;;
    --help) usage; exit 0 ;;
    *) echo "Opsi tidak dikenal: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ ${EUID} -ne 0 ]]; then
  echo "Jalankan sebagai root: sudo bash scripts/install-l2tp-ipsec.sh" >&2
  exit 1
fi

if [[ ! -f /etc/os-release ]]; then
  echo "Tidak dapat mendeteksi OS." >&2
  exit 1
fi
# shellcheck disable=SC1091
source /etc/os-release
if [[ ${ID:-} != ubuntu && ${ID:-} != debian ]]; then
  echo "Script mendukung Debian/Ubuntu (terdeteksi: ${PRETTY_NAME:-unknown})." >&2
  exit 1
fi

random_hex() {
  openssl rand -base64 "${1:-24}" | tr -d '\n=' | cut -c1-"${1:-24}"
}

PSK="${PSK:-$(random_hex 32)}"
L2TP_USER="${L2TP_USER:-l2tp-admin}"
L2TP_PASSWORD="${L2TP_PASSWORD:-$(random_hex 24)}"

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y strongswan xl2tpd ppp openssl iptables

if command -v swanctl >/dev/null 2>&1 && systemctl list-unit-files strongswan.service >/dev/null 2>&1; then
  MODERN_SWANCTL=true
else
  MODERN_SWANCTL=false
fi

if [[ "${MODERN_SWANCTL}" == true ]]; then
  cat > /etc/swanctl/conf.d/netmanage-l2tp.conf <<EOF
connections {
  netmanage-l2tp {
    version = 1
    proposals = aes256-sha2_256-modp2048,aes128-sha2_256-modp2048,aes256-sha1-modp2048
    local_addrs = %defaultroute
    remote_addrs = %any

    local {
      auth = psk
    }
    remote {
      auth = psk
    }

    children {
      netmanage-l2tp {
        mode = transport
        local_ts = dynamic[udp/1701]
        remote_ts = dynamic[udp]
        esp_proposals = aes256-sha2_256,aes128-sha2_256,aes256-sha1
        dpd_action = clear
        rekey_time = 0
      }
    }

    dpd_delay = 30s
  }
}

secrets {
  ike-netmanage-l2tp {
    secret = "${PSK}"
  }
}
EOF
  chmod 600 /etc/swanctl/conf.d/netmanage-l2tp.conf
else
  cat > /etc/ipsec.conf <<EOF
config setup
  uniqueids=no

conn L2TP-PSK-NAT
  type=tunnel
  keyexchange=ikev1
  authby=secret
  left=%defaultroute
  leftprotoport=17/1701
  right=%any
  rightprotoport=17/%any
  forceencaps=yes
  dpdaction=clear
  dpddelay=30
  dpdtimeout=120
  rekey=no
  auto=add
  ike=aes256-sha2_256-modp2048,aes128-sha2_256-modp2048,aes256-sha1-modp2048!
  esp=aes256-sha2_256,aes128-sha2_256,aes256-sha1!
EOF
  install -m 600 /dev/null /etc/ipsec.secrets
  printf ': PSK "%s"\n' "${PSK}" > /etc/ipsec.secrets
  chmod 600 /etc/ipsec.secrets
fi

cat > /etc/xl2tpd/xl2tpd.conf <<EOF
[global]
port = 1701

[lns default]
ip range = ${IP_POOL_START}-${IP_POOL_END}
local ip = ${LOCAL_IP}
require authentication = yes
name = netmanage-l2tp
ppp debug = no
length bit = yes
EOF

cat > /etc/xl2tpd/xl2tp-secrets <<EOF
# xl2tpd secret
EOF
chmod 600 /etc/xl2tpd/xl2tp-secrets

cat > /etc/ppp/options.xl2tpd <<EOF
ipcp-accept-local
ipcp-accept-remote
ms-dns ${DNS1}
ms-dns ${DNS2}
noccp
auth
crtscts
idle 1800
mtu 1410
mru 1410
nodefaultroute
debug
proxyarp
connect-delay 5000
EOF

tmp_chap="$(mktemp)"
if [[ -f /etc/ppp/chap-secrets ]]; then
  awk -v user="${L2TP_USER}" '$1 != user' /etc/ppp/chap-secrets > "${tmp_chap}"
else
  : > "${tmp_chap}"
fi
printf '%s * %s *\n' "${L2TP_USER}" "${L2TP_PASSWORD}" >> "${tmp_chap}"
cat "${tmp_chap}" > /etc/ppp/chap-secrets
rm -f "${tmp_chap}"
chmod 600 /etc/ppp/chap-secrets

cat > /etc/sysctl.d/99-netmanage-vpn.conf <<'EOF'
net.ipv4.ip_forward=1
net.ipv4.conf.all.accept_redirects=0
net.ipv4.conf.all.send_redirects=0
EOF
sysctl --system >/dev/null

PUBLIC_IF="$(ip -4 route show default | awk '{print $5; exit}')"
if [[ -z "${PUBLIC_IF:-}" ]]; then
  echo "Interface publik tidak terdeteksi." >&2
  exit 1
fi

iptables -t nat -C POSTROUTING -s "${LOCAL_IP%.*}.0/24" -o "${PUBLIC_IF}" -j MASQUERADE 2>/dev/null ||
  iptables -t nat -A POSTROUTING -s "${LOCAL_IP%.*}.0/24" -o "${PUBLIC_IF}" -j MASQUERADE
iptables -C FORWARD -m policy --dir in --pol ipsec -j ACCEPT 2>/dev/null ||
  iptables -I FORWARD 1 -m policy --dir in --pol ipsec -j ACCEPT

if command -v ufw >/dev/null 2>&1; then
  sed -i 's/^DEFAULT_FORWARD_POLICY=.*/DEFAULT_FORWARD_POLICY="ACCEPT"/' /etc/default/ufw
  ufw allow 500/udp comment 'IPsec IKE' >/dev/null
  ufw allow 4500/udp comment 'IPsec NAT-T' >/dev/null
  ufw allow 1701/udp comment 'L2TP' >/dev/null
fi

if [[ "${MODERN_SWANCTL}" == true ]] && systemctl list-unit-files strongswan.service >/dev/null 2>&1; then
  systemctl enable strongswan
  systemctl restart strongswan
elif systemctl list-unit-files strongswan-starter.service >/dev/null 2>&1; then
  systemctl enable strongswan-starter
  ipsec stop >/dev/null 2>&1 || true
  rm -f /run/charon.pid /run/starter.charon.pid
  systemctl restart strongswan-starter
else
  systemctl enable ipsec
  ipsec stop >/dev/null 2>&1 || true
  rm -f /run/charon.pid /run/starter.charon.pid
  systemctl restart ipsec
fi
systemctl enable --now xl2tpd

systemctl restart xl2tpd

mkdir -p "$(dirname "${CREDENTIALS_FILE}")"
cat > "${CREDENTIALS_FILE}" <<EOF
IPsec/L2TP credentials
Server: <IP_PUBLIK_ATAU_DNS_SERVER>
IPsec PSK: ${PSK}
L2TP username: ${L2TP_USER}
L2TP password: ${L2TP_PASSWORD}
Local IP pool: ${IP_POOL_START}-${IP_POOL_END}
Server tunnel IP: ${LOCAL_IP}
DNS: ${DNS1}, ${DNS2}
EOF
chmod 600 "${CREDENTIALS_FILE}"

echo "Status:"
if pgrep -x charon >/dev/null || pgrep -x charon-systemd >/dev/null; then
  echo "[ OK ] StrongSwan charon aktif"
else
  echo "[FAIL] StrongSwan charon tidak aktif"
fi
systemctl is-active xl2tpd
if [[ "${MODERN_SWANCTL}" == true ]]; then
  swanctl --list-conns 2>/dev/null | sed -n '1,35p' || true
  swanctl --list-sas 2>/dev/null | sed -n '1,35p' || true
else
  ipsec statusall 2>/dev/null | sed -n '1,35p' || true
fi
echo
echo "Credential disimpan root-only: ${CREDENTIALS_FILE}"
