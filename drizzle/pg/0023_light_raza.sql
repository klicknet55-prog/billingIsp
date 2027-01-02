ALTER TABLE "tenant_vpn_account" ADD COLUMN "winbox_port_forward_name" text;--> statement-breakpoint
ALTER TABLE "tenant_vpn_account" ADD COLUMN "winbox_listen_port" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_vpn_account_winbox_pf_name_idx" ON "tenant_vpn_account" USING btree ("winbox_port_forward_name");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_vpn_account_winbox_listen_port_idx" ON "tenant_vpn_account" USING btree ("winbox_listen_port");