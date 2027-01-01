# Panduan Instalasi Production: PostgreSQL + systemd

Dokumen ini ringkas jalur instalasi NetManage untuk VPS Linux dengan PostgreSQL sebagai database production dan systemd sebagai pengelola proses. Jalur ini memprioritaskan:

- PostgreSQL untuk database production;
- systemd untuk aplikasi web, worker antrian, cron, dan backup;
- Redis untuk BullMQ;
- Nginx sebagai reverse proxy dan Certbot untuk HTTPS.

Panduan diasumsikan menggunakan Debian/Ubuntu.

## Installer otomatis

Repository menyediakan installer berulang untuk Debian/Ubuntu:

```bash
cd <direktori-aplikasi>
sudo APP_USER=netmanage DOMAIN=bill.example.com CERTBOT_EMAIL=admin@example.com \
  DB_PASSWORD='password-kuat' \
  bash scripts/install-production-postgres-systemd.sh --setup-mode wizard
```

Mode default adalah `wizard`: installer membuat PostgreSQL, `.env`, build,
systemd, Nginx/HTTPS, tetapi tidak menjalankan migrasi database. Database
disiapkan dari `/install` untuk instalasi baru, migrasi SQLite, atau restore
PostgreSQL ke database kosong.

Untuk deployment production yang menjalankan migrasi database otomatis:

```bash
sudo bash scripts/install-production-postgres-systemd.sh \
  --setup-mode production \
  --app-user netmanage \
  --domain bill.example.com \
  --db-password 'password-kuat'
```

`--skip-db-migrate` adalah alias mode `wizard`; `--migrate-db` adalah alias
mode `production`.

Jika variabel tidak diberikan, installer akan meminta user aplikasi/domain/password
secara interaktif. Installer menjalankan pengecekan stack, memasang paket,
menyiapkan PostgreSQL/Redis/systemd/Nginx, membangun aplikasi, lalu mencetak
checklist akhir. Tinjau dan backup aplikasi/database lama sebelum menjalankan
installer pada server yang sudah berisi data production.

Pemeriksaan tanpa instalasi:

```bash
sudo bash scripts/install-production-postgres-systemd.sh --check-only \
  --app-user netmanage --domain bill.example.com
```

Untuk server yang belum siap DNS/port 80/443, HTTPS dapat dilewati secara
eksplisit:

```bash
sudo bash scripts/install-production-postgres-systemd.sh --skip-https
```

Untuk production HTTPS, berikan email Certbot agar pencatatan dan pemulihan
sertifikat lebih baik:

```bash
sudo bash scripts/install-production-postgres-systemd.sh \
  --email admin@example.com
```

User aplikasi dapat berupa user non-root atau `root`. Jika dijalankan sebagai
root dan `--app-user` tidak diberikan, installer menawarkan `root` sebagai
default. Jika dijalankan melalui `sudo` oleh user lain, user pemanggil dari
`SUDO_USER` digunakan sebagai default aplikasi. Jalankan aplikasi sebagai root
hanya bila kebijakan server Anda memang mengizinkan; mode non-root tetap
didukung dan direkomendasikan untuk hardening.

## 1. Komponen yang diperlukan

| Komponen | Fungsi |
|---|---|
| Node.js 20.9+ atau 22 LTS | Menjalankan Next.js dan skrip migrasi |
| npm | Instalasi dependensi |
| Git | Mengambil dan memperbarui kode |
| PostgreSQL 15+ | Database production |
| PostgreSQL client tools | `pg_dump`, migrasi, dan backup |
| Redis | Antrian BullMQ; dapat dipakai bersama proses web |
| systemd | Menjalankan dan memantau service aplikasi |
| Nginx | Reverse proxy ke Next.js |
| Certbot/plugin Nginx | Sertifikat TLS/HTTPS |
| UFW atau firewall VPS | Membatasi port publik |

Opsional:

- fail2ban untuk hardening SSH/login;
- Penyedia DNS/HTTPS untuk domain aplikasi;
- Penyedia object storage atau penyimpanan terpisah untuk backup eksternal;
- WhatsApp/GOWA, Duitku, dan Mikrotik sesuai integrasi production.

## 2. Siapkan server dan akun aplikasi

Login sebagai user dengan akses `sudo`, lalu buat user khusus untuk aplikasi:

```bash
sudo adduser netmanage
sudo usermod -aG sudo netmanage
sudo -u netmanage -i
```

> Untuk server yang sudah memiliki user aplikasi (misalnya `tunnelhost-billisp`), gunakan user tersebut dan sesuaikan semua path serta unit systemd.

Pasang paket dasar:

