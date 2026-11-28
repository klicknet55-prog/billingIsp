-- Contoh import data pelanggan dari CSV hasil normalisasi file XLS.
-- Jalankan di SQLite CLI dari direktori yang berisi pelanggan_normalized.csv.
-- Isi TENANT_ID terlebih dahulu. Script hanya menambah baris; tidak menghapus data.
-- Data hasil insert tidak disinkronkan ke MikroTik.
--
-- Header CSV:
-- nama,no_wa,pppoe_username,package_name,package_price,billing_day,address,
-- latitude,longitude,registration_date,router_name,odp_code
-- registration_date harus YYYY-MM-DD. Kolom opsional boleh kosong.
-- Pemetaan dari XLS: nama,telepon,ppoe,paket_nama,paket_tarif,tanggal,
-- alamat/area,Lat Long,Tanggal Register,Mikrotik,ODP.
-- Pecah Lat Long menjadi latitude/longitude; tanggal billing menjadi angka hari;
-- Tanggal Register menjadi YYYY-MM-DD. Nilai hari > 28 mengikuti aturan aplikasi
-- dan dibatasi ke tanggal 28. Kolom diskon dan pembayaran tidak diimpor.

.bail on
.mode csv

BEGIN IMMEDIATE;

CREATE TEMP TABLE import_config (
  tenant_id TEXT NOT NULL,
  created_by TEXT
);
INSERT INTO import_config VALUES ('GANTI_DENGAN_TENANT_ID', NULL);

CREATE TEMP TABLE import_pelanggan_stage (
  nama TEXT,
  no_wa TEXT,
  pppoe_username TEXT,
  package_name TEXT,
  package_price INTEGER,
  billing_day INTEGER,
  address TEXT,
  latitude REAL,
  longitude REAL,
  registration_date TEXT,
  router_name TEXT,
  odp_code TEXT
);

.import --skip 1 pelanggan_normalized.csv import_pelanggan_stage

-- Validasi sebelum insert: semua hasil di bawah harus bernilai 0.
SELECT 'CSV kosong' AS masalah
WHERE NOT EXISTS (SELECT 1 FROM import_pelanggan_stage);

SELECT 'Data wajib kosong' AS masalah, rowid
FROM import_pelanggan_stage
WHERE trim(coalesce(nama, '')) = ''
   OR trim(coalesce(no_wa, '')) = ''
   OR trim(coalesce(pppoe_username, '')) = ''
   OR trim(coalesce(package_name, '')) = ''
   OR package_price IS NULL;

SELECT 'Nomor WhatsApp duplikat di CSV' AS masalah, lower(trim(no_wa)) AS nilai
FROM import_pelanggan_stage
GROUP BY lower(trim(no_wa))
HAVING count(*) > 1;

SELECT 'Nomor WhatsApp sudah terdaftar' AS masalah, s.no_wa
FROM import_pelanggan_stage s
CROSS JOIN import_config c
JOIN pelanggan p
  ON p.tenant_id = c.tenant_id
 AND lower(trim(p.no_wa)) = lower(trim(s.no_wa));

SELECT 'Paket tidak cocok tepat satu kali' AS masalah, s.package_name, s.package_price,
       (SELECT count(*) FROM paket_internet p
        WHERE p.tenant_id = c.tenant_id
          AND lower(trim(p.nama)) = lower(trim(s.package_name))
          AND p.harga_bulanan = s.package_price
          AND p.is_active = 1) AS jumlah_cocok
FROM import_pelanggan_stage s
CROSS JOIN import_config c
WHERE (SELECT count(*) FROM paket_internet p
       WHERE p.tenant_id = c.tenant_id
         AND lower(trim(p.nama)) = lower(trim(s.package_name))
         AND p.harga_bulanan = s.package_price
         AND p.is_active = 1) <> 1;

SELECT 'Router tidak cocok dengan paket' AS masalah, s.router_name, s.package_name
FROM import_pelanggan_stage s
CROSS JOIN import_config c
JOIN paket_internet p
  ON p.tenant_id = c.tenant_id
 AND lower(trim(p.nama)) = lower(trim(s.package_name))
 AND p.harga_bulanan = s.package_price
 AND p.is_active = 1
