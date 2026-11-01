# Google OAuth setup checklist

This is a manual prerequisite for Phase 2. Do not paste client secrets into frontend files or commit them to GitHub.

1. Open https://console.cloud.google.com/ and create a dedicated Google Cloud project for CloudMerge.
2. In APIs & Services → Library, enable **Google Drive API**.
3. Configure the OAuth consent screen / Google Auth Platform branding, audience, contact details, and data-access scopes. Add test users while the app is in Testing.
4. Create an OAuth client with application type **Web application**.
5. Add the exact production Worker callback URL as an authorized redirect URI. During local development, add the exact localhost callback used by the Worker. Scheme, hostname, path, and trailing slash must match exactly.
6. Keep the OAuth client ID and client secret in Cloudflare Worker secrets, not Vite `VITE_*` variables.
7. Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY`, and `SESSION_SECRET` using `wrangler secret put` (or the Cloudflare dashboard secret interface). Use separate secrets for development and production.
8. Implement the server-side authorization-code flow with a cryptographically random, one-time OAuth `state`; bind it to the initiating signed-in user and the specific account-link operation. Validate it on callback before exchanging the code.
9. Request offline access when a refresh token is required. Handle the fact that Google may only return a refresh token on initial consent; preserve an existing valid refresh token when a later token response omits one.
10. Use `prompt=select_account` when adding another Google account so the user can select the intended identity. Verify the returned Google subject and email; never trust a client-supplied email as account identity.
11. Store refresh tokens encrypted server-side using authenticated encryption (for example AES-GCM via Web Crypto) with a key held only as a Worker secret. Do not put tokens in browser storage or logs.
12. Configure the app's authorized domains, privacy policy, terms, and verification materials before public release. Drive scopes that access broad user data may trigger Google's verification and security review requirements.

## Scope decision

- `openid email profile`: identify the Google user; not enough to manage Drive.
- `https://www.googleapis.com/auth/drive.file`: narrower Drive access for files created by the app or explicitly selected/shared with it. It does **not** mean full access to every existing file in the account.
- Broader Drive scopes are needed for a unified explorer of pre-existing Drive content. Choose the narrowest scope that genuinely supports the product, explain the access in consent UX, and complete Google's applicable verification/review. Do not silently downgrade the UI into claiming full-drive access if only `drive.file` was granted.

Google's official guide: https://developers.google.com/identity/protocols/oauth2/web-server
