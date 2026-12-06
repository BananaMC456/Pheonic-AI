# MaceAura_ — Portfolio

Personal portfolio for MaceAura_, a Minecraft and full-stack developer. Ships with a password-protected admin panel that manages the servers section without touching code.

Neo-brutalist layout, yellow accent, light and dark themes, and a motion layer that respects `prefers-reduced-motion`.

## Stack

- Node.js 20+ and Express 5
- Vanilla HTML, CSS and JavaScript on the front end (no build step)
- JSON files on disk as the data store
- `express-session` + `bcryptjs` for the admin login, `multer` for logo uploads

## Run it

```bash
npm install
npm start
```

- Site: http://localhost:12000
- Admin: http://localhost:12000/admin

On the first boot the server creates `data/config.json` with an admin account. If `ADMIN_EMAIL` and `ADMIN_PASSWORD` are not set, a random password is generated and printed to the console once. Copy it, then change it later by setting the env vars and deleting `data/config.json`, or keep the seeded account.

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `12000` | HTTP port, local runs only |
| `ADMIN_EMAIL` | `admin@localhost` | Login email |
| `ADMIN_PASSWORD` | — | Login password. Set this on a host; without it the panel falls back to a stored hash |
| `AUTH_SECRET` | `ADMIN_PASSWORD` | HMAC key for the session cookie. Set a long random value on a host |
| `DATA_DIR` | `./data` | Where JSON records live when running on disk |
| `UPLOAD_DIR` | `./public/assets/uploads` | Where logos are written on disk |
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` | — | Redis (Upstash / Vercel KV). When set, records live in Redis instead of JSON files |
| `BLOB_READ_WRITE_TOKEN` | — | Vercel Blob. When set, logo uploads go to Blob instead of disk |

```bash
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-long-passphrase' AUTH_SECRET='another-long-random-string' npm start
```

`GET /api/health` reports which backends are live:

```json
{ "ok": true, "store": "redis", "uploads": "blob", "credentials": "env" }
```

## Admin panel

`/admin` — email and password from the environment, session lasts 12 hours.

- Add, edit, delete and reorder servers
- Upload a logo (PNG, JPG, WEBP, GIF up to 6 MB), or leave it empty for a monogram tile
- Set a server IP; it renders on the card with a copy button
- Mark up to three servers as featured
- Delete is instant, no confirmation dialog, with a shred animation

## Data and secrets

Everything under `data/` is git-ignored on purpose:

- `config.json` — admin email and bcrypt password hash
- `secret.key` — session signing key
- `servers.json` — the servers list

A fresh clone seeds ten example servers on first boot, into Redis when it is configured, otherwise into `data/`. Uploaded logos go to `assets/uploads/` and are ignored too; only `assets/*.png` artwork ships with the repo.

## Security

Server side:

- **CSP with a per-request nonce.** Inline scripts only run when they carry the nonce stamped in by the server, so an injected `<script>` is dead on arrival. `script-src-attr 'none'`, `base-uri 'none'`, `object-src 'none'`, `frame-ancestors 'none'`.
- **Headers.** `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, a locked-down `Permissions-Policy`, and HSTS once the request arrives over HTTPS.
- **Session cookie.** `HttpOnly`, `SameSite=Strict`, `Secure` when the connection is HTTPS, regenerated on every login so a stolen pre-login cookie is useless.
- **Login throttling.** Eight failed attempts per IP per 15 minutes, then 429. Both the email and the password are always checked, so response timing does not reveal which one was wrong.
- **CSRF.** Writes are rejected when the `Origin` header does not match the host.
- **Uploads.** MIME type checked, then the file signature is sniffed (PNG/JPEG/WEBP/GIF only, no SVG), 6 MB cap, random filenames, and only files this app wrote can ever be deleted.
- **No path leaks.** Only `/assets` is served statically. `server.js`, `package.json`, `data/`, `.git` and `node_modules` all return 404.
- **No hotlinking.** Asset requests carrying a foreign `Referer` are refused, and `Cross-Origin-Resource-Policy: same-origin` stops other sites embedding them.
- **Stored data is escaped.** Server names, tags, descriptions and IPs are HTML-escaped at render time and control characters are stripped on write.

Client side, the portfolio also carries a copy-deterrence layer: selection, right-click, drag, copy, view-source and devtools shortcuts are blocked, printing is disabled, and opening developer tools on a desktop shows a full-page guard. Set `PROTECT = false` in the guard script at the bottom of `index.html` to turn it off.

None of that is encryption. A browser has to receive the markup to render it, so a determined person with a proxy or `curl` can still read it. The layer stops casual copying, not extraction. Anything that must stay private belongs behind the login, not in the page.

## Deploying to Vercel

The app is a single serverless function. `vercel.json` routes every request through it, so the CSP nonce, the headers and the admin API all behave exactly as they do locally.

1. **Import the repo** — [vercel.com/new](https://vercel.com/new) → pick `BananaMC456/Macraura-Protofolio`. Framework preset: **Other**. Leave build and output settings alone, `vercel.json` carries them.
2. **Environment variables** (Project → Settings → Environment Variables), all for Production and Preview:

   | Key | Value |
   | --- | --- |
   | `ADMIN_EMAIL` | your login email |
   | `ADMIN_PASSWORD` | your login password |
   | `AUTH_SECRET` | 40+ random characters, e.g. `openssl rand -hex 32` |

3. **Redis** — Storage → Create → Upstash for Redis (free tier is enough) → Connect to the project. It injects `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
4. **Blob** — Storage → Create → Blob → Connect. It injects `BLOB_READ_WRITE_TOKEN`.
5. **Redeploy** so the new env vars are picked up.
6. Open `https://<project>.vercel.app/api/health` — it must read `"store":"redis"` and `"uploads":"blob"`.

Why steps 3 and 4 are not optional: a Vercel function has no writable disk. Without Redis, a server edit is written to an ephemeral `/tmp` and disappears on the next cold start. Without Blob, an uploaded logo vanishes the same way. The site still renders, but the admin panel loses data — that's the one failure mode worth checking `/api/health` for.

Any other Node host works too: `npm start` with a persistent disk, no Redis or Blob required.

## Structure

```
views/index.html        portfolio, styles and scripts inline
views/admin.html        admin panel
server.js               Express app: pages, API, auth, uploads
api/index.js            Vercel entry point, re-exports the app
lib/storage.js          Redis + Blob adapters, disk fallback
lib/auth.js             HMAC-signed session cookie
public/assets/          banner and logos, served statically
public/assets/uploads/  disk uploads (git-ignored)
data/                   JSON records on disk (git-ignored)
vercel.json             routes, function bundle, cache headers
```

## API

| Method | Route | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/servers` | — | Public list |
| `POST` | `/api/login` | — | Start a session |
| `POST` | `/api/logout` | session | End a session |
| `POST` | `/api/servers` | session | Create |
| `PUT` | `/api/servers/:id` | session | Update |
| `DELETE` | `/api/servers/:id` | session | Delete |
| `POST` | `/api/servers/reorder` | session | Reorder |
| `POST` | `/api/upload` | session | Logo upload |
