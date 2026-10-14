# PDF Genius AI

A complete, working PDF tools SaaS: seven real PDF tools, four Gemini-powered AI features, accounts with a Free and a Pro plan (one-time ₹109 payment through Razorpay), a user dashboard and a separate admin panel.

- **Frontend:** React 19, React Router, Vite
- **Backend:** Node.js 22, Express 5, SQLite (better-sqlite3)
- **PDF engine:** pdf-lib, pdf.js with a native canvas, sharp, AES-256 encryption, all running in worker threads
- **AI:** Google Gemini, called only from the server
- **Payments:** Razorpay Checkout with server-side signature verification and a webhook safety net

Nothing is simulated. Merge, split, compress, protect, watermark, image to PDF and PDF to image all process your actual file and return a real result.

---

## Contents

1. [Features](#features)
2. [Quick start](#quick-start)
3. [Configuration](#configuration)
4. [Getting your API keys](#getting-your-api-keys)
5. [Plans and limits](#plans-and-limits)
6. [How it works](#how-it-works)
7. [Security](#security)
8. [Running in production](#running-in-production)
9. [Testing](#testing)
10. [API overview](#api-overview)
11. [Project structure](#project-structure)
12. [Known limitations](#known-limitations)
13. [Troubleshooting](#troubleshooting)

---

## Features

**PDF tools** (sign-in required)

| Tool | What it does |
| --- | --- |
| Merge PDF | Joins several PDFs in the order you choose |
| Split PDF | By ranges (one file per range), every N pages, extract pages, or remove pages. Several files arrive as a ZIP |
| Compress PDF | Recompresses embedded images, drops unused objects and repacks the file. Shows the real before and after size. If nothing can be saved you get the original back and it does not use a free operation |
| Protect PDF | AES-256 encryption with an open password. Pro adds an owner password and print, copy and edit permissions |
| Add Watermark | Text watermark with size, colour, opacity, rotation, position and page selection. Pro adds a tiled pattern |
| Image to PDF | JPG, PNG, WebP, GIF or TIFF images to a PDF with page size, orientation and margin options |
| PDF to Image | Renders pages as PNG or JPG at 72 to 300 DPI. Several pages arrive as a ZIP |
| Rotate PDF | Rotates all, odd/even or specific pages by 90°, 180° or 270° clockwise |

**AI features** (Gemini)

- **AI PDF Summarizer** with short, medium and detailed lengths
- **Extract Key Points** with page references
- **Questions and Answers** with page citations
- **Chat with PDF**, a persistent conversation per document

**Domain monitor** (sign-in required)

- Add domains one at a time or paste rows straight from a Google Sheet or Excel file. The domain goes first; a date in any other column becomes the expiry date and the first other text becomes the status
- Expiry dates come from the registry over RDAP (the successor to WHOIS), along with the registrar. Names the registry cannot find can have their date entered by hand
- Reminders by email and/or through the user's own Telegram bot on chosen days before expiry (default 60, 30, 18, 14, 7, 3, 1 and 0). Each reminder is sent once, even across restarts, and is retried if every channel fails
- Renewals are noticed automatically: domains within 90 days of expiry (or up to 60 days past it) are re-checked daily, and a later date at the registry sends a renewal notice
- Free and Pro plans each have a domain limit that admins set in Settings. Administrators are not limited
- Admins see every monitored domain, filter by how soon they expire, and can run the check on demand

**Accounts and billing**

- Registration with email confirmation, login, logout, "forgot password" by email, profile, change password (signs out other devices), delete account
- Free plan: 3 PDF operations and 5 AI queries. Pro plan: one-time payment of ₹109
- Pro is activated only after the payment signature is verified on the server, for the user who owns the order

**Dashboard** shows plan and status, usage meters, a 14-day activity chart, processing history with downloads, account activity and payments.

**Admin panel** (administrators only): platform statistics and charts, user management (search, change plan, suspend, promote, reset usage, delete), payments, platform-wide activity, an audit log of admin actions, and runtime settings (limits, price, registration, maintenance mode, announcement banner, AI model).

**Public site:** home, tools, pricing with plan comparison, FAQ, terms, privacy, responsive navigation, light and dark themes.

---

## Quick start

You need **Node.js 22.13 or newer** and npm. No database server is required.

```bash
# 1. Install everything (server and client) with one command
npm install

# 2. Create your configuration
cp .env.example .env          # Windows cmd: copy .env.example .env
#    Open .env and set ADMIN_EMAIL and ADMIN_PASSWORD (an address nobody has registered yet).
#    JWT_SECRET is optional in development (one is generated and remembered for you).
#    Add GEMINI_API_KEY and the RAZORPAY_* keys to enable AI and payments.

# 3. Start the API (port 5000) and the web app (port 5173) together
npm run dev
```

Open **http://localhost:5173**. Register an account to use the tools. Sign in with the `ADMIN_EMAIL` and `ADMIN_PASSWORD` from your `.env` to reach the admin panel at **/admin**.

In development, emails (confirmation and password reset links) are printed in the terminal where `npm run dev` is running, so you can try those flows without an email service.

The site works without any API keys. Without `GEMINI_API_KEY` the AI pages tell users that AI is unavailable. Without Razorpay keys the checkout button is disabled and an administrator can still grant Pro by hand from the Users page.

To run the production build locally (a single server on port 5000):

```bash
npm run build
npm start          # http://localhost:5000
```

---

## Configuration

All settings live in environment variables (loaded from `.env`). Secrets are only ever read by the server.

| Variable | Required | Description |
| --- | --- | --- |
| `NODE_ENV` | | `development` or `production` |
| `PORT` | | API port, default `5000` |
| `APP_URL` | production | Public address of the site, for example `https://pdf.example.com` |
| `TRUST_PROXY` | behind a proxy | Number of proxies in front of the app (usually `1`) |
| `DATA_DIR` | | Folder for the database and files, default `data`. Use a persistent disk in production |
| `JWT_SECRET` | production | Random string of 32 or more characters that signs sessions. Production refuses to start if it is empty, short or looks like an example value |
| `JWT_EXPIRES_DAYS` | | Session length, default `7` |
| `COOKIE_SECURE` | | Defaults to `true` in production. Set `false` only to test a production build over plain http |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | recommended | The administrator account created on first start. Use an address nobody has registered: an existing account is never promoted. In production the password needs 10 or more characters and must not look like an example |
| `GEMINI_API_KEY` | for AI | Google Gemini key |
| `GEMINI_MODEL` | | Default `gemini-3.8-flash`. Admins can override it in Settings |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | for payments | Razorpay API keys |
| `RAZORPAY_WEBHOOK_SECRET` | recommended | Secret for the webhook that confirms payments |
| `SMTP_HOST` or `SMTP_URL` | for email | Your email provider's SMTP server. Turns on email confirmation and password reset |
| `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE` | with SMTP | Connection details (port defaults to 587) |
| `MAIL_FROM` | with SMTP | Sender shown to people, for example `PDF Genius AI <no-reply@your-domain.com>` |
| `REQUIRE_EMAIL_VERIFICATION` | | Defaults to `true` when SMTP is set. Unconfirmed accounts can sign in but cannot process files, use the AI or pay |
| `PDF_WORKERS` | | Worker threads for PDF jobs, default CPU count minus one (maximum 3) |
| `JOB_TIMEOUT_MS` | | A single PDF job is killed after this long, default `180000` |
| `DOMAIN_MONITOR` | | Set `false` to stop the hourly domain check on this server. Defaults to on |
| `RDAP_DELAY_MS`, `RDAP_LOOKUPS_PER_RUN` | | Pause between registry lookups (default `400`) and the most lookups per hourly run (default `200`) |

Limits, the Pro price, the wording on the plan cards (description, badge, text after the price, a crossed-out "was" price and the feature list), retention, registration, maintenance mode and the announcement banner can be changed at any time from **Admin, Settings** without a restart.

---

## Getting your API keys

**Gemini**
1. Open [Google AI Studio](https://aistudio.google.com/apikey) and create an API key.
2. Put it in `.env` as `GEMINI_API_KEY`.

**Email (SMTP)**
1. Pick any email provider that offers SMTP: SendGrid, Brevo, Resend, Amazon SES, Mailgun, or Gmail with an app password.
2. Copy its SMTP host, port, user and password into `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASS`, and set `MAIL_FROM` to an address on a domain you have verified with the provider. Set `APP_URL` too, because it is used to build the links in the emails.
3. Restart. New accounts now receive a confirmation link, and "Forgot password?" works. Confirmation links last 24 hours, reset links last 1 hour, and each works once.

**Razorpay (test mode first)**
1. Create a Razorpay account and switch the dashboard to **Test Mode**.
2. Go to **Account & Settings, API Keys, Generate Test Key**. Put the Key Id and Key Secret in `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
3. Sign in to your app, open **Plan and billing** and pay. In test mode you can use Razorpay's test card `4111 1111 1111 1111` with any future expiry and any CVV, or the test UPI id `success@razorpay`.
4. **Webhook (recommended).** Under **Webhooks**, add `https://your-domain/api/billing/webhook`, choose a secret, tick `payment.captured` and `order.paid`, and put the secret in `RAZORPAY_WEBHOOK_SECRET`. This unlocks Pro even if a buyer closes the tab right after paying. To try it on your own machine, expose port 5000 with a tunnel such as ngrok or Cloudflare Tunnel.
5. For real payments, generate **Live** keys, replace the three values and redeploy.

---

## Plans and limits

| | Free | Pro (one-time ₹109) |
| --- | --- | --- |
| PDF operations | 3 in total | Unlimited |
| AI queries | 5 in total | 200 per day (fair use, adjustable) |
| File size | 10 MB | 50 MB |
| Files per merge or image to PDF | 5 | 20 |
| PDF to image | 10 pages, 150 DPI | 100 pages, 300 DPI |
| Compression | Light, recommended | Adds maximum |
| Protect PDF | Open password | Adds owner password and permissions |
| Watermark | Single | Adds tiled |
| AI document length | 60,000 characters | 400,000 characters |
| Saved AI documents | 5 | 100 |

Only successful operations count. A rejected upload, an invalid file, an AI error and a "nothing to compress" result never use quota. A job that times out or crashes the worker does stay on the quota, so files built to hang the server are not free to send. Reservations are atomic, so firing many requests at once cannot exceed the limit.

Further safeguards that protect the server, and apply to every user:

| | Free | Pro |
| --- | --- | --- |
| Files processing at once | 1 | 2 |
| Total upload per job | 200 MB | 200 MB |
| Largest result of one job (ZIP or PDF) | 100 MB | 400 MB |
| Stored results per user | 300 MB | 2 GB |
| Largest image accepted | 40 megapixels | 40 megapixels |

A deleted account's used allowance is remembered by a hash of its email address, so deleting and re-registering the same address does not reset it.

---

## How it works

- **Single origin.** In production Express serves the built React app and the API on the same origin, so the session cookie needs no CORS setup. In development Vite proxies `/api` to the API.
- **Processing outside the API process.** PDF work runs in a small pool of child processes with a queue, a per-job timeout and automatic replacement after a crash. A job that runs too long is killed with SIGKILL, which also stops native image and PDF code that a thread could not interrupt. Idle workers are released after a few minutes.
- **Storage.** SQLite holds users, usage, history, documents, payments and settings. Output files live in `DATA_DIR/outputs/<userId>/` and are deleted automatically after the retention period (7 days by default). For AI, only the extracted text of a document is stored, never the PDF.
- **AI flow.** The server extracts text per page, sends it to Gemini inside a system prompt that marks the document as untrusted data, and returns Markdown with page citations. The model name and key never reach the browser.
- **Payment flow.** The browser asks the server for an order. The server creates it on Razorpay with the price from its own settings. After Checkout succeeds, the browser sends the three Razorpay fields to the server, which checks the HMAC signature, confirms the order belongs to the signed-in user, and only then upgrades the account. The webhook uses the same activation function, so whichever arrives first wins and the other is harmless.

---

## Security

Implemented and covered by automated tests:

- Passwords hashed with bcrypt. Sessions are signed JWTs in an `httpOnly`, `SameSite=Lax` cookie (`Secure` in production). Signing out revokes that exact token, so a copied cookie stops working. Changing a password or suspending a user revokes every session immediately.
- Email links carry a random 256-bit token, stored only as a hash, valid once and for a short time. "Forgot password" gives the same answer for every address, so it cannot be used to find out who has an account. A password reset signs out every device and sends a security notice.
- Production refuses to start with a missing, short or example-looking `JWT_SECRET`, and refuses a weak or example-looking administrator password. An existing account is never promoted to administrator by `ADMIN_EMAIL`.
- Password confirmation on "change password" and "delete account" is throttled, separately from sign-in.
- Every data route filters by the signed-in user. Another user's file, history entry, document or chat looks exactly like a missing one. Administrators cannot download user files or read document text, AI questions or answers.
- Administrator routes require the admin role on the server. The UI hiding them is only a convenience. An admin cannot suspend, demote or delete themselves, and the last active administrator is protected.
- CSRF defence in depth: a required custom header plus an Origin check on every state-changing request, on top of SameSite cookies.
- Rate limits on sign-in, registration, tool and AI endpoints, plus a global limit.
- Uploads are checked by their actual content (PDF header, image signatures), not by file name or MIME type. Size and count limits come from the user's plan. Temporary files are always removed.
- Strict Content Security Policy and standard security headers (Helmet). No inline scripts.
- Payment signatures and webhook signatures are verified with constant-time comparison. After the signature, the server asks Razorpay whether the payment is really captured for that order and amount, and an authorised-but-uncaptured payment waits for the webhook instead of unlocking Pro. A payment id can never be reused and an order cannot be claimed by another user. A webhook without an amount is ignored. Payment records are kept for accounting when an account is deleted.
- Resource limits: one job per user at a time (two on Pro), caps on upload total, result size, stored results and image size, and a hard kill for stuck jobs.
- Secrets exist only in environment variables. The public config endpoint is tested to never contain them.
- Input validation with Zod on every route. Errors are mapped to safe messages and never expose stack traces or upstream error text.

---

## Running in production

### Any Node host (Render, Railway, a VPS)

1. Build command: `npm ci && npm run build`. Start command: `npm start`.
2. Set the environment variables above. `NODE_ENV=production`, a strong `JWT_SECRET`, `APP_URL`, `TRUST_PROXY=1`, and your keys.
3. Attach a **persistent disk** and point `DATA_DIR` at it (for example `/var/data`). SQLite is a file, so without a disk your data disappears on every deploy.
4. Run **one instance**. SQLite and the in-process rate limiter are designed for a single server.
5. Serve over HTTPS. The platform's proxy normally does this.

### Docker

```bash
docker compose up -d --build        # uses .env, stores data in a named volume
```

Or without compose:

```bash
docker build -t pdf-genius-ai .
docker run -d -p 5000:5000 --env-file .env -v pdfgenius-data:/data pdf-genius-ai
```

Session cookies are `Secure` in production, so a real deployment must be served over HTTPS. To try the container on plain `http://localhost`, add `COOKIE_SECURE=false` to your `.env` and remove it again afterwards. The image runs as a non-root user and includes a health check on `/api/health`.

### Backups

Back up the `DATA_DIR` folder (the SQLite file is `app.db`). Stop the server or use SQLite's online backup before copying it.

---

## Testing

```bash
npm test
```

Over ninety automated tests run against the real application and real PDFs, with local stand-ins for Gemini and Razorpay:

- **PDF engine:** every tool through the worker pool, verified with an independent PDF reader. This includes AES-256 password enforcement, permissions, rendered pages, compression results, corrupt and password-protected input.
- **API:** authentication, sessions, CSRF, quotas, plan gating, file isolation between users, the AI features, payment verification, webhook handling, admin actions and settings.
- **Security regressions:** session revocation, password-guess throttling, allowance carry-over after account deletion, admin seeding, production secret checks, a split that would produce gigabytes, an oversized image, parallel uploads, payment confirmation states, record retention and file-name sanitising.
- **Process pool:** a stuck job is stopped on time and its process is verified to be really dead.
- **Email:** confirmation, resend and cooldown, the verification gate, non-enumerating password reset, single-use and expiry, session revocation and escaped email content.

### End-to-end tests in a real browser

```bash
npm run build                 # the tests serve the built client
npx playwright install chromium   # once, to get a browser
npm run test:e2e
```

About seventy checks drive the real interface: registration, uploads and downloads for every tool, the free limit, the AI pages, the Razorpay checkout (with a stand-in for the payment window and a correctly signed callback), the admin panel, email confirmation and password reset, and a crawl of every link. On a machine that already has Edge or Chrome, set `E2E_CHANNEL=msedge` or `E2E_CHANNEL=chrome` instead of installing a browser. The same two test commands run on every push through the workflow in `.github/workflows/ci.yml`.

The browser flows (registration, uploads and downloads, checkout, admin) were additionally exercised with a real browser during development.

---

## API overview

All endpoints are under `/api` and return JSON of the form `{ ok: true, ... }` or `{ ok: false, error: { code, message } }`. State-changing requests need the header `X-Requested-With: pdfgenius`.

| Area | Endpoints |
| --- | --- |
| Public | `GET /config`, `GET /health` |
| Auth | `POST /auth/register`, `/auth/login`, `/auth/logout`, `GET /auth/session`, `/auth/me` |
| Email | `POST /auth/verify-email`, `/auth/resend-verification`, `/auth/forgot-password`, `/auth/check-reset-token`, `/auth/reset-password` |
| Account | `GET /me/dashboard`, `/me/activity`, `PATCH /me/profile`, `POST /me/password`, `DELETE /me/account` |
| PDF tools | `POST /tools/merge`, `/split`, `/compress`, `/protect`, `/watermark`, `/image-to-pdf`, `/pdf-to-image` (multipart) |
| Files | `GET /files/:id` (download), `DELETE /files/:id` |
| History | `GET /history`, `GET /history/:id`, `POST /history/clear` |
| Documents | `GET /documents`, `POST /documents`, `GET /documents/:id`, `DELETE /documents/:id` |
| AI | `POST /ai/summarize`, `/ai/key-points`, `/ai/qa`, `/ai/chat`, `GET`/`DELETE /ai/chat/:documentId` |
| Billing | `POST /billing/order`, `/billing/verify`, `GET /billing/payments`, `POST /billing/webhook` |
| Domains | `GET /domains`, `/domains/summary`, `/domains/alerts`, `POST /domains`, `/domains/import`, `/domains/check`, `PATCH`/`DELETE /domains/:id`, `POST /domains/:id/refresh`, `GET`/`PUT /domains/settings`, `POST /domains/settings/test` |
| Admin | `GET /admin/stats`, `/admin/users`, `/admin/users/:id`, `PATCH`/`DELETE /admin/users/:id`, `POST /admin/users/:id/reset-usage`, `GET /admin/payments`, `/admin/operations`, `/admin/audit`, `/admin/domains`, `POST /admin/domains/run`, `GET`/`PUT /admin/settings`, `POST /admin/cleanup` |

---

## Project structure

```
.
├── package.json            npm workspaces: one install for server and client
├── .env.example            every setting, documented
├── Dockerfile, docker-compose.yml
├── server/
│   ├── src/
│   │   ├── index.js        startup, admin seeding, cleanup timer, graceful shutdown
│   │   ├── app.js          Express app, security, routing, static client
│   │   ├── config.js       environment configuration
│   │   ├── db.js           SQLite schema and helpers
│   │   ├── settings.js     runtime platform settings
│   │   ├── plans.js        Free and Pro limits (single source of truth)
│   │   ├── middleware/     auth, CSRF and rate limits, uploads, error handling
│   │   ├── routes/         auth, me, tools, documents, ai, history, files, billing, domains, admin
│   │   └── services/       auth, usage and quotas, payments, razorpay, gemini, ai prompts, storage,
│   │                       domain monitor (domains, rdap, telegram)
│   │       └── pdf/        worker pool, worker, and one file per operation (ops/)
│   └── test/               integration tests, fixtures and the mock-server harness
├── e2e/                    browser tests (Playwright): run.mjs, lib.mjs and scenarios/
├── .github/workflows/      continuous integration
└── client/
    └── src/
        ├── pages/          public/, app/ (signed in), admin/
        ├── components/     layouts, UI kit, chart, tool option fields, pricing
        ├── context/        session, public config, toasts, theme
        ├── lib/            API client, tool catalogue, formatters
        └── styles/         design tokens (light and dark) and component styles
```

---

## Known limitations

- **Email needs a provider.** Confirmation and password reset only work once you set `SMTP_HOST`. Without it, production still runs, but addresses count as confirmed and "Forgot password?" is replaced by a message to contact support.
- **Free allowance and throwaway emails.** Confirming addresses stops made-up addresses, but someone can still create accounts with real disposable addresses to collect more free allowances. Registration is rate limited per network address and a deleted address keeps its used allowance. For a public launch consider a CAPTCHA too. Registration also still tells a visitor when an email is already taken.
- **Scanned PDFs.** The AI reads selectable text. A PDF that is only page images has no text, and the user is told so. Adding OCR would be the next step.
- **Watermark text** uses the standard PDF fonts, so it supports Latin letters, numbers and punctuation. Other scripts are rejected with a clear message.
- **Compression** is pure JavaScript (image recompression, dead-object removal, repacking). Image-heavy PDFs shrink a lot, text-only PDFs shrink little. Ghostscript would compress further but is not required.
- **Single instance.** SQLite, the in-memory rate limiter and the per-user job limiter assume one server. To scale out, move the database to PostgreSQL and these limiters to a shared store such as Redis.
- **Domain dates are only as good as the registry.** Several common endings are missing from IANA's list of registry servers, so the servers for `.io`, `.sh`, `.ac`, `.me`, `.co`, `.us`, `.so`, `.my`, `.de` and `.ch` are built in (set `RDAP_EXTRA_SERVERS=false` to turn this off). Endings with no known registry, such as `.gg`, are flagged straight away so their date can be entered by hand. Some country registries do not publish expiry dates over RDAP, and names under shared suffixes such as `it.com` cannot be looked up at all. Those are flagged in the list so their date can be entered by hand. Telegram bot tokens are stored in the database so the server can send alerts; they are never sent back to the browser.
- **Live services.** The Gemini and Razorpay integrations follow the providers' documented REST and signature formats and are tested against local stand-ins. Do one real end-to-end run with your own keys (Razorpay test mode is free) before launching.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `npm install` fails on a native module | Use Node 22.13 or newer. On Linux install `python3 make g++` so a module can compile if no prebuilt binary exists |
| Cannot sign in on a production build over http | Serve over HTTPS, or for a local trial only set `COOKIE_SECURE=false` |
| "You already have a file being processed" | Free accounts process one file at a time (Pro: two). Wait for the current job to finish |
| Confirmation or reset emails do not arrive | Check the spam folder, confirm `SMTP_*` and `MAIL_FROM` are correct (the server log shows "could not send" errors), and that your sender domain is verified with the provider. In development the links are printed in the terminal |
| Server exits at start in production with a JWT_SECRET error | Set a real random secret (see `.env.example`). Example values are refused on purpose |
| 403 "request was blocked for your safety" | The page origin must match `APP_URL` or the `Host` header. Check `APP_URL` and your proxy |
| "AI features are not set up" | Set `GEMINI_API_KEY` and restart |
| Checkout button disabled | Set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` |
| Paid but still Free | Check **Admin, Payments**. If the order shows "Not completed", configure the webhook. Admins can also grant Pro from **Users** |
| Everyone shares one rate limit | Set `TRUST_PROXY=1` when behind a proxy so real client IPs are used |
| Data lost after a deploy | `DATA_DIR` must point at a persistent disk or volume |
