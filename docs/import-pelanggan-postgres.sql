-- Contoh import data pelanggan dari CSV hasil normalisasi file XLS.
-- Jalankan dengan psql dari direktori yang berisi pelanggan_normalized.csv.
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

\set ON_ERROR_STOP on
\set tenant_id 'GANTI_DENGAN_TENANT_ID'

BEGIN;
SET LOCAL TIME ZONE 'Asia/Jakarta';

CREATE TEMP TABLE import_config (
  tenant_id text NOT NULL,
  created_by text
);
INSERT INTO import_config VALUES (:'tenant_id', NULL);

CREATE TEMP TABLE import_pelanggan_stage (
  nama text,
  no_wa text,
  pppoe_username text,
  package_name text,
  package_price integer,
  billing_day integer,
  address text,
  latitude double precision,
  longitude double precision,
  registration_date date,
  router_name text,
  odp_code text
);

\copy import_pelanggan_stage FROM 'pelanggan_normalized.csv' WITH (FORMAT csv, HEADER true, ENCODING 'UTF8')

-- Tinjau hasil pencocokan; harus tepat satu paket aktif untuk setiap baris.
SELECT
  s.nama,
  s.package_name,
  s.package_price,
  count(p.id) AS package_matches
FROM import_pelanggan_stage s
CROSS JOIN import_config c
LEFT JOIN paket_internet p
  ON p.tenant_id = c.tenant_id
 AND lower(trim(p.nama)) = lower(trim(s.package_name))
 AND p.harga_bulanan = s.package_price
 AND p.is_active = true
GROUP BY s.nama, s.package_name, s.package_price
ORDER BY s.package_name, s.nama;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM import_pelanggan_stage) THEN
    RAISE EXCEPTION 'CSV kosong.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM import_pelanggan_stage
    WHERE coalesce(trim(nama), '') = ''
       OR coalesce(trim(no_wa), '') = ''
       OR coalesce(trim(pppoe_username), '') = ''
       OR coalesce(trim(package_name), '') = ''
       OR package_price IS NULL
  ) THEN
    RAISE EXCEPTION 'Nama, no_wa, username PPPoE, nama paket, dan harga paket wajib diisi.';
  END IF;

  IF EXISTS (
    SELECT lower(trim(no_wa))
    FROM import_pelanggan_stage
    GROUP BY lower(trim(no_wa))
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Ada nomor WhatsApp duplikat di dalam CSV.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM import_pelanggan_stage s
    CROSS JOIN import_config c
    JOIN pelanggan p
      ON p.tenant_id = c.tenant_id
     AND lower(trim(p.no_wa)) = lower(trim(s.no_wa))
  ) THEN
    RAISE EXCEPTION 'Ada nomor WhatsApp yang sudah terdaftar pada tenant tujuan.';
  END IF;

  IF EXISTS (
    SELECT lower(trim(s.pppoe_username)), p.router_id
    FROM import_pelanggan_stage s
    CROSS JOIN import_config c
    JOIN paket_internet p
      ON p.tenant_id = c.tenant_id
     AND lower(trim(p.nama)) = lower(trim(s.package_name))
     AND p.harga_bulanan = s.package_price
     AND p.is_active = true
    GROUP BY lower(trim(s.pppoe_username)), p.router_id
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Ada username PPPoE duplikat pada router yang sama di CSV.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM import_pelanggan_stage s
    CROSS JOIN import_config c
    JOIN paket_internet p
      ON p.tenant_id = c.tenant_id
     AND lower(trim(p.nama)) = lower(trim(s.package_name))
     AND p.harga_bulanan = s.package_price
     AND p.is_active = true
    JOIN pelanggan existing
      ON existing.tenant_id = c.tenant_id
     AND existing.router_id = p.router_id
     AND lower(trim(existing.connection_username)) = lower(trim(s.pppoe_username))
  ) THEN
    RAISE EXCEPTION 'Ada username PPPoE yang sudah terdaftar pada router tujuan.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM import_pelanggan_stage s
    CROSS JOIN import_config c
    WHERE (
      SELECT count(*)
      FROM paket_internet p
      WHERE p.tenant_id = c.tenant_id
        AND lower(trim(p.nama)) = lower(trim(s.package_name))
        AND p.harga_bulanan = s.package_price
        AND p.is_active = true
    ) <> 1
  ) THEN
    RAISE EXCEPTION 'Paket harus cocok tepat satu kali berdasarkan nama dan harga; periksa preview.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM import_pelanggan_stage s
    CROSS JOIN import_config c
    JOIN paket_internet p
      ON p.tenant_id = c.tenant_id
     AND lower(trim(p.nama)) = lower(trim(s.package_name))
     AND p.harga_bulanan = s.package_price
     AND p.is_active = true
    WHERE coalesce(trim(s.router_name), '') <> ''
      AND NOT EXISTS (
        SELECT 1
        FROM router r
        WHERE r.tenant_id = c.tenant_id
          AND r.id = p.router_id
          AND lower(trim(r.nama)) = lower(trim(s.router_name))
      )
  ) THEN
    RAISE EXCEPTION 'Nama Mikrotik di CSV tidak cocok dengan router milik paket pada tenant tujuan.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM import_pelanggan_stage s
    CROSS JOIN import_config c
    WHERE coalesce(trim(s.odp_code), '') <> ''
      AND NOT EXISTS (
        SELECT 1 FROM odp o
        WHERE o.tenant_id = c.tenant_id
          AND lower(trim(o.kode)) = lower(trim(s.odp_code))
      )
  ) THEN
    RAISE EXCEPTION 'Ada kode ODP yang tidak ditemukan pada tenant tujuan.';
  END IF;
END $$;

WITH mapped AS (
  SELECT
    s.*,
    c.tenant_id,
    c.created_by,
    p.id AS package_id,
    p.router_id,
    p.tipe AS connection_type,
    o.id AS odp_id,
    least(28, greatest(
      coalesce(s.billing_day, extract(day FROM current_date)::integer),
      1
    )) AS bill_day
  FROM import_pelanggan_stage s
  CROSS JOIN import_config c
  JOIN paket_internet p
    ON p.tenant_id = c.tenant_id
   AND lower(trim(p.nama)) = lower(trim(s.package_name))
   AND p.harga_bulanan = s.package_price
   AND p.is_active = true
  LEFT JOIN odp o
    ON o.tenant_id = c.tenant_id
   AND lower(trim(o.kode)) = lower(trim(s.odp_code))
),
due_dates AS (
  SELECT
    mapped.*,
    CASE
      WHEN make_date(
        extract(year FROM current_date)::integer,
        extract(month FROM current_date)::integer,
        bill_day
      ) < current_date
      THEN (
        date_trunc('month', current_date::timestamp)
        + interval '1 month'
        + ((bill_day - 1) * interval '1 day')
      )::date
      ELSE make_date(
        extract(year FROM current_date)::integer,
        extract(month FROM current_date)::integer,
        bill_day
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
  'pel_' || replace(gen_random_uuid()::text, '-', ''),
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
  CASE WHEN registration_date IS NULL THEN NULL
       ELSE registration_date::timestamp AT TIME ZONE 'Asia/Jakarta' END,
  next_due_date::timestamp AT TIME ZONE 'Asia/Jakarta',
  created_by
FROM due_dates;

COMMIT;
