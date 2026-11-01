# CloudMerge architecture

CloudMerge is a metadata and orchestration layer over multiple Google Drive accounts. It does not merge Google's storage infrastructure and does not store uploaded file bytes in D1 or Cloudflare hosting.

## Trust boundaries
- React frontend: presentation only; no OAuth client secret or refresh token.
- Cloudflare Worker: validates the user's session, performs OAuth exchanges, encrypts tokens, and calls Drive API server-side.
- Cloudflare D1: stores user, drive, file metadata, preferences, and upload history. OAuth refresh tokens must be encrypted before persistence.
- Google Drive: authoritative storage location and source of truth for file bytes and quota.

## Upload allocation
For a complete file, compare its size against each connected drive's freshly synchronized available quota. Select a destination according to the configured strategy, then create a resumable upload session with Google Drive. Never split a file between accounts. Treat quota checks as advisory because concurrent uploads and Google-side storage changes can race; handle quota errors from Drive API.

## Important API scope distinction
`drive.file` is the preferred least-privilege starting scope, but it does not grant blanket access to every pre-existing file in a user's Drive. Full-drive browsing requires a broader scope and may require Google OAuth verification and additional review. Phase 2 must decide and document the intended access model before requesting consent.
