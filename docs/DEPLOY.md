# Deploy notes (Render)

**Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.**

Written from the code for tracker row I5. No deployment has been run from these notes yet. Render's screens and limits change: check Render's documentation as you go.

## 1. Database

1. Create a Render Postgres database for this app (separate from the cohort app by default, CD-4).
2. Note its external connection string (for `psql` from your machine) and its internal one (for the web service in the same region).

## 2. Read-only role

Do this before the first start.

1. Copy `db-readonly.sql` outside the repository and edit the three `\set` values: `ro_password` (long and random), `owner_role` (the user in the app's connection string) and `db_name`. Never commit the edited copy.
2. Run it once: `psql "<external connection string>" -v ON_ERROR_STOP=1 -f /path/to/your-copy.sql`
3. Run the check query at the end of the file; it should return no rows.
4. The read-only connection string is the app's one with `vibe_readonly` and its password as the user.

Not verified here: that your Render database user may create roles. If `CREATE ROLE` is refused, stop; do not point `DATABASE_READONLY_URL` at the owner user.

On start the app revokes this role's access to `users`, `sessions`, `audit_log`, `app_settings`, `llm_consent` and `case_sets`. It refuses to start if the role is a superuser or can create objects in schema `public` and `REQUIRE_READONLY=true`. For the second case (default on PostgreSQL before 15), run as the owner: `REVOKE CREATE ON SCHEMA public FROM PUBLIC;`

## 3. Web service

| Setting | Value |
|---------|-------|
| Runtime | Node 18 or newer |
| Build command | `npm ci` |
| Start command | `npm start` |
| Health check path | `/login` |

The app reads `PORT`, which Render provides.

## 4. Environment variables

Set these on the service; do not upload a `.env` file.

| Variable | Value | Note |
|----------|-------|------|
| `NODE_ENV` | `production` | `AUTH_DISABLED` is then ignored |
| `DATABASE_URL` | owner connection string | |
| `DATABASE_READONLY_URL` | read-only connection string | must differ from `DATABASE_URL` |
| `REQUIRE_READONLY` | `true` | no start without the read-only URL |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | first admin | password of 12 to 256 characters |
| `IMPORT_PASSWORD` | long and random | adding data stays locked without it |
| `SESSION_HOURS` | `12` (default) | |
| `AUDIT_LEVEL` | `standard` or `verbose` | |
| `LLM_CASE_DATA_ENABLED` | `false` | set `true` only after reading `docs/SECURITY-REVIEW.md` |
| `EHR_BASE_URL` | optional | default FHIR server for fetch |
| `EHR_ALLOWED_HOSTS` | comma-separated host names | recommended. Names in it are trusted as given (also on a private network). Any other name that resolves to a private-network address is refused |
| `IMPORT_MAX_BYTES` | optional, default `512mb` | the import route only; lower it on a small instance |
| `JSON_MAX_BYTES` | optional, default `6mb` | every other route |
| `CASE_ALLOWED_HOSTS` | comma-separated host names, no ports | other Host names get 421; loopback always allowed; on Render `RENDER_EXTERNAL_HOSTNAME` is added, and with no name known no check is made |
| `HOST` | optional | default `127.0.0.1` (`0.0.0.0` when `RENDER` is set) |
| `DB_SSL_CA`, `DB_SSL_INSECURE` | optional | PEM text or file path for a private certificate authority; `true` turns the certificate check off |

Leave `AUTH_DISABLED` and `EHR_ALLOW_HTTP` unset.

Database TLS is switched on automatically for hosts containing `.render.com`; `DB_SSL=true` or `false` overrides it. With TLS on, the server certificate is verified (set `DB_SSL_CA` for a private authority). On Render, `trust proxy` is set automatically so the session cookie is marked Secure; behind another reverse proxy set `TRUST_PROXY=1`.

## 5. First admin

1. On first start the app creates the tables and, if no account has `ADMIN_EMAIL`, creates it as admin.
2. Open `/login`, sign in and change the password.
3. Remove `ADMIN_PASSWORD` from the service.
4. Locked out: set `ADMIN_PASSWORD` to a new value and `ADMIN_RESET_PASSWORD=true`, restart (this also signs that account out everywhere), then remove both.

## 6. After deploy (you)

1. The start log says `Read-only connection verified.`
2. `/api/cases` without signing in is refused.
3. Sign in, load the demo case pack, choose a case and run the generic template.
4. With the AI switch off, the AI case-data features are refused.

`npm run smoke` and `node e2e-case.js` write temporary data and may create tables: run them against a throwaway database, not this one.

## Limits

See `docs/SECURITY-REVIEW.md` for threats and non-guarantees. These notes do not cover backups, restore, monitoring or legal approval.
