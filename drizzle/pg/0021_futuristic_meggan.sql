ALTER TABLE "invoice" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "cancelled_by" text;--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "cancellation_reason" text;--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "customer_due_date_before" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "customer_due_date_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_cancelled_by_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;