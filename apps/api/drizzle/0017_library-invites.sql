CREATE TABLE "library_invite_uses" (
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"invite_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "library_invite_uses_invite_id_account_id_pk" PRIMARY KEY("invite_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "library_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"role" "member_role" NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"max_uses" integer,
	"uses" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "library_invites_codeHash_unique" UNIQUE("code_hash"),
	CONSTRAINT "library_invites_library_id_id_key" UNIQUE("library_id","id")
);
--> statement-breakpoint
ALTER TABLE "library_invite_uses" ADD CONSTRAINT "library_invite_uses_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_invite_uses" ADD CONSTRAINT "library_invite_uses_invite_id_fk" FOREIGN KEY ("library_id","invite_id") REFERENCES "public"."library_invites"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_invites" ADD CONSTRAINT "library_invites_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_invites" ADD CONSTRAINT "library_invites_created_by_accounts_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "library_invites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "library_invites" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
-- Redeeming a library invite finds it before its library is known (ADR-0013, D13.2).
CREATE POLICY "library_invite_code_lookup" ON "library_invites" FOR SELECT USING ("code_hash" = nullif(current_setting('app.code_hash', true), ''));--> statement-breakpoint
ALTER TABLE "library_invite_uses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "library_invite_uses" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
-- An approved library always keeps an admin (ADR-0013, D13.1). The app checks first, under a
-- lock on the library's admins; this catches anything that slips past. It runs as the table
-- owner so it sees every membership of the library, whatever the caller's scope.
CREATE FUNCTION "library_keeps_an_admin"() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM libraries WHERE id = OLD.library_id AND status = 'approved')
     AND NOT EXISTS (SELECT 1 FROM memberships WHERE library_id = OLD.library_id AND role = 'admin') THEN
    RAISE EXCEPTION 'library % would have no admin', OLD.library_id USING ERRCODE = '23514', CONSTRAINT = 'library_keeps_an_admin';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "library_keeps_an_admin" AFTER UPDATE OR DELETE ON "memberships" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.role = 'admin') EXECUTE FUNCTION "library_keeps_an_admin"();
