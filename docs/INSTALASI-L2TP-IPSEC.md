# Installer L2TP/IPsec untuk Mikrotik, Desktop, dan Mobile

Dokumen ini menginstal **L2TP/IPsec dengan pre-shared key** memakai
StrongSwan dan xl2tpd pada Debian/Ubuntu.

L2TP plaintext **tanpa IPsec tidak disarankan**. L2TP tidak mengenkripsi
tunnel dengan aman oleh dirinya sendiri, dan klien modern dapat menolak
atau perlu hardening khusus. Untuk kompatibilitas lintas perangkat, gunakan
L2TP/IPsec PSK.

## Prasyarat

- Debian/Ubuntu;
- root/sudo;
- UDP 500, UDP 4500, dan UDP 1701 terbuka di firewall/cloud;
- IP publik atau DNS yang mengarah ke server;
- akses NAT/firewall publik ke server;
- jangan menjalankan IPsec di NAT publik pada port yang bentrok.

## Jalankan dari repository

Untuk generate credential acak:

```bash
cd /path/billingIsp
sudo bash scripts/install-l2tp-ipsec.sh
```

Untuk menentukan credential:

```bash
sudo bash scripts/install-l2tp-ipsec.sh \
  --l2tp-user adminvpn \
  --l2tp-password 'PASSWORD_L2TP_KUAT' \
  --psk 'PSK_IPSEC_KUAT' \
  --pool-start 10.10.10.10 \
  --pool-end 10.10.10.250 \
  --local-ip 10.10.10.1
```

Script menghasilkan ringkasan root-only default:

```text
/root/netmanage-l2tp-credentials.txt
```

Bacanya:

```bash
sudo cat /root/netmanage-l2tp-credentials.txt
sudo chmod 600 /root/netmanage-l2tp-credentials.txt
```

Jangan commit atau kirim credential ke repo/chat.

## Port dan firewall

Minimal:

- UDP 500: IKE;
- UDP 4500: NAT-T;
- UDP 1701: L2TP.

Script mencoba mengizinkan port tersebut bila `ufw` tersedia. Juga pastikan
provider/cloud/security group mengizinkan port yang sama.

## Klien

Gunakan:

- server: IP publik atau DNS;
- IPsec pre-shared key: PSK dari file credential;
- tipe VPN: L2TP/IPsec PSK;
- username/password: credential L2TP;
- authentication: CHAP/MS-CHAPv2 sesuai klien.

Windows/mobile dapat meminta pilihan "L2TP/IPsec with pre-shared key",
"Use PSK", atau "Certificate" tergantung OS.

Contoh Mikrotik RouterOS client:

```text
/interface l2tp-client
add name=l2tp-to-platform connect-to=<IP_OR_DNS> \
    user=<L2TP_USER> password=<L2TP_PASSWORD> \
    ipsec-secret=<IPSEC_PSK> use-ipsec=yes disabled=no
```

Konfigurasi eksak IPsec profile dapat berbeda menurut versi RouterOS.
Verifikasi metode IKEv1/PSK/NAT-T didukung profile router.

## Pemeriksaan server

```bash
sudo ipsec status
sudo ipsec statusall
sudo systemctl status strongswan-starter --no-pager
sudo systemctl status xl2tpd --no-pager
sudo journalctl -u strongswan-starter -n 100 --no-pager
sudo journalctl -u xl2tpd -n 100 --no-pager
sudo ss -lunp | grep -E ':500|:4500|:1701'
```

## Tambah user L2TP

Tambahkan baris ke `/etc/ppp/chap-secrets`:

```text
username * password *
```

Contoh:

```bash
sudo sh -c 'printf "%s * %s *\n" "username" "password-kuat" >> /etc/ppp/chap-secrets'
sudo chmod 600 /etc/ppp/chap-secrets
sudo systemctl restart xl2tpd
```

Password tidak boleh ditulis ke shell history; prefer input aman/skrip
interaktif untuk production.

## Integrasi NetManage

NetManage saat ini mengharapkan VPN API Management terpisah:

- `.env`: `VPN_DRIVER=real`;
- `VPN_API_BASE_URL`;
- `VPN_API_USERNAME`;
- `VPN_API_PASSWORD`;
- endpoint `POST /users` dan `POST /port-forwardings`;
- Basic Auth dari aplikasi.

Menginstal xl2tpd/StrongSwan saja **tidak otomatis membuat API** yang
dibutuhkan NetManage. Untuk fitur pembuatan akun dan port forwarding dari
dashboard, pasang VPN API Management yang kompatibel dengan kontrak aplikasi,
atau kembangkan adapter/API yang memenuhi endpoint tersebut.

API VPN harus dilindungi HTTPS/TLS atau jaringan private yang dipercaya,
sertakan autentikasi kuat, whitelist source IP, audit log, dan rotasi
credential.
