CREATE TABLE "battles" (
	"id" text PRIMARY KEY NOT NULL,
	"attacker_id" uuid NOT NULL,
	"defender_id" uuid,
	"mode" text NOT NULL,
	"opponent" text NOT NULL,
	"day" text NOT NULL,
	"status" text NOT NULL,
	"result" text,
	"stolen" integer DEFAULT 0 NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	"reward_day" text,
	"created_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "farms" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"state" jsonb NOT NULL,
	"rev" integer DEFAULT 1 NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"total_level" integer DEFAULT 0 NOT NULL,
	"battle_points" integer DEFAULT 0 NOT NULL,
	"wins" integer DEFAULT 0 NOT NULL,
	"losses" integer DEFAULT 0 NOT NULL,
	"has_team" boolean DEFAULT false NOT NULL,
	"last_on_time_day" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trade_offers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"creator_id" uuid NOT NULL,
	"target_id" uuid,
	"responder_id" uuid,
	"offer" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"checkin_id" text NOT NULL,
	"display_name" text NOT NULL,
	"timezone" text NOT NULL,
	"inbox_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "users_checkin_id_unique" UNIQUE("checkin_id")
);
--> statement-breakpoint
ALTER TABLE "battles" ADD CONSTRAINT "battles_attacker_id_users_id_fk" FOREIGN KEY ("attacker_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "battles" ADD CONSTRAINT "battles_defender_id_users_id_fk" FOREIGN KEY ("defender_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "farms" ADD CONSTRAINT "farms_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_offers" ADD CONSTRAINT "trade_offers_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_offers" ADD CONSTRAINT "trade_offers_target_id_users_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_offers" ADD CONSTRAINT "trade_offers_responder_id_users_id_fk" FOREIGN KEY ("responder_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "battles_one_paid_win" ON "battles" USING btree ("attacker_id","defender_id","reward_day");--> statement-breakpoint
CREATE INDEX "battles_defender" ON "battles" USING btree ("defender_id","ended_at");--> statement-breakpoint
CREATE INDEX "battles_attacker" ON "battles" USING btree ("attacker_id","created_at");--> statement-breakpoint
CREATE INDEX "farms_total_level" ON "farms" USING btree ("total_level");--> statement-breakpoint
CREATE INDEX "farms_battle_points" ON "farms" USING btree ("battle_points");--> statement-breakpoint
CREATE INDEX "farms_checked_at" ON "farms" USING btree ("checked_at");--> statement-breakpoint
CREATE INDEX "trade_offers_status" ON "trade_offers" USING btree ("status");--> statement-breakpoint
CREATE INDEX "trade_offers_creator" ON "trade_offers" USING btree ("creator_id");--> statement-breakpoint
CREATE INDEX "trade_offers_target" ON "trade_offers" USING btree ("target_id");--> statement-breakpoint
CREATE INDEX "trade_offers_responder" ON "trade_offers" USING btree ("responder_id");