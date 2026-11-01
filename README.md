# CloudMerge Photos

A personal media workspace for connecting multiple Google Photos accounts, uploading photos and videos in bulk, and selecting existing media securely.

## Product scope
- Google Photos accounts only. Google Drive integration and document storage are intentionally removed.
- Upload photos and videos directly to Google Photos using the Google Photos Library API.
- Select existing photos and videos using the Google Photos Picker API.
- Bulk uploads use resumable upload sessions and a browser-persisted queue.
- Media remains in the user's Google Photos account.

## Important Google storage note
Each Google account's free storage is shared across Google Photos, Gmail, and Google Drive. CloudMerge does not create additional storage or combine Google's quotas. The Photos APIs do not provide a reliable account-wide quota display for this app.

## Google Cloud setup
Enable:
- Google Photos Picker API
- Google Photos Library API

OAuth scopes:
- `openid`
- `email`
- `profile`
- `https://www.googleapis.com/auth/photospicker.mediaitems.readonly`
- `https://www.googleapis.com/auth/photoslibrary.appendonly`

The Picker API only returns media explicitly selected by the user. It does not allow unrestricted browsing of the entire Photos library.

## Development
```bash
npm install
npm run dev
npm run build
```

## Security
Never commit OAuth client secrets, encryption keys, session secrets, or refresh tokens. Store secrets only in Cloudflare Worker environment variables.