WHERE trim(coalesce(s.router_name, '')) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM router r
    WHERE r.tenant_id = c.tenant_id
      AND r.id = p.router_id
      AND lower(trim(r.nama)) = lower(trim(s.router_name))
  );

SELECT 'Kode ODP tidak ditemukan' AS masalah, s.odp_code
FROM import_pelanggan_stage s
CROSS JOIN import_config c
WHERE trim(coalesce(s.odp_code, '')) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM odp o
    WHERE o.tenant_id = c.tenant_id
      AND lower(trim(o.kode)) = lower(trim(s.odp_code))
  );

-- Hentikan seluruh script bila ada data wajib kosong, duplikat, atau relasi tidak cocok.
CREATE TEMP TABLE import_guard (ok INTEGER);
CREATE TEMP TRIGGER validate_import_guard
BEFORE INSERT ON import_guard
BEGIN
  SELECT RAISE(ABORT, 'CSV kosong')
  WHERE NOT EXISTS (SELECT 1 FROM import_pelanggan_stage);

  SELECT RAISE(ABORT, 'Ada data wajib kosong')
  WHERE EXISTS (
    SELECT 1 FROM import_pelanggan_stage
    WHERE trim(coalesce(nama, '')) = ''
       OR trim(coalesce(no_wa, '')) = ''
       OR trim(coalesce(pppoe_username, '')) = ''
       OR trim(coalesce(package_name, '')) = ''
       OR package_price IS NULL
  );

  SELECT RAISE(ABORT, 'Nomor WhatsApp duplikat di CSV')
  WHERE EXISTS (
    SELECT lower(trim(no_wa))
    FROM import_pelanggan_stage
    GROUP BY lower(trim(no_wa))
    HAVING count(*) > 1
  );

  SELECT RAISE(ABORT, 'Nomor WhatsApp sudah terdaftar')
  WHERE EXISTS (
    SELECT 1
    FROM import_pelanggan_stage s
    CROSS JOIN import_config c
    JOIN pelanggan p
      ON p.tenant_id = c.tenant_id
     AND lower(trim(p.no_wa)) = lower(trim(s.no_wa))
  );

  SELECT RAISE(ABORT, 'Username PPPoE duplikat pada router yang sama di CSV')
  WHERE EXISTS (
    SELECT lower(trim(s.pppoe_username)), p.router_id
    FROM import_pelanggan_stage s
    CROSS JOIN import_config c
    JOIN paket_internet p
      ON p.tenant_id = c.tenant_id
     AND lower(trim(p.nama)) = lower(trim(s.package_name))
     AND p.harga_bulanan = s.package_price
     AND p.is_active = 1
    GROUP BY lower(trim(s.pppoe_username)), p.router_id
    HAVING count(*) > 1
  );

  SELECT RAISE(ABORT, 'Username PPPoE sudah terdaftar pada router tujuan')
  WHERE EXISTS (
    SELECT 1
    FROM import_pelanggan_stage s
    CROSS JOIN import_config c
    JOIN paket_internet p
      ON p.tenant_id = c.tenant_id
     AND lower(trim(p.nama)) = lower(trim(s.package_name))
     AND p.harga_bulanan = s.package_price
     AND p.is_active = 1
    JOIN pelanggan existing
      ON existing.tenant_id = c.tenant_id
     AND existing.router_id = p.router_id
     AND lower(trim(existing.connection_username)) = lower(trim(s.pppoe_username))
  );

  SELECT RAISE(ABORT, 'Paket tidak cocok tepat satu kali')
  WHERE EXISTS (
    SELECT 1
    FROM import_pelanggan_stage s
    CROSS JOIN import_config c
    WHERE (SELECT count(*) FROM paket_internet p
           WHERE p.tenant_id = c.tenant_id
             AND lower(trim(p.nama)) = lower(trim(s.package_name))
             AND p.harga_bulanan = s.package_price
             AND p.is_active = 1) <> 1
  );

  SELECT RAISE(ABORT, 'Router tidak cocok dengan paket')
  WHERE EXISTS (
    SELECT 1
    FROM import_pelanggan_stage s
    CROSS JOIN import_config c
    JOIN paket_internet p
      ON p.tenant_id = c.tenant_id
     AND lower(trim(p.nama)) = lower(trim(s.package_name))
     AND p.harga_bulanan = s.package_price
     AND p.is_active = 1
    WHERE trim(coalesce(s.router_name, '')) <> ''
      AND NOT EXISTS (
        SELECT 1 FROM router r
        WHERE r.tenant_id = c.tenant_id
          AND r.id = p.router_id
          AND lower(trim(r.nama)) = lower(trim(s.router_name))
      )
  );

  SELECT RAISE(ABORT, 'Kode ODP tidak ditemukan')
  WHERE EXISTS (
    SELECT 1
    FROM import_pelanggan_stage s
    CROSS JOIN import_config c
    WHERE trim(coalesce(s.odp_code, '')) <> ''
      AND NOT EXISTS (
        SELECT 1 FROM odp o
        WHERE o.tenant_id = c.tenant_id
          AND lower(trim(o.kode)) = lower(trim(s.odp_code))
      )
  );