```bash
sudo apt update
sudo apt install -y git curl ca-certificates ufw nginx certbot python3-certbot-nginx \
  postgresql postgresql-contrib postgresql-client redis-server
```

Aktifkan layanan:

```bash
sudo systemctl enable --now postgresql redis-server
sudo systemctl enable --now nginx
sudo systemctl status postgresql redis-server nginx --no-pager
redis-cli ping
# Harus menghasilkan PONG
```

Pasang Node.js 22 LTS. Contoh menggunakan NodeSource:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node --version
npm --version
```

Node.js versi 20.9+ atau 22 LTS yang didukung Next.js dapat digunakan sebagai alternatif.

## 3. Buat database PostgreSQL

Ganti password dan nama database bila diperlukan:

```bash
sudo -u postgres psql
```

Di prompt PostgreSQL:

```sql
CREATE USER netmanage WITH PASSWORD 'GANTI_PASSWORD_KUAT';
CREATE DATABASE netmanage OWNER netmanage;
\c netmanage
GRANT ALL ON SCHEMA public TO netmanage;
\q
```

Untuk PostgreSQL modern, pastikan pemilik database/schema adalah user aplikasi. Database dibuat dengan owner yang benar menghindari kegagalan migrasi pada tabel `public`.

Uji koneksi:

```bash
psql "postgresql://netmanage:GANTI_PASSWORD_KUAT@127.0.0.1:5432/netmanage"
```

Jika PostgreSQL hanya mendengarkan pada socket lokal dan autentikasi tidak menerima password, sesuaikan `pg_hba.conf` dan pengaturan jaringan PostgreSQL dengan pola deployment server Anda.

## 4. Ambil kode dan pasang dependensi

Contoh path dan domain:

- user aplikasi: `netmanage`;
- aplikasi: `/home/netmanage/billingIsp`;
- domain: `bill.example.com`;
- port lokal: `3000`.

```bash
sudo -u netmanage -i
mkdir -p ~/htdocs
cd ~/htdocs
git clone https://github.com/klicknet55-prog/billingIsp.git
cd billingIsp
npm ci --include=dev
npm run uploads:ensure-dirs
```

Jika repository sudah diklon, gunakan branch production yang telah ditentukan:

```bash
git fetch origin
git checkout <branch-production>
git pull --ff-only
```

## 5. Konfigurasi environment

Salin template:

```bash
cp .env.example .env
chmod 600 .env
```

Minimal `.env` untuk production:

```env
NODE_ENV=production
PORT=3000
NEXT_PUBLIC_APP_URL=https://bill.example.com

DATABASE_DRIVER=postgres
DATABASE_URL=postgresql://netmanage:GANTI_PASSWORD_KUAT@127.0.0.1:5432/netmanage

AUTH_SECRET=GANTI_DENGAN_SECRET_PANJANG_ACAK
CRON_SECRET=GANTI_DENGAN_SECRET_CRON_ACAK
APP_TIMEZONE=Asia/Jakarta
NEXT_PUBLIC_APP_TIMEZONE=Asia/Jakarta

REDIS_URL=redis://127.0.0.1:6379/0
QUEUE_DRIVER=redis
QUEUE_CONCURRENCY=5

DEPLOY_USE_SYSTEMD=true
DEPLOY_ENABLED=true
DEPLOY_PM2_APP=billisp
DEPLOY_PM2_WORKER_APP=billisp-worker
```

Updater berjalan sebagai user service (`netmanage`) dan memakai `sudo -n` untuk meminta systemd menjalankan restart di transient unit terpisah. Ini mencegah proses updater ikut mati saat service aplikasi dihentikan. Unit web harus menggunakan `NoNewPrivileges=false` agar `sudo` dapat bekerja; akses root tetap dibatasi ke dua perintah restart berikut. Worker tetap dapat memakai `NoNewPrivileges=true`.

```bash
sudo visudo -f /etc/sudoers.d/billisp-deploy
```

Tambahkan:

```sudoers
netmanage ALL=(root) NOPASSWD: /usr/bin/systemd-run --unit=billisp-deploy-restart.service --collect --wait --pipe /usr/bin/systemctl restart billisp
netmanage ALL=(root) NOPASSWD: /usr/bin/systemd-run --unit=billisp-deploy-restart.service --collect --wait --pipe /usr/bin/systemctl restart billisp billisp-worker
```

Validasi aturan:

```bash
sudo visudo -cf /etc/sudoers.d/billisp-deploy
sudo -l -U netmanage
```

Untuk unit web yang sudah terpasang, buat drop-in jika `NoNewPrivileges` masih `true`:

```bash
sudo systemctl edit billisp
```

Isi drop-in:

```ini
[Service]
NoNewPrivileges=false
```

Lalu jalankan `sudo systemctl daemon-reload` dan restart unit. Pastikan `sudo systemctl show billisp -p NoNewPrivileges` menghasilkan `NoNewPrivileges=no`.

Updater menunggu hasil perintah restart. Jika restart mematikan proses deploy sebelum status akhir tersimpan, dashboard memverifikasi bahwa proses aplikasi baru sudah berjalan sebelum menyatakan deploy sukses.

Karakter khusus pada password PostgreSQL dalam URL harus di-URL-encode, misalnya `@` menjadi `%40`, `:` menjadi `%3A`, `/` menjadi `%2F`, dan `#` menjadi `%23`.

