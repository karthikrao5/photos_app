CREATE TABLE "device_passwords" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" uuid NOT NULL,
	"library_id" uuid NOT NULL,
	"label" text NOT NULL,
	"folder_name" text NOT NULL,
	"secret_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "device_passwords" ADD CONSTRAINT "device_passwords_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_passwords" ADD CONSTRAINT "device_passwords_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_passwords_account_id_index" ON "device_passwords" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "device_passwords_active_folder_key" ON "device_passwords" USING btree ("library_id","folder_name") WHERE revoked_at is null;--> statement-breakpoint
-- Row-level security: an account sees and revokes only its own device passwords. They're
-- created and checked through the functions below, which apply the rules of D11.4.
ALTER TABLE "device_passwords" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "own_device_passwords" ON "device_passwords" FOR SELECT USING ("account_id" = (select nullif(current_setting('app.account_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "revoke_own_device_passwords" ON "device_passwords" FOR UPDATE USING ("account_id" = (select nullif(current_setting('app.account_id', true), '')::uuid)) WITH CHECK ("account_id" = (select nullif(current_setting('app.account_id', true), '')::uuid));--> statement-breakpoint
-- Creates a device password for the current account in p_library, where the account must be
-- an editor or admin of an approved library. The folder is p_folder, or p_folder-2, -3… if
-- another active device password of the library uses it. Returns the folder, or null when
-- the account may not upload to that library.
CREATE FUNCTION "create_device_password"(p_id text, p_library uuid, p_label text, p_folder text, p_hash text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
declare
  v_account uuid := nullif(current_setting('app.account_id', true), '')::uuid;
  v_folder text := p_folder;
  n int := 1;
begin
  if v_account is null or not exists (
    select 1 from memberships m join libraries l on l.id = m.library_id
    join accounts a on a.id = m.account_id
    where m.library_id = p_library and m.account_id = v_account
      and m.role in ('editor', 'admin') and l.status = 'approved' and a.disabled_at is null
  ) then
    return null;
  end if;
  -- One creation per library at a time, so two devices can't pick the same folder.
  perform pg_advisory_xact_lock(hashtextextended('device-folder:' || p_library::text, 0));
  while exists (select 1 from device_passwords
                where library_id = p_library and folder_name = v_folder and revoked_at is null) loop
    n := n + 1;
    v_folder := p_folder || '-' || n;
  end loop;
  insert into device_passwords (id, account_id, library_id, label, folder_name, secret_hash)
  values (p_id, v_account, p_library, p_label, v_folder, p_hash);
  return v_folder;
end
$$;--> statement-breakpoint
-- Looks up a device password for WebDAV sign-in, before any scope exists. `active` is false
-- when it's revoked, its account is disabled, or the account is no longer an editor or admin
-- of an approved library (D11.4).
CREATE FUNCTION "resolve_device_password"(p_id text)
RETURNS TABLE (secret_hash text, account_id uuid, library_id uuid, folder_name text, active boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  select d.secret_hash, d.account_id, d.library_id, d.folder_name,
    d.revoked_at is null and a.disabled_at is null and l.status = 'approved'
      and m.role in ('editor', 'admin')
  from device_passwords d
  join accounts a on a.id = d.account_id
  join libraries l on l.id = d.library_id
  left join memberships m on m.library_id = d.library_id and m.account_id = d.account_id
  where d.id = p_id
$$;--> statement-breakpoint
-- Records a device password's use, at most once a minute.
CREATE FUNCTION "touch_device_password"(p_id text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  update device_passwords set last_used_at = now()
  where id = p_id and (last_used_at is null or last_used_at < now() - interval '1 minute')
$$;
