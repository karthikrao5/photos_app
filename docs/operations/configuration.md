# Configuration

Every setting, as an environment variable. With Docker Compose, put them in `.env` (start from [`.env.example`](../../.env.example)); compose passes them to the containers. Deploying the images another way (Kubernetes, a managed container service), set them on the containers named in the last column.

## Sign-in (ADR-0011)

| Variable | Default | Containers | What it does |
|---|---|---|---|
| `OIDC_ISSUER` | — (required) | api | The identity provider, any OpenID Connect provider: for Auth0 `https://<tenant>.<region>.auth0.com/` |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | — (required) | api | The provider application's credentials. The secret also signs the short-lived sign-in cookie |
| `OIDC_SCOPES` | `openid profile email` | api | Scopes asked for at sign-in |
| `OIDC_SIGNUP_PARAMS` | `screen_hint=signup` | api | Added to the sign-in URL for "Create account" (Auth0's sign-up screen) |
| `PUBLIC_URL` | — (required) | api | The address people open, without a trailing slash, e.g. `https://photos.example.com`. The provider sends people back to `${PUBLIC_URL}/api/auth/callback`; device passwords show `${PUBLIC_URL}/dav/` |
| `TRUST_PROXY` | `loopback,linklocal,uniquelocal` | api | Proxies whose `X-Forwarded-For`/`-Proto` are trusted: the client IP for rate limits, HTTPS for `Secure` cookies |

## Database (ADR-0010, D10.5)

| Variable | Default | Containers | What it does |
|---|---|---|---|
| `DATABASE_URL` | the bundled database | api, worker, migrate | The app's own role: owns no tables and can't bypass row-level security |
| `DATABASE_ADMIN_URL` | the bundled database | worker, migrate, server commands | The table owner: migrations, server commands, backups, and the worker's work across libraries. The API never uses it |
| `APP_DB_PASSWORD` | — | migrate | When set, the migrate step creates or updates `DATABASE_URL`'s role with this password |
| `POSTGRES_PASSWORD`, `POSTGRES_USER` (`photos`), `POSTGRES_DB` (`photos`) | — | db (compose) | The bundled Postgres |
| `PG_BIN_DIR` | empty (PATH) | worker, server commands | Folder holding `pg_dump` and `pg_restore` |

## Object storage (ADR-0014, D14.3)

| Variable | Default | Containers | What it does |
|---|---|---|---|
| `S3_ENDPOINT` | the bundled storage | api, worker, migrate | Any S3-compatible service; empty for AWS S3 itself |
| `S3_REGION` | `us-east-1` | api, worker, migrate | `auto` for Cloudflare R2 |
| `S3_BUCKET` | `photos` | api, worker, migrate | Generated images, and uploaded originals with `ORIGINALS_STORE=s3` |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | — (required) | api, worker, migrate | Keys for the bucket (and the bundled storage's own keys) |
| `S3_FORCE_PATH_STYLE` | `true` in compose | api, worker, migrate | Bucket in the path, which most self-hosted stores need; `false` for AWS, R2 and B2 |
| `BACKUP_S3_BUCKET` | `photos-backups` | worker, migrate, server commands | Database backups, and copied originals with `ORIGINALS_PROTECTION=copy` |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_S3_FORCE_PATH_STYLE` | the `S3_*` values | worker, migrate, server commands | Another service or account for backups, if you have one |

## Backups and originals (ADR-0012, D12.7)

| Variable | Default | Containers | What it does |
|---|---|---|---|
| `ORIGINALS_PROTECTION` | `versioning` with `ORIGINALS_STORE=s3`, `copy` with `folder` | worker, server commands | `versioning` (checks the main bucket's versioning; `s3` only), `copy` (copies new originals to the backup bucket after each backup) or `external` (replication you run yourself; not verified) (ADR-0014, D14.5) |
| `BACKUP_SCHEDULE` | `0 3 * * *` | worker | Cron schedule of the daily database backup |
| `BACKUP_RETENTION_DAYS` | `14` | worker | Dumps older than this are deleted; the newest 3 are always kept |
| `TZ` | `UTC` | worker | Time zone of the schedule, and the default for new libraries' dates |

## Libraries and photos

| Variable | Default | Containers | What it does |
|---|---|---|---|
| `DEFAULT_LIBRARY_QUOTA` | empty (unlimited) | server commands | A newly approved library's storage quota, e.g. `200GB`, `1TiB` (ADR-0010, D10.4) |
| `PHOTOS_DIR` | — | compose | The host folder mounted at `/photos`: the originals folder, with indexed folders and, with `ORIGINALS_STORE=folder`, uploads (ADR-0014). Point it at an empty folder if you only upload |
| `PHOTOS_MOUNT` | `ro` | compose | `rw` when `ORIGINALS_STORE=folder`, so uploads can be created there; the app still never changes an existing file (D14.2) |
| `ORIGINALS_STORE` | `s3` | api, worker, server commands | Where uploaded originals are kept (D14.1): `s3` (the main bucket) or `folder` (`<photos root>/<PHOTOS_UPLOADS_DIR>/<library id>/<path>`) |
| `PHOTOS_UPLOADS_DIR` | `Uploads` | api, worker, server commands | The uploads folder's name in the photos root; never indexed |
| `PHOTOS_SOURCE_DIR` | `/photos` | api, worker | Where the photos root is inside the containers |
| `PHOTOS_DIR_HOST` | `PHOTOS_DIR` | api | The photos root as typed on the machine where you delete files, for the Empty trash list |
| `SHARING_ENABLED` | `false` | api | Share invites and their viewer pages (ADR-0009, D9.3–D9.5) |
| `WORKER_CONCURRENCY` | `4` | worker | Parallel hashing and thumbnail generation |

## Image similarity (ADR-0016, D16.4)

| Variable | Default | Containers | What it does |
|---|---|---|---|
| `MODELS_DIR` | `./models` (`/app/models` in the image) | api, worker | The CLIP model files (`clip/`). The image includes them |
| `EMBED_CONCURRENCY` | `2` | worker | Image embeddings each worker makes at once (CPU) |
| `FACE_CONCURRENCY` | `1` | worker | Photos each worker checks for faces at once (CPU), in libraries with face recognition on |

## Place names (ADR-0016, D16.3)

| Variable | Default | Containers | What it does |
|---|---|---|---|
| `PLACES_DIR` | `./geonames` (`/app/geonames` in the image) | migrate, server commands | The GeoNames files `cities1000.txt`, `admin1CodesASCII.txt` and `countryInfo.txt`. The image includes them; the migrate step loads them when they change |

## Photo analysis (ADR-0015)

Without `ANALYSIS_BASE_URL`, photos aren't analyzed and everything else works as usual (D15.1).

| Variable | Default | Containers | What it does |
|---|---|---|---|
| `ANALYSIS_BASE_URL` | empty | api, worker, server commands | An OpenAI-compatible API with a vision model, up to `/v1`: a self-hosted vLLM (`http://vllm:8000/v1`) or Ollama (`http://ollama:11434/v1`), or a hosted provider |
| `ANALYSIS_API_KEY` | empty | api, worker | Sent as a bearer token, if the service needs one |
| `ANALYSIS_MODEL` | — | api, worker | The model name, e.g. `Qwen/Qwen2.5-VL-7B-Instruct`; required with `ANALYSIS_BASE_URL` |
| `ANALYSIS_HOSTING` | `self-hosted` | api | `hosted` if photos leave your infrastructure; each library's Settings says which |
| `ANALYSIS_CONCURRENCY` | `2` | worker | Model requests at a time, per worker |
| `ANALYSIS_TIMEOUT_MS` | `120000` | worker | How long one request may take before it's retried |
| `DEFAULT_ANALYSIS_ALLOWANCE` | empty (unlimited) | server commands | A newly approved library's analyses per month (D15.5); change one library's with `libraries:analysis-allowance` |

The model sees each photo's preview scaled to 1024 px, never the original. Photos are analyzed newest first; new photos go ahead of the backlog. A photo the model can't analyze after four tries is marked as such until an admin re-analyzes the library.

## Serving

| Variable | Default | Containers | What it does |
|---|---|---|---|
| `SITE_ADDRESS` | `:80` | caddy | `:80` for plain HTTP (behind another proxy); a host name such as `photos.example.com` for automatic HTTPS |
| `HTTP_PORT`, `HTTPS_PORT` | `8080`, `8443` | caddy | Host ports |
| `COMPOSE_PROFILES` | `db,storage` | compose | Remove `db` to use your own Postgres, `storage` to use your own object storage |
| `API_INTERNAL_URL` | `http://api:3001` | web | Where the web server reaches the API |
| `HOST`, `PORT` | `0.0.0.0`, `3001` | api | The API's listening address |
| `LOG_LEVEL` | `info` | api, worker | `fatal` … `trace` |
| `IMAGE_PREFIX`, `IMAGE_TAG` | `photos`, `local` | compose | Image names to build or pull |
