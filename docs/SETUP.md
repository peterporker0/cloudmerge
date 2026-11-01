# Local setup (Phase 1)

Requirements: Node.js 20+ and npm.

1. Run `npm install` from the repository root.
2. Run `npm run dev` to start the Vite frontend.
3. The Worker skeleton is in `backend/`; configure a Cloudflare D1 database and `backend/wrangler.toml` before running `npm run dev --workspace backend`.

The dashboard intentionally shows empty states and em dashes. It does not invent storage quotas or connected accounts. Google OAuth, real Drive data, and uploads are not implemented in Phase 1.
