CREATE TYPE "public"."member_role" AS ENUM('viewer', 'editor', 'admin');--> statement-breakpoint
CREATE TYPE "public"."server_action_kind" AS ENUM('library_approval', 'backup_problem');--> statement-breakpoint
CREATE TYPE "public"."server_action_status" AS ENUM('open', 'done', 'declined');--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"disabled_at" timestamp with time zone,
	"last_library_id" uuid
);
--> statement-breakpoint
CREATE TABLE "identities" (
	"issuer" text NOT NULL,
	"subject" text NOT NULL,
	"account_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identities_issuer_subject_pk" PRIMARY KEY("issuer","subject")
);
--> statement-breakpoint
CREATE TABLE "memberships" (
	"library_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"role" "member_role" NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memberships_library_id_account_id_pk" PRIMARY KEY("library_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "server_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "server_action_kind" NOT NULL,
	"library_id" uuid,
	"summary" text NOT NULL,
	"status" "server_action_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" text
);
--> statement-breakpoint
DELETE FROM "sessions";--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "kind" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."session_kind";--> statement-breakpoint
CREATE TYPE "public"."session_kind" AS ENUM('account', 'viewer');--> statement-breakpoint
ALTER TABLE "sessions" ALTER COLUMN "kind" SET DATA TYPE "public"."session_kind" USING "kind"::"public"."session_kind";--> statement-breakpoint
ALTER TABLE "edit_operations" ADD COLUMN "account_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "edit_operations" ALTER COLUMN "account_id" SET DEFAULT (current_setting('app.account_id'))::uuid;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "account_id" uuid;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_last_library_id_libraries_id_fk" FOREIGN KEY ("last_library_id") REFERENCES "public"."libraries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identities" ADD CONSTRAINT "identities_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "server_actions" ADD CONSTRAINT "server_actions_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_email_lower_idx" ON "accounts" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "identities_account_id_index" ON "identities" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "memberships_account_id_index" ON "memberships" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "server_actions_status_created_at_index" ON "server_actions" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "server_actions_library_id_index" ON "server_actions" USING btree ("library_id");--> statement-breakpoint
ALTER TABLE "edit_operations" ADD CONSTRAINT "edit_operations_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "libraries" ADD CONSTRAINT "libraries_created_by_account_id_accounts_id_fk" FOREIGN KEY ("created_by_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sessions_account_id_index" ON "sessions" USING btree ("account_id");--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_kind_check" CHECK (("sessions"."kind" = 'account' and "sessions"."account_id" is not null and "sessions"."invite_id" is null)
        or ("sessions"."kind" = 'viewer' and "sessions"."invite_id" is not null and "sessions"."library_id" is not null));--> statement-breakpoint
-- Row-level security for account data (ADR-0010, D10.5): a connection sees its own account
-- (app.account_id), the libraries it belongs to or asked for, and the members of its current
-- library (app.library_id). The subqueries make Postgres read each setting once per query.
ALTER TABLE "libraries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_access" ON "libraries" FOR SELECT USING (
  "id" = (select nullif(current_setting('app.library_id', true), '')::uuid)
  OR "created_by_account_id" = (select nullif(current_setting('app.account_id', true), '')::uuid)
  OR exists (
    select 1 from "memberships" m
    where m."library_id" = "libraries"."id"
      and m."account_id" = (select nullif(current_setting('app.account_id', true), '')::uuid)
  )
);--> statement-breakpoint
CREATE POLICY "library_request" ON "libraries" FOR INSERT WITH CHECK (
  "status" = 'pending'
  AND "created_by_account_id" = (select nullif(current_setting('app.account_id', true), '')::uuid)
);--> statement-breakpoint
ALTER TABLE "memberships" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "membership_access" ON "memberships" USING (
  "library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)
  OR "account_id" = (select nullif(current_setting('app.account_id', true), '')::uuid)
) WITH CHECK (
  "library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)
);--> statement-breakpoint
ALTER TABLE "accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "account_access" ON "accounts" USING (
  "id" = (select nullif(current_setting('app.account_id', true), '')::uuid)
  OR exists (
    select 1 from "memberships" m
    where m."account_id" = "accounts"."id"
      and m."library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)
  )
) WITH CHECK (
  "id" = (select nullif(current_setting('app.account_id', true), '')::uuid)
);
