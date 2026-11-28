ALTER TABLE "pelanggan" ADD COLUMN "diskon_reguler_tipe" text DEFAULT 'nominal' NOT NULL;--> statement-breakpoint
ALTER TABLE "pelanggan" ADD COLUMN "diskon_reguler_nilai" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_duitku_config" ADD COLUMN "diskon_gateway_tipe" text DEFAULT 'nominal' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenant_duitku_config" ADD COLUMN "diskon_gateway_nilai" integer DEFAULT 0 NOT NULL;