Hasilkan secret acak:

```bash
openssl rand -base64 48
```

Integrasi dapat diatur sesuai kebutuhan:

```env
MIKROTIK_DRIVER=mock
DUITKU_DRIVER=mock
WHATSAPP_DRIVER=mock
MAPS_DRIVER=mock
```

Gunakan `real` beserta kredensial/konfigurasi tenant yang valid hanya untuk production.

## 6. Migrasi dan build

Untuk deploy server baru/target PostgreSQL:

```bash
npm run db:migrate
npm run db:ensure-schema
npm run build
```

`db:migrate` memilih migrasi sesuai `DATABASE_DRIVER`. Untuk jalur eksplisit PostgreSQL, gunakan `npm run db:migrate:pg` sebagai pengganti `npm run db:migrate`, bukan dijalankan berulang. Jangan jalankan `db:seed` pada database production yang sudah berisi data. Seed akan mengganti/menghapus data demo dan tidak boleh digunakan pada sistem live.

Untuk database PostgreSQL kosong, jalankan migrasi formal tanpa seed. Verifikasi tabel:

```bash
psql "postgresql://netmanage:GANTI_PASSWORD_KUAT@127.0.0.1:5432/netmanage" \
  -c "\dt"
```

## 7. Setup systemd

Jalur otomatis tersedia:

```bash
sudo bash scripts/setup-systemd.sh
```

Script mendeteksi `DATABASE_DRIVER=postgres`, menyiapkan Redis bila diperlukan, dan membuat unit untuk web, worker, cron, serta backup. Karena script meminta konfirmasi dan dapat mengubah/berhenti PM2, jalankan di maintenance window atau fresh server. Pastikan `.env` sudah ada dan user aplikasi sudah benar.

Untuk fresh install dan unit PostgreSQL bernama `billisp`, unit yang umum dibuat:

- `billisp.service` — Next.js web;
- `billisp-worker.service` — worker BullMQ;
- `billisp-cron.service` dan `billisp-cron.timer` — cron billing;
- `billisp-backup.service` dan `billisp-backup.timer` — backup.

Nama exact dapat berbeda jika script memilih nama lain berdasarkan environment.

Contoh unit web minimal, jika perlu dibuat manual:

```ini
[Unit]
Description=NetManage ISP Billing Web (PostgreSQL)
After=network.target postgresql.service redis-server.service
Requires=postgresql.service redis-server.service

[Service]
Type=simple
User=netmanage
Group=netmanage
WorkingDirectory=/home/netmanage/htdocs/billingIsp
Environment="NODE_ENV=production"
Environment="PORT=3000"
EnvironmentFile=/home/netmanage/htdocs/billingIsp/.env
ExecStart=/usr/bin/node /home/netmanage/htdocs/billingIsp/node_modules/.bin/next start
Restart=always
RestartSec=10
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

Sesuaikan `User`, `Group`, dan `WorkingDirectory` sesuai server.

Jika unit dibuat manual:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now billisp
sudo systemctl enable --now billisp-worker
sudo systemctl enable --now billisp-cron.timer
sudo systemctl status billisp billisp-worker billisp-cron.timer --no-pager
```

Redis dapat berjalan sebagai unit terpisah dan tidak harus direstart bersama aplikasi.

## 8. Nginx dan HTTPS

Buat `/etc/nginx/sites-available/bill.example.com`:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name bill.example.com;

    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
```

Aktifkan dan ujicoba:

```bash
sudo ln -s /etc/nginx/sites-available/bill.example.com \
  /etc/nginx/sites-enabled/bill.example.com
sudo nginx -t
sudo systemctl reload nginx

sudo certbot --nginx -d bill.example.com
sudo nginx -t
sudo systemctl reload nginx
```

Pastikan DNS domain sudah mengarah ke IP VPS sebelum menjalankan Certbot.

## 9. Firewall

Contoh UFW:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
sudo ufw status
```

