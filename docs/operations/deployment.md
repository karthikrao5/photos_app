# Deploying

The same images run a household server and a hosted service; only the infrastructure settings differ (ADR-0010, D10.1). Every setting is in [configuration.md](configuration.md), server commands in [server-commands.md](server-commands.md), and restoring in [restore.md](restore.md).

Any installation may be reachable from the internet (ADR-0011, D11.4). Serve it over HTTPS.

## A home server

One machine running Docker Compose, with the bundled Postgres and object storage.

1. `cp .env.example .env`, then set:
   - `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`: long random values (`openssl rand -hex 24`).
   - `PHOTOS_DIR`: the folder of photos already on the server. An empty folder if you only upload.
   - To keep uploads on that disk too, next to your photos (ADR-0014): `ORIGINALS_STORE=folder` and `PHOTOS_MOUNT=rw`. They go to `Uploads/<library id>/` in it, folder structure kept; the app only ever adds files there. Without it they go to the bucket and the folder is mounted read-only.
   - `SITE_ADDRESS=photos.example.com` and `PUBLIC_URL=https://photos.example.com`, with the name pointing at the server and ports 80 and 443 forwarded to `HTTP_PORT` and `HTTPS_PORT` (set them to `80` and `443`): Caddy gets a certificate on its own. Behind another proxy, keep `SITE_ADDRESS=:80`.
   - The `OIDC_*` settings (see [Auth0](#auth0)).
   - `ORIGINALS_PROTECTION=copy` (the default with `ORIGINALS_STORE=folder`), with `BACKUP_S3_*` pointing at a second machine or a cloud bucket. Uploaded originals otherwise live on one disk; `versioning` protects against deletion, not against losing that disk.
2. `docker compose up -d --build`
3. Sign in, ask for a library, and approve it: `docker compose exec api node dist/cli.js actions`, then `libraries:approve <id>`. To index `PHOTOS_DIR`, `libraries:attach-folder <id> /`.
4. Check `docker compose exec api node dist/cli.js status` from cron or your monitoring: it reports open server actions, such as a failed backup.

Keep the `pgdata` and `storagedata` volumes on reliable disks.

## A cloud server

A virtual machine (or containers on a managed platform) with managed Postgres and an S3-compatible service. In `.env`:

- **Postgres:** `COMPOSE_PROFILES` without `db`. `DATABASE_ADMIN_URL` is the managed database's owner; set `APP_DB_PASSWORD` so the migrate step creates the app's role, and `DATABASE_URL` to that role (`photos_app`). Ask for `sslmode=require` if your provider supports it. Set `max_wal_size` to about 4 GB. The database needs the **pgvector** extension (RDS, Cloud SQL, Azure, Neon and Supabase offer it); the migrate step creates it, so allow the owner to (on some providers, enable it in the console first).
- **Object storage:** `COMPOSE_PROFILES` without `storage`, then:

  | Service | `S3_ENDPOINT` | `S3_REGION` | `S3_FORCE_PATH_STYLE` | `ORIGINALS_PROTECTION` |
  |---|---|---|---|---|
  | AWS S3 | empty | the bucket's region | `false` | `versioning` |
  | Backblaze B2 | `https://s3.<region>.backblazeb2.com` | `<region>` | `false` | `versioning` |
  | Cloudflare R2 | `https://<account>.r2.cloudflarestorage.com` | `auto` | `false` | `copy` (R2 has no versioning), or `external` with your own replication |
  | MinIO, SeaweedFS, Ceph | your endpoint | any | `true` | `versioning` |

  The keys need to create buckets, read, write and list, and manage versioning and lifecycle rules (the migrate step runs `storage:init`). Point `BACKUP_S3_*` at another account or provider when you can: a backup in the same account shares its fate.
- **HTTPS:** `SITE_ADDRESS` set to the host name, or `SITE_ADDRESS=:80` behind the platform's load balancer, with `TRUST_PROXY` naming it.
- **Quotas:** `DEFAULT_LIBRARY_QUOTA` for every newly approved library; `libraries:quota` changes one.

Without Compose, run the images directly: one `migrate` job per release (`node dist/migrate.js && node dist/cli.js storage:init`), then any number of `api` (`node dist/server.js`, port 3001) and `worker` (`node dist/worker.js`) containers, and `web` (port 3000) with `API_INTERNAL_URL`. Route `/api/*` and `/dav*` to the API (no request timeout or buffering for `/dav*`: phone uploads stream large files) and everything else to `web`. The app containers write nothing to disk: run them with read-only filesystems and an in-memory `/tmp` of 512 MB.

## Photo analysis and search

Faces, image similarity and place names run inside the worker on the CPU, with models and data baked into the API image: nothing extra to deploy. Photo analysis (tags, categories, descriptions, text in photos) and sentence search need a model service (ADR-0015, D15.1); without one, everything else works.

- **Self-hosted, with vLLM** on a machine with an NVIDIA GPU of 16–24 GB: `vllm serve Qwen/Qwen2.5-VL-7B-Instruct --max-model-len 8192`, then `ANALYSIS_BASE_URL=http://<host>:8000/v1` and `ANALYSIS_MODEL=Qwen/Qwen2.5-VL-7B-Instruct`. Expect about one photo per second; a first analysis of 100,000 photos takes a day or so.
- **Self-hosted, with Ollama** (GPU, or Apple silicon; CPU works but is slow): `ollama pull qwen2.5vl:7b`, then `ANALYSIS_BASE_URL=http://<host>:11434/v1` and `ANALYSIS_MODEL=qwen2.5vl:7b`.
- **Hosted:** any OpenAI-compatible endpoint with a vision model, with `ANALYSIS_API_KEY` and `ANALYSIS_HOSTING=hosted`. Every library's Settings then says photos leave the installation. `DEFAULT_ANALYSIS_ALLOWANCE` caps analyses per library per month, so a hosted bill stays bounded.

What leaves the server in each setup:

| | Self-hosted model service | Hosted model service | No model service |
|---|---|---|---|
| Photo previews (1024 px JPEG) | to your model host | to the provider | nothing |
| Typed search sentences, with the library's people, album, tag and place names | to your model host | to the provider | nothing |
| Faces, image embeddings, coordinates | never | never | never |

The bundled Postgres image has **pgvector**; a managed one must offer it (see above).

## Auth0

Any OpenID Connect provider works (ADR-0011, D11.1); these are the steps for Auth0.

1. **Application:** create a **Regular Web Application**. Set:
   - Allowed Callback URLs: `${PUBLIC_URL}/api/auth/callback`
   - Allowed Logout URLs: `${PUBLIC_URL}/`
   - Put its domain (`https://<tenant>.<region>.auth0.com/`), client ID and secret in `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`.
2. **Sign-up:** under Authentication → Database → Username-Password-Authentication, enable the connection for the application and leave **Disable Sign Ups** off: "Create account" opens Auth0's sign-up screen (`OIDC_SIGNUP_PARAMS=screen_hint=signup`). Social connections (Google, Apple) work the same way.
3. **Verified emails:** the app only lets in identities whose email is verified (ADR-0011, D11.1). Auth0 sends the verification email after sign-up (Branding → Email Templates → Verification Email); until it's clicked, the app explains that the email needs verifying.
4. **Second factor:** under Security → Multi-factor Auth, enable one or more factors (one-time passwords, WebAuthn with security keys or passkeys) and set **Require Multi-factor Auth** to **Never** so it stays each person's choice (ADR-0011, D11.5), or **Always** to require it of everyone. People turn it on from their Auth0 account.
5. **Attack protection:** keep bot detection, brute-force protection and breached password detection on (Security → Attack Protection). Automated browser tests need them off, so run tests against a separate development tenant only.

Accounts are tied to Auth0's identity (`sub`), not the email. To move to another provider, or when someone loses access to their login, link the account to its new identity with `accounts:relink`.