END;
INSERT INTO import_guard VALUES (1);

-- Billing day mengikuti aturan aplikasi: nilai di atas 28 dibatasi menjadi 28.
WITH mapped AS (
  SELECT
    s.*,
    c.tenant_id,
    c.created_by,
    p.id AS package_id,
    p.router_id,
    p.tipe AS connection_type,
    o.id AS odp_id,
    min(28, max(1, coalesce(
      s.billing_day,
      cast(strftime('%d', 'now', '+7 hours') AS INTEGER)
    ))) AS bill_day
  FROM import_pelanggan_stage s
  CROSS JOIN import_config c
  JOIN paket_internet p
    ON p.tenant_id = c.tenant_id
   AND lower(trim(p.nama)) = lower(trim(s.package_name))
   AND p.harga_bulanan = s.package_price
   AND p.is_active = 1
  LEFT JOIN odp o
    ON o.tenant_id = c.tenant_id
   AND lower(trim(o.kode)) = lower(trim(s.odp_code))
  WHERE NOT EXISTS (
    SELECT 1
    FROM pelanggan existing
    WHERE existing.tenant_id = c.tenant_id
      AND lower(trim(existing.no_wa)) = lower(trim(s.no_wa))
  )
),
due_dates AS (
  SELECT
    mapped.*,
    CASE
      WHEN date(
        date('now', '+7 hours', 'start of month'),
        printf('+%d days', bill_day - 1)
      ) < date('now', '+7 hours')
      THEN date(
        date('now', '+7 hours', 'start of month', '+1 month'),
        printf('+%d days', bill_day - 1)
      )
      ELSE date(
        date('now', '+7 hours', 'start of month'),
        printf('+%d days', bill_day - 1)
      )
    END AS next_due_date
  FROM mapped
)
INSERT INTO pelanggan (
  id,
  tenant_id,
  nama,
  no_wa,
  connection_type,
  connection_username,
  connection_password,
  alamat,
  latitude,
  longitude,
  paket_internet_id,
  router_id,
  odp_id,
  tgl_daftar,
  tgl_jatuh_tempo,
  created_by
)
SELECT
  'pel_' || lower(hex(randomblob(10))),
  tenant_id,
  trim(nama),
  trim(no_wa),
  connection_type,
  trim(pppoe_username),
  NULL,
  nullif(trim(address), ''),
  latitude,
  longitude,
  package_id,
  router_id,
  odp_id,
  CASE WHEN trim(coalesce(registration_date, '')) = '' THEN NULL
       ELSE unixepoch(registration_date || 'T00:00:00+07:00') END,
  unixepoch(next_due_date || 'T00:00:00+07:00'),
  created_by
FROM due_dates;

SELECT changes() AS pelanggan_ditambahkan;
COMMIT;
