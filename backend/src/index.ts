export interface Env {
  DB: D1Database;
  APP_ENV: string;
  FRONTEND_URL: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_REDIRECT_URI: string;
  TOKEN_ENCRYPTION_KEY: string;
  SESSION_SECRET: string;
}

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO = "https://openidconnect.googleapis.com/v1/userinfo";
const PHOTOS_PICKER = "https://photospicker.googleapis.com/v1";
const PHOTOS_LIBRARY = "https://photoslibrary.googleapis.com/v1";
const PHOTOS_SCOPES = "https://www.googleapis.com/auth/photospicker.mediaitems.readonly https://www.googleapis.com/auth/photoslibrary.appendonly";
const STORAGE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const SESSION_SECONDS = 60 * 60 * 24 * 30;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});
const redirect = (url: string, headers?: HeadersInit) => new Response(null, { status: 302, headers: { location: url, ...Object.fromEntries(new Headers(headers)) } });
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const random = (size = 32) => { const bytes = crypto.getRandomValues(new Uint8Array(size)); return b64url(bytes); };
const sha256 = async (value: string) => b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
const enc = new TextEncoder();

function cookie(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie") || "";
  const item = raw.split(";").map(v => v.trim()).find(v => v.startsWith(name + "="));
  return item ? decodeURIComponent(item.slice(name.length + 1)) : null;
}
function cookieHeader(value: string, maxAge: number) {
  return `cm_session=${encodeURIComponent(value)}; HttpOnly; Secure; SameSite=None; Path=/; Max-Age=${maxAge}`;
}
async function sessionUser(request: Request, env: Env): Promise<string | null> {
  const token = cookie(request, "cm_session");
  if (!token) return null;
  const hash = await sha256(token);
  const row = await env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?").bind(hash, Math.floor(Date.now() / 1000)).first<{ user_id: string }>();
  return row?.user_id || null;
}
async function encryptToken(value: string, keyText: string): Promise<string> {
  const raw = Uint8Array.from(atob(keyText), c => c.charCodeAt(0));
  if (raw.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must be base64-encoded 32 bytes");
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(value));
  return b64url(new Uint8Array([...iv, ...new Uint8Array(ciphertext)]));
}
async function decryptToken(value: string, keyText: string): Promise<string> {
  const raw = Uint8Array.from(atob(keyText), ch => ch.charCodeAt(0));
  if (raw.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must be base64-encoded 32 bytes");
  const packed = Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4)), ch => ch.charCodeAt(0));
  const iv = packed.slice(0, 12);
  const ciphertext = packed.slice(12);
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new TextDecoder().decode(plaintext);
}
async function accessTokenForDrive(env: Env, drive: { id: string; encrypted_access_token: string | null; encrypted_refresh_token: string; token_expiry: string | null }): Promise<string> {
  const expiry = drive.token_expiry ? Date.parse(drive.token_expiry) : 0;
  if (drive.encrypted_access_token && expiry > Date.now() + 60_000) {
    return decryptToken(drive.encrypted_access_token, env.TOKEN_ENCRYPTION_KEY);
  }
  const refreshToken = await decryptToken(drive.encrypted_refresh_token, env.TOKEN_ENCRYPTION_KEY);
  const response = await fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: refreshToken, grant_type: "refresh_token" })
  });
  const tokens = await response.json() as { access_token?: string; expires_in?: number; error?: string };
  if (!response.ok || !tokens.access_token) throw new Error(tokens.error || "Google token refresh failed");
  const encrypted = await encryptToken(tokens.access_token, env.TOKEN_ENCRYPTION_KEY);
  const tokenExpiry = new Date(Date.now() + (tokens.expires_in || 3600) * 1000).toISOString();
  await env.DB.prepare("UPDATE connected_drives SET encrypted_access_token = ?, token_expiry = ?, connection_status = 'connected' WHERE id = ?")
    .bind(encrypted, tokenExpiry, drive.id).run();
  return tokens.access_token;
}
async function cors(request: Request, env: Env, response: Response) {
  const origin = request.headers.get("Origin");
  const allowed = env.FRONTEND_URL.replace(/\/$/, "");
  const headers = new Headers(response.headers);
  if (origin === allowed) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-credentials", "true");
    headers.set("vary", "Origin");
  }
  headers.set("access-control-allow-methods", "GET,POST,DELETE,OPTIONS");
  headers.set("access-control-allow-headers", "content-type, x-upload-id, x-upload-offset");
  return new Response(response.body, { status: response.status, headers });
}
async function beginOAuth(request: Request, env: Env, intent: "login" | "link") {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_REDIRECT_URI) return json({ error: "Google OAuth is not configured yet" }, 503);
  const userId = intent === "link" ? await sessionUser(request, env) : null;
  if (intent === "link" && !userId) return json({ error: "Sign in before linking another Google Photos account" }, 401);
  const state = random();
  const verifier = random(48);
  const challenge = await sha256(verifier);
  await env.DB.prepare("INSERT INTO oauth_states (state_hash,user_id,code_verifier,intent,expires_at) VALUES (?,?,?,?,?)")
    .bind(await sha256(state), userId, verifier, intent, Math.floor(Date.now() / 1000) + 600).run();
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    response_type: "code",
    scope: `openid email profile ${PHOTOS_SCOPES} ${STORAGE_SCOPE}`,
    access_type: "offline",
    prompt: "select_account consent",
    include_granted_scopes: "true",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256"
  });
  return redirect(`${GOOGLE_AUTH}?${params.toString()}`);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return cors(request, env, new Response(null, { status: 204 }));
    let response: Response;

    if (request.method === "GET" && url.pathname === "/api/health") {
      response = json({ service: "cloudmerge-api", status: "ok", environment: env.APP_ENV });
    } else if (url.pathname === "/api/files" || url.pathname.startsWith("/api/uploads") || url.pathname === "/api/drives") {
      response = json({ error:"Google Drive features have been removed from CloudMerge Photos." },410);
    } else if (request.method === "GET" && url.pathname === "/api/photos/accounts") {
      const userId=await sessionUser(request,env);
      if(!userId) response=json({error:"Unauthorized"},401);
      else {
        const {results}=await env.DB.prepare("SELECT id,google_email,display_name,picture_url,connection_status,last_synced_at FROM connected_drives WHERE user_id=? AND connection_status='connected' ORDER BY created_at").bind(userId).all();
        response=json({accounts:results});
      }
    } else if (request.method === "GET" && url.pathname === "/api/photos/storage") {
      const userId = await sessionUser(request, env);
      if (!userId) response = json({ error: "Unauthorized" }, 401);
      else {
        try {
          const accountId = url.searchParams.get("accountId") || "";
          const account = await env.DB.prepare("SELECT id,encrypted_access_token,encrypted_refresh_token,token_expiry FROM connected_drives WHERE id=? AND user_id=? AND connection_status='connected'")
            .bind(accountId, userId).first<{id:string;encrypted_access_token:string|null;encrypted_refresh_token:string;token_expiry:string|null}>();
          if (!account) response = json({ error: "Connected Google account not found." }, 404);
          else {
            const token = await accessTokenForDrive(env, account);
            const quotaResponse = await fetch("https://www.googleapis.com/drive/v3/about?fields=storageQuota(limit,usage,usageInDrive,usageInDriveTrash)", {
              headers: { authorization: "Bearer " + token }
            });
            const quota = await quotaResponse.json() as { storageQuota?: { limit?: string; usage?: string; usageInDrive?: string; usageInDriveTrash?: string }; error?: { message?: string } };
            if (!quotaResponse.ok || !quota.storageQuota) {
              response = json({ error: quota.error?.message || "Google storage information is not available. Reconnect the account and grant storage access." }, quotaResponse.status === 403 ? 403 : 502);
            } else {
              response = json({
                accountId,
                totalBytes: quota.storageQuota.limit ? Number(quota.storageQuota.limit) : null,
                usedBytes: Number(quota.storageQuota.usage || 0),
                driveBytes: Number(quota.storageQuota.usageInDrive || 0),
                trashBytes: Number(quota.storageQuota.usageInDriveTrash || 0),
                scope: "google-account-shared"
              });
            }
          }
        } catch (error) {
          response = json({ error: error instanceof Error ? error.message : "Could not read Google Account storage." }, 500);
        }
      }
    } else if (request.method === "POST" && url.pathname === "/api/photos/accounts/disconnect") {
      const userId=await sessionUser(request,env);
      if(!userId) response=json({error:"Unauthorized"},401);
      else {
        try {
          const input=await request.json() as {accountId?:string};
          const account=await env.DB.prepare("SELECT id,encrypted_refresh_token FROM connected_drives WHERE id=? AND user_id=? AND connection_status='connected'").bind(String(input.accountId||""),userId).first<{id:string;encrypted_refresh_token:string}>();
          if(!account) response=json({error:"Google Photos account not found."},404);
          else {
            try {const rt=await decryptToken(account.encrypted_refresh_token,env.TOKEN_ENCRYPTION_KEY);await fetch("https://oauth2.googleapis.com/revoke",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({token:rt})});} catch {}
            await env.DB.batch([
              env.DB.prepare("UPDATE resumable_uploads SET status='cancelled' WHERE drive_id=? AND user_id=? AND status='uploading'").bind(account.id,userId),
              env.DB.prepare("UPDATE upload_history SET upload_status='cancelled',error_message='Google Photos account disconnected' WHERE drive_id=? AND user_id=? AND upload_status='uploading'").bind(account.id,userId),
              env.DB.prepare("UPDATE connected_drives SET connection_status='disconnected',encrypted_access_token=NULL,encrypted_refresh_token='',token_expiry=NULL WHERE id=? AND user_id=?").bind(account.id,userId)
            ]);
            response=json({ok:true});
          }
        } catch(error) {response=json({error:error instanceof Error?error.message:"Could not disconnect Google Photos account."},500);}
      }
    } else if (request.method === "GET" && url.pathname === "/api/auth/google/start") {
      response = await beginOAuth(request, env, url.searchParams.get("intent") === "link" ? "link" : "login");
    } else if (request.method === "GET" && url.pathname === "/api/auth/google/callback") {
      const state = url.searchParams.get("state");
      const code = url.searchParams.get("code");
      if (!state || !code) response = json({ error: "Missing OAuth state or authorization code" }, 400);
      else {
        const stateHash = await sha256(state);
        const oauth = await env.DB.prepare("SELECT user_id,code_verifier,intent FROM oauth_states WHERE state_hash = ? AND expires_at > ?")
          .bind(stateHash, Math.floor(Date.now() / 1000)).first<{ user_id: string | null; code_verifier: string; intent: "login" | "link" }>();
        await env.DB.prepare("DELETE FROM oauth_states WHERE state_hash = ?").bind(stateHash).run();
        if (!oauth) response = json({ error: "OAuth state expired or invalid. Please try again." }, 400);
        else {
          const tokenResponse = await fetch(GOOGLE_TOKEN, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              code,
              client_id: env.GOOGLE_CLIENT_ID,
              client_secret: env.GOOGLE_CLIENT_SECRET,
              redirect_uri: env.GOOGLE_REDIRECT_URI,
              grant_type: "authorization_code",
              code_verifier: oauth.code_verifier
            })
          });
          const tokens = await tokenResponse.json() as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
          if (!tokenResponse.ok || !tokens.access_token) response = json({ error: "Google token exchange failed", detail: tokens.error || "Unknown error" }, 502);
          else {
            const profileResponse = await fetch(GOOGLE_USERINFO, { headers: { authorization: `Bearer ${tokens.access_token}` } });
            const profile = await profileResponse.json() as { sub?: string; email?: string; name?: string; picture?: string };
            if (!profileResponse.ok || !profile.sub || !profile.email) response = json({ error: "Unable to read Google account details" }, 502);
            else {
              let userId = oauth.user_id;
              if (oauth.intent === "login") {
                const existing = await env.DB.prepare("SELECT id FROM users WHERE google_subject = ?").bind(profile.sub).first<{ id: string }>();
                userId = existing?.id || crypto.randomUUID();
                await env.DB.prepare("INSERT INTO users (id,google_subject,email) VALUES (?,?,?) ON CONFLICT(google_subject) DO UPDATE SET email=excluded.email")
                  .bind(userId, profile.sub, profile.email).run();
              }
              if (!userId) response = json({ error: "Unable to resolve CloudMerge user" }, 500);
              else {
                const existingDrive = await env.DB.prepare("SELECT id,encrypted_refresh_token FROM connected_drives WHERE user_id = ? AND google_subject = ?")
                  .bind(userId, profile.sub).first<{ id: string; encrypted_refresh_token: string }>();
                const refreshToken = tokens.refresh_token;
                if (!refreshToken && (!existingDrive || !existingDrive.encrypted_refresh_token)) response = json({ error: "Google did not return a refresh token. Revoke CloudMerge access in your Google Account and retry." }, 400);
                else {
                  const driveId = existingDrive?.id || crypto.randomUUID();
                  const encryptedRefresh = refreshToken ? await encryptToken(refreshToken, env.TOKEN_ENCRYPTION_KEY) : existingDrive!.encrypted_refresh_token;
                  const encryptedAccess = await encryptToken(tokens.access_token, env.TOKEN_ENCRYPTION_KEY);
                  const expires = new Date(Date.now() + (tokens.expires_in || 3600) * 1000).toISOString();
                  await env.DB.prepare(`INSERT INTO connected_drives (id,user_id,google_subject,google_email,display_name,picture_url,encrypted_access_token,encrypted_refresh_token,token_expiry,total_storage_bytes,used_storage_bytes,connection_status,last_synced_at)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,'connected',strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                    ON CONFLICT(user_id,google_subject) DO UPDATE SET google_email=excluded.google_email,display_name=excluded.display_name,picture_url=excluded.picture_url,encrypted_access_token=excluded.encrypted_access_token,encrypted_refresh_token=excluded.encrypted_refresh_token,token_expiry=excluded.token_expiry,total_storage_bytes=excluded.total_storage_bytes,used_storage_bytes=excluded.used_storage_bytes,connection_status='connected',last_synced_at=excluded.last_synced_at`)
                    .bind(driveId,userId,profile.sub,profile.email,profile.name || null,profile.picture || null,encryptedAccess,encryptedRefresh,expires,null,null).run();
                  let sessionToken: string | null = null;
                  if (oauth.intent === "login") {
                    sessionToken = random(48);
                    await env.DB.prepare("INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)")
                      .bind(await sha256(sessionToken),userId,Math.floor(Date.now()/1000)+SESSION_SECONDS).run();
                  }
                  const headers = new Headers({ location: `${env.FRONTEND_URL.replace(/\/$/,"")}/?google_connected=1`, "cache-control": "no-store" });
                  if (sessionToken) headers.append("set-cookie", cookieHeader(sessionToken, SESSION_SECONDS));
                  response = new Response(null, { status: 302, headers });
                }
              }
            }
          }
        }
      }
    } else if (request.method === "GET" && url.pathname === "/api/me") {
      const userId = await sessionUser(request, env);
      if (!userId) response = json({ user: null }, 401);
      else {
        const user = await env.DB.prepare("SELECT id,email FROM users WHERE id = ?").bind(userId).first();
        response = json({ user });
      }
    } else if (request.method === "GET" && url.pathname === "/api/drives") {
      const userId = await sessionUser(request, env);
      if (!userId) response = json({ error: "Unauthorized" }, 401);
      else {
        const { results } = await env.DB.prepare("SELECT id,google_email,display_name,picture_url,total_storage_bytes,used_storage_bytes,connection_status,last_synced_at FROM connected_drives WHERE user_id = ? AND connection_status = 'connected' ORDER BY created_at")
          .bind(userId).all();
        response = json({ drives: results });
      }
    } else if (url.pathname.startsWith("/api/photos/uploads/")) {
      const userId = await sessionUser(request, env);
      if (!userId) response = json({ error: "Unauthorized" }, 401);
      else {
        try {
          if (request.method === "GET" && url.pathname === "/api/photos/uploads/history") {
            const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 50)));
            const accountId = String(url.searchParams.get("accountId") || "");
            const rows = accountId
              ? await env.DB.prepare("SELECT h.id,h.drive_id AS accountId,a.google_email AS accountEmail,h.file_name AS fileName,h.file_size_bytes AS fileSizeBytes,h.upload_status AS status,h.error_message AS error,h.created_at AS createdAt,h.completed_at AS completedAt FROM upload_history h LEFT JOIN connected_drives a ON a.id=h.drive_id WHERE h.user_id=? AND h.drive_id=? ORDER BY h.created_at DESC LIMIT ?").bind(userId,accountId,limit).all()
              : await env.DB.prepare("SELECT h.id,h.drive_id AS accountId,a.google_email AS accountEmail,h.file_name AS fileName,h.file_size_bytes AS fileSizeBytes,h.upload_status AS status,h.error_message AS error,h.created_at AS createdAt,h.completed_at AS completedAt FROM upload_history h LEFT JOIN connected_drives a ON a.id=h.drive_id WHERE h.user_id=? ORDER BY h.created_at DESC LIMIT ?").bind(userId,limit).all();
            response = json({ uploads: rows.results || [] });
          } else if (request.method === "POST" && url.pathname === "/api/photos/uploads/start") {
            const input = await request.json() as { accountId?: string; name?: string; mimeType?: string; size?: number };
            const name = String(input.name || "").slice(0, 255);
            const mimeType = String(input.mimeType || "");
            const size = Number(input.size || 0);
            if (!name || !(mimeType.startsWith("image/") || mimeType.startsWith("video/")) || !Number.isSafeInteger(size) || size <= 0 || (mimeType.startsWith("image/") && size > 200 * 1024 * 1024) || (mimeType.startsWith("video/") && size > 20 * 1024 * 1024 * 1024)) {
              response = json({ error: "Choose a valid photo (up to 200 MB) or video (up to 20 GB)." }, 400);
            } else {
              const account = await env.DB.prepare("SELECT id,encrypted_access_token,encrypted_refresh_token,token_expiry FROM connected_drives WHERE id=? AND user_id=? AND connection_status='connected'")
                .bind(String(input.accountId || ""), userId).first<{id:string;encrypted_access_token:string|null;encrypted_refresh_token:string;token_expiry:string|null}>();
              if (!account) response = json({ error: "Connected Google Photos account not found." }, 404);
              else {
                const token = await accessTokenForDrive(env, account);
                const start = await fetch(PHOTOS_LIBRARY + "/uploads", { method: "POST", headers: {
                  authorization: "Bearer " + token, "content-length": "0", "x-goog-upload-command": "start",
                  "x-goog-upload-content-type": mimeType, "x-goog-upload-protocol": "resumable", "x-goog-upload-raw-size": String(size)
                }});
                const uploadUrl = start.headers.get("x-goog-upload-url");
                if (!start.ok || !uploadUrl) response = json({ error: "Google Photos could not start the upload.", detail: await start.text() }, 502);
                else {
                  const id = crypto.randomUUID();
                  const encryptedUri = await encryptToken(uploadUrl, env.TOKEN_ENCRYPTION_KEY);
                  await env.DB.prepare("INSERT INTO resumable_uploads (id,user_id,drive_id,encrypted_session_uri,file_name,mime_type,file_size_bytes,uploaded_bytes,status,expires_at) VALUES (?,?,?,?,?,?,?,0,'uploading',?)")
                    .bind(id,userId,account.id,encryptedUri,name,mimeType,size,Math.floor(Date.now()/1000)+7*24*60*60).run();
                  await env.DB.prepare("INSERT INTO upload_history (id,user_id,drive_id,file_name,file_size_bytes,upload_status) VALUES (?,?,?,?,?,'uploading')")
                    .bind(id,userId,account.id,name,size).run();
                  response = json({ uploadId: id, uploadedBytes: 0 });
                }
              }
            }
          } else if (request.method === "POST" && url.pathname === "/api/photos/uploads/chunk") {
            const id = String(request.headers.get("x-upload-id") || "");
            const offset = Number(request.headers.get("x-upload-offset") || -1);
            const row = await env.DB.prepare("SELECT id,drive_id,encrypted_session_uri,file_name,mime_type,file_size_bytes,uploaded_bytes,status FROM resumable_uploads WHERE id=? AND user_id=?")
              .bind(id,userId).first<{id:string;drive_id:string;encrypted_session_uri:string;file_name:string;mime_type:string;file_size_bytes:number;uploaded_bytes:number;status:string}>();
            if (!row || row.status !== "uploading") response = json({ error: "Upload session not found or no longer active." }, 404);
            else if (!Number.isSafeInteger(offset) || offset !== row.uploaded_bytes) response = json({ error: "Upload offset does not match the saved session.", expectedOffset: row.uploaded_bytes }, 409);
            else {
              const chunk = await request.arrayBuffer();
              if (!chunk.byteLength || offset + chunk.byteLength > row.file_size_bytes) response = json({ error: "Invalid upload chunk size." }, 400);
              else {
                const uploadUrl = await decryptToken(row.encrypted_session_uri, env.TOKEN_ENCRYPTION_KEY);
                const final = offset + chunk.byteLength === row.file_size_bytes;
                const upstream = await fetch(uploadUrl, { method: "POST", headers: {
                  "content-length": String(chunk.byteLength), "content-type": "application/octet-stream",
                  "x-goog-upload-command": final ? "upload, finalize" : "upload", "x-goog-upload-offset": String(offset)
                }, body: chunk });
                if (!upstream.ok) response = json({ error: "Google Photos rejected the upload chunk.", detail: await upstream.text() }, 502);
                else if (final) {
                  const uploadToken = (await upstream.text()).trim();
                  if (!uploadToken) response = json({ error: "Google Photos did not return an upload token." }, 502);
                  else {
                    const account = await env.DB.prepare("SELECT id,encrypted_access_token,encrypted_refresh_token,token_expiry FROM connected_drives WHERE id=? AND user_id=? AND connection_status='connected'")
                      .bind(row.drive_id,userId).first<{id:string;encrypted_access_token:string|null;encrypted_refresh_token:string;token_expiry:string|null}>();
                    if (!account) response = json({ error: "Google Photos account was disconnected." }, 404);
                    else {
                      const token = await accessTokenForDrive(env, account);
                      const created = await fetch(PHOTOS_LIBRARY + "/mediaItems:batchCreate", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
                        body: JSON.stringify({ newMediaItems: [{ description: "Uploaded with CloudMerge Photos", simpleMediaItem: { fileName: row.file_name, uploadToken } }] })
                      });
                      const result = await created.json() as { newMediaItemResults?: Array<{ status?: { message?: string }; mediaItem?: { id?: string } }>; error?: { message?: string } };
                      const item = result.newMediaItemResults?.[0];
                      if (!created.ok || !item?.mediaItem?.id) {
                        const message = item?.status?.message || result.error?.message || "Google Photos could not create the media item.";
                        await env.DB.batch([
                          env.DB.prepare("UPDATE resumable_uploads SET status='failed' WHERE id=? AND user_id=?").bind(id,userId),
                          env.DB.prepare("UPDATE upload_history SET upload_status='failed',error_message=? WHERE id=? AND user_id=?").bind(message,id,userId)
                        ]);
                        response = json({ error: message }, 502);
                      } else {
                        await env.DB.batch([
                          env.DB.prepare("UPDATE resumable_uploads SET uploaded_bytes=?,status='completed' WHERE id=? AND user_id=?").bind(row.file_size_bytes,id,userId),
                          env.DB.prepare("UPDATE upload_history SET upload_status='completed',google_file_id=?,completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND user_id=?").bind(item.mediaItem.id,id,userId)
                        ]);
                        response = json({ complete: true, nextOffset: row.file_size_bytes, mediaItemId: item.mediaItem.id });
                      }
                    }
                  }
                } else {
                  const nextOffset = offset + chunk.byteLength;
                  await env.DB.prepare("UPDATE resumable_uploads SET uploaded_bytes=? WHERE id=? AND user_id=?").bind(nextOffset,id,userId).run();
                  response = json({ complete: false, nextOffset });
                }
              }
            }
          } else if (request.method === "GET" && url.pathname === "/api/photos/uploads/status") {
            const id = String(url.searchParams.get("id") || "");
            const row = await env.DB.prepare("SELECT id,drive_id,encrypted_session_uri,file_size_bytes,uploaded_bytes,status FROM resumable_uploads WHERE id=? AND user_id=?")
              .bind(id,userId).first<{id:string;drive_id:string;encrypted_session_uri:string;file_size_bytes:number;uploaded_bytes:number;status:string}>();
            if (!row) response = json({ error: "Upload session not found." }, 404);
            else if (row.status !== "uploading") response = json({ status: row.status, uploadedBytes: row.uploaded_bytes });
            else {
              const uploadUrl = await decryptToken(row.encrypted_session_uri, env.TOKEN_ENCRYPTION_KEY);
              const check = await fetch(uploadUrl, { method: "POST", headers: { "content-length": "0", "x-goog-upload-command": "query" } });
              if (!check.ok) response = json({ error: "Could not resume the Google Photos upload.", detail: await check.text() }, 502);
              else {
                const received = Number(check.headers.get("x-goog-upload-size-received") || row.uploaded_bytes);
                await env.DB.prepare("UPDATE resumable_uploads SET uploaded_bytes=? WHERE id=? AND user_id=?").bind(received,id,userId).run();
                response = json({ status: "uploading", uploadedBytes: received, fileSizeBytes: row.file_size_bytes });
              }
            }
          } else if (request.method === "POST" && url.pathname === "/api/photos/uploads/cancel") {
            const id = String(url.searchParams.get("id") || "");
            await env.DB.batch([
              env.DB.prepare("UPDATE resumable_uploads SET status='cancelled' WHERE id=? AND user_id=? AND status='uploading'").bind(id,userId),
              env.DB.prepare("UPDATE upload_history SET upload_status='cancelled' WHERE id=? AND user_id=? AND upload_status='uploading'").bind(id,userId)
            ]);
            response = json({ ok: true });
          } else response = json({ error: "Not found" }, 404);
        } catch (error) { response = json({ error: error instanceof Error ? error.message : "Photos upload failed." }, 500); }
      }
    } else if (url.pathname.startsWith("/api/photos/picker/")) {
      const userId = await sessionUser(request, env);
      if (!userId) response = json({ error: "Unauthorized" }, 401);
      else {
        try {
          const accountId = request.method === "POST" ? String(((await request.json()) as { accountId?: string }).accountId || "") : String(url.searchParams.get("accountId") || "");
          const account = await env.DB.prepare("SELECT id,encrypted_access_token,encrypted_refresh_token,token_expiry FROM connected_drives WHERE id=? AND user_id=? AND connection_status='connected'")
            .bind(accountId,userId).first<{id:string;encrypted_access_token:string|null;encrypted_refresh_token:string;token_expiry:string|null}>();
          if (!account) response = json({ error: "Connected Google Photos account not found." }, 404);
          else {
            const token = await accessTokenForDrive(env, account);
            const suffix = url.pathname.replace("/api/photos/picker", "");
            let upstream: Response;
            if (request.method === "POST" && suffix === "/sessions") {
              upstream = await fetch(PHOTOS_PICKER + "/sessions", { method:"POST", headers:{authorization:"Bearer "+token,"content-type":"application/json"}, body:JSON.stringify({}) });
            } else if (request.method === "GET" && suffix.startsWith("/sessions/")) {
              const sessionId = decodeURIComponent(suffix.slice("/sessions/".length));
              upstream = await fetch(PHOTOS_PICKER + "/sessions/" + encodeURIComponent(sessionId), { headers:{authorization:"Bearer "+token} });
            } else if (request.method === "GET" && suffix === "/media-items") {
              const params = new URLSearchParams({sessionId:String(url.searchParams.get("sessionId")||""),pageSize:"100"});
              const pageToken=url.searchParams.get("pageToken"); if(pageToken) params.set("pageToken",pageToken);
              upstream = await fetch(PHOTOS_PICKER + "/mediaItems?" + params.toString(), { headers:{authorization:"Bearer "+token} });
            } else if (request.method === "DELETE" && suffix.startsWith("/sessions/")) {
              const sessionId = decodeURIComponent(suffix.slice("/sessions/".length));
              upstream = await fetch(PHOTOS_PICKER + "/sessions/" + encodeURIComponent(sessionId), { method:"DELETE", headers:{authorization:"Bearer "+token} });
            } else {
              response = json({ error:"Unsupported Google Photos Picker operation." },405);
              upstream = null as unknown as Response;
            }
            if (upstream) {
              const body = upstream.status === 204 ? null : await upstream.text();
              response = new Response(body, {status:upstream.status,headers:{"content-type":upstream.headers.get("content-type")||"application/json","cache-control":"no-store"}});
            }
          }
        } catch (error) { response = json({ error:error instanceof Error?error.message:"Google Photos Picker request failed." },500); }
      }
    } else if (request.method === "POST" && url.pathname === "/api/auth/logout") {
      const token = cookie(request, "cm_session");
      if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
      response = new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json", "set-cookie": "cm_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0", "cache-control": "no-store" } });
    } else {
      response = json({ error: "Not found" }, 404);
    }
    return cors(request, env, response);
  }
};
