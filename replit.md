# PDF Genius AI

Full-stack PDF processing, Gemini AI document assistant, RDAP domain-expiry monitor, and Pro-only domain failover & Telegram page-status automation platform.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the Express API server (default port 5000)
- `pnpm --filter @workspace/pdf-genius run dev` — run the Vite React frontend dev server (proxies `/api` to `http://localhost:5000`)
- `pnpm --filter @workspace/api-server test` — run the automated backend test suite
- `pnpm run typecheck` — typecheck shared libraries and workspace packages
- `pnpm run build` — typecheck and build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate Orval React Query hooks and Zod schemas from the OpenAPI spec
- `node scripts/create-admin.js <email> <password>` — create or promote an administrator account

## Stack

- **Monorepo:** pnpm workspaces, Node.js 24, TypeScript 5.9
- **Backend (`@workspace/api-server`):** Express 5, `better-sqlite3` (WAL mode), JWT `httpOnly` sessions + CSRF custom header guard, forked child-process PDF worker pool (`pdf-lib`, `pdfjs-dist`, `sharp`, `@napi-rs/canvas`, `@pdfsmaller/pdf-encrypt`)
- **Frontend (`@workspace/pdf-genius`):** React 19, Vite 7, React Router 7, TanStack Query 5
- **Integrations:** Google Gemini REST API, Stripe Checkout + webhooks, NOWPayments Crypto IPN, RDAP domain lookups, Telegram Bot API
- **API Contracts (`@workspace/api-spec`, `@workspace/api-zod`, `@workspace/api-client-react`):** OpenAPI 3.1 + Orval codegen

## Where Things Live

- `artifacts/api-server/src/legacy/src/` — active Express backend, SQLite schema (`db.js`), runtime settings (`settings.js`), routes, and services
- `artifacts/api-server/tests/` — isolated Node test runner suites (temp SQLite + mocked DNS/HTTP/Telegram)
- `artifacts/pdf-genius/src/` — React application pages (`public/`, `app/`, `admin/`), contexts, and components
- `lib/api-spec/openapi.yaml` — OpenAPI 3.1 contract for domain failover, entry-domain verification, and Telegram report endpoints
