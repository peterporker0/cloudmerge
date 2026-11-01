# Zero-cost-first deployment plan

1. Push the repository to a GitHub repository.
2. Create a Cloudflare account and import the frontend repository into Cloudflare Pages. Set the root directory to `frontend`, build command to `npm run build`, and output directory to `dist` (or use the monorepo root configuration consistently if the build setup is later consolidated).
3. Create a Cloudflare Worker for the API and deploy `backend/` with Wrangler.
4. Create a Cloudflare D1 database, replace the placeholder `database_id` in `backend/wrangler.toml`, then apply `backend/schema.sql` with Wrangler.
5. Add all OAuth/session/encryption credentials as Worker secrets. Configure the frontend API base URL and production callback URI.
6. Add the deployed HTTPS callback URL to the Google OAuth client's authorized redirect URIs.
7. Configure CORS narrowly for the production Pages origin, secure cookies, and HTTPS-only traffic.
8. Test OAuth, multiple account linking, token refresh, account isolation, quota reads, uploads, and disconnect/revoke behavior against real Google accounts before launch.

Cloudflare Pages, Workers, and D1 offer free tiers, but they have usage quotas and product limits. Free does not mean unlimited compute, database reads/writes, build minutes, or guaranteed uptime. Recheck the current provider limits before launch. Google API quotas and OAuth verification are separate constraints.

For large files, the browser should upload directly to a Google Drive resumable-upload session initiated by the Worker. Do not proxy multi-gigabyte file bytes through the Worker or store them in D1/Pages. The Worker should authorize, select the destination account, create the resumable session, and persist metadata; the browser transfers bytes to Google's upload endpoint and reports progress.
