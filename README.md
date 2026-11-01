# CloudMerge

One dashboard. Multiple drives. Unified storage management.

CloudMerge is a management layer for multiple Google Drive accounts. Files remain in their original Google accounts; this project does not merge Google's storage infrastructure or create a single pooled Google quota.

## Phase 1 scaffold
- Responsive React + Vite + TypeScript dashboard
- Cloudflare Worker API skeleton with a health endpoint
- Cloudflare D1 schema for accounts, file metadata, preferences, and upload history
- Architecture, OAuth, setup, and deployment documentation

## Current status
The UI is a starter scaffold. Google OAuth, Drive API integration, live quota synchronization, actual uploads, and public deployment are **not implemented yet**.

## Development
```bash
npm install
npm run dev
npm run build
```

See `docs/` for setup, architecture, OAuth, and deployment notes.

## Security
Never commit Google OAuth client secrets, encryption keys, session secrets, or refresh tokens. Configure secrets only in the Cloudflare Worker environment.