Jangan buka port PostgreSQL (`5432`) atau Redis (`6379`) ke publik jika keduanya hanya dipakai lokal. Jika aplikasi terpisah dari database/Redis, gunakan firewall dan autentikasi VPN/private network.

## 10. Verifikasi

```bash
sudo systemctl status billisp billisp-worker billisp-cron.timer --no-pager
sudo journalctl -u billisp -n 100 --no-pager
sudo journalctl -u billisp-worker -n 100 --no-pager
curl -I http://127.0.0.1:3000
curl -I https://bill.example.com
redis-cli ping
```

Cek endpoint dan alur aplikasi:

- login superadmin dan owner;
- portal pelanggan;
- OTP/login pelanggan;
- pembayaran dan webhook provider;
- cron (`/api/cron`);
- worker/queue;
- Mikrotik isolir/aktifkan;
- integrasi WhatsApp;
- backup dan restore;
- multi-tenant tidak dapat mengakses data tenant lain.

## 11. Backup dan pemeliharaan

Backup PostgreSQL manual:

```bash
sudo -u postgres pg_dump -Fc netmanage \
  > /var/backups/netmanage/netmanage-$(date +%F-%H%M).dump
```

Untuk password/remote PostgreSQL, dapat menggunakan `pg_dump` + `~/.pgpass`, tetapi jangan menyimpan credential di repository atau unit yang dapat dibaca user lain. Script/setup systemd repo dapat membuat backup otomatis; tinjau path, owner, retention, dan permission sebelum mengaktifkannya.

Update rutin:

```bash
cd /home/netmanage/htdocs/billingIsp
git pull --ff-only
npm ci --include=dev
npm run db:migrate
npm run build
sudo systemctl restart billisp billisp-worker
```

Sebelum perubahan schema, deploy, atau migrasi data: buat backup PostgreSQL dan verifikasi backup dapat direstore.

## 12. Operasional harian

Perintah penting:

```bash
sudo systemctl restart billisp
sudo systemctl restart billisp-worker
sudo systemctl restart billisp-cron.timer
sudo systemctl status billisp billisp-worker billisp-cron.timer
sudo journalctl -u billisp -f
sudo journalctl -u billisp-worker -f
sudo systemctl is-active postgresql redis-server nginx
```

Perbarui aplikasi dan unit setelah deploy:

```bash
sudo systemctl daemon-reload
sudo systemctl restart billisp billisp-worker
```

## 13. Troubleshooting ringkas

### Aplikasi gagal start

```bash
sudo systemctl status billisp --no-pager
sudo journalctl -u billisp -n 200 --no-pager
```

Periksa owner path, `.env`, `DATABASE_URL`, `PORT`, dan keberadaan `.next`.

### PostgreSQL/permission migration gagal

```bash
sudo systemctl status postgresql --no-pager
sudo -u postgres psql -c "\du"
sudo -u postgres psql -d netmanage -c "\dn+"
```

Pastikan owner database/schema dan hak `CREATE` pada `public` sesuai user `netmanage`.

### Redis atau worker bermasalah

```bash
sudo systemctl status redis-server billisp-worker --no-pager
redis-cli ping
sudo journalctl -u billisp-worker -n 200 --no-pager
```

Jika Redis tidak dipakai, set `REDIS_URL` kosong dan `QUEUE_DRIVER` sesuai kebutuhan fallback. Untuk production antrian disarankan Redis aktif.

### HTTPS atau reverse proxy bermasalah

```bash
sudo nginx -t
sudo systemctl status nginx --no-pager
sudo tail -n 100 /var/log/nginx/error.log
```

Pastikan domain mengarah ke VPS, port 80/443 terbuka, dan upstream aplikasi menjawab di port 3000.

## 14. Checklist production

- [ x] DNS domain mengarah ke VPS.
- [ ] PostgreSQL memakai owner/schema yang benar.
- [ ] Password PostgreSQL dan secret `.env` kuat serta unik.
- [ ] `.env` bukan bagian Git dan permission `600`.
- [ ] Migrasi sukses dan backup tersedia.
- [ ] Build production berhasil.
- [ ] systemd web/worker/cron aktif dan enabled.
- [ ] Redis aktif; worker terhubung.
- [ ] Nginx + HTTPS aktif.
- [ ] Firewall membatasi port yang tidak diperlukan.
- [ ] Backup harian dan prosedur restore telah diuji.
- [ ] Smoke test login, OTP, pembayaran, webhook, Mikrotik, dan antrian berhasil.
- [ ] Log/alerting tersedia untuk kegagalan service.
