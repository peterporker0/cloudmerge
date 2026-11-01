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
const DRIVE_ABOUT = "https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress,photoLink),storageQuota(limit,usage,usageInDrive,usageInDriveTrash)"; // Retained only for legacy unreachable code; Drive routes return 410.\nconst PHOTOS_PICKER = "https://photospicker.googleapis.com/v1";
const PHOTOS_LIBRARY = "https://photoslibrary.googleapis.com/v1";
const PHOTOS_SCOPES = "https://www.googleapis.com/auth/photospicker.mediaitems.readonly https://www.googleapis.com/auth/photoslibrary.appendonly";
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
  headers.set("access-control-allow-methods", "GET,POST,OPTIONS");
  headers.set("access-control-allow-headers", "content-type, content-range, x-upload-id");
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
    scope: `openid email profile ${PHOTOS_SCOPES}`,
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
    } else if (request.method === "POST" && url.pathname === "/api/drives/disconnect") {
      const userId = await sessionUser(request, env);
      if (!userId) response = json({ error: "Unauthorized" }, 401);
      else {
        try {
          const input = await request.json() as { driveId?: string };
          const driveId = String(input.driveId || "");
          const drive = await env.DB.prepare("SELECT id,encrypted_refresh_token FROM connected_drives WHERE id=? AND user_id=? AND connection_status='connected'")
            .bind(driveId,userId).first<{id:string;encrypted_refresh_token:string}>();
          if (!drive) response = json({ error: "Connected Google account not found." }, 404);
          else {
            try {
              const refreshToken = await decryptToken(drive.encrypted_refresh_token, env.TOKEN_ENCRYPTION_KEY);
              await fetch("https://oauth2.googleapis.com/revoke", { method:"POST", headers:{"content-type":"application/x-www-form-urlencoded"}, body:new URLSearchParams({token:refreshToken}) });
            } catch { /* Local disconnection must still complete if Google's revoke endpoint is unavailable. */ }
            await env.DB.batch([
              env.DB.prepare("UPDATE resumable_uploads SET status='cancelled' WHERE drive_id=? AND user_id=? AND status='uploading'").bind(driveId,userId),
              env.DB.prepare("UPDATE upload_history SET upload_status='cancelled',error_message='Google Photos account disconnected' WHERE drive_id=? AND user_id=? AND upload_status='uploading'").bind(driveId,userId),
              env.DB.prepare("UPDATE connected_drives SET connection_status='disconnected',encrypted_access_token=NULL,encrypted_refresh_token='',token_expiry=NULL WHERE id=? AND user_id=?").bind(driveId,userId)
            ]);
            response = json({ ok:true, message:"Google Photos account disconnected. Your original photos and videos remain in Google Photos." });
          }
        } catch (error) { response = json({ error:error instanceof Error?error.message:"Unable to disconnect Google account." },500); }
      }
    } else if (url.pathname.startsWith("/api/files") || url.pathname.startsWith("/api/uploads")) {
      response = json({ error: "Google Drive storage has been removed from CloudMerge. Use Google Photos features instead." }, 410);
    } else if (request.method === "GET" && url.pathname === "/api/files") {
      const userId = await sessionUser(request, env);
      if (!userId) response = json({ error: "Unauthorized" }, 401);
      else {
        const folderId = url.searchParams.get("folderId");
        const searchText = (url.searchParams.get("q") || "").trim().slice(0, 200);
        const requestedDrive = url.searchParams.get("driveId");
        const drives = await env.DB.prepare("SELECT id,google_email,encrypted_access_token,encrypted_refresh_token,token_expiry FROM connected_drives WHERE user_id = ? AND connection_status != 'disconnected' ORDER BY created_at")
          .bind(userId).all<{ id: string; google_email: string; encrypted_access_token: string | null; encrypted_refresh_token: string; token_expiry: string | null }>();
        const results = await Promise.all(drives.results.filter(d => !requestedDrive || d.id === requestedDrive).map(async drive => {
          try {
            const token = await accessTokenForDrive(env, drive);
            const clauses = ["trashed = false"];
            if (folderId) clauses.push("'" + folderId.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "' in parents");
            if (searchText) clauses.push("name contains '" + searchText.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'");
            const params = new URLSearchParams({
              pageSize: "100",
              orderBy: "folder,name",
              fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,webViewLink,thumbnailLink,parents,starred)",
              q: clauses.join(" and ")
            });
            const googleResponse = await fetch("https://www.googleapis.com/drive/v3/files?" + params.toString(), { headers: { authorization: "Bearer " + token } });
            const payload = await googleResponse.json() as { files?: Array<Record<string, unknown>>; nextPageToken?: string; error?: { message?: string } };
            if (!googleResponse.ok) throw new Error(payload.error?.message || "Google Drive files request failed");
            const files = (payload.files || []).map(file => ({
              id: String(file.id || ""), name: String(file.name || "Untitled"), mimeType: String(file.mimeType || "application/octet-stream"),
              size: Number(file.size || 0), modifiedTime: String(file.modifiedTime || ""), createdTime: String(file.createdTime || ""),
              webViewLink: String(file.webViewLink || ""), thumbnailLink: String(file.thumbnailLink || ""),
              parents: Array.isArray(file.parents) ? file.parents : [], starred: Boolean(file.starred),
              driveId: drive.id, driveEmail: drive.google_email
            }));
            return { files, nextPageToken: payload.nextPageToken || null, driveId: drive.id, driveEmail: drive.google_email };
          } catch (error) {
            return { files: [], nextPageToken: null, driveId: drive.id, driveEmail: drive.google_email, error: error instanceof Error ? error.message : "Unable to read this Drive" };
          }
        }));
        response = json({ files: results.flatMap(result => result.files), drives: results.map(({ driveId, driveEmail, nextPageToken, error }) => ({ driveId, driveEmail, nextPageToken, ...(error ? { error } : {}) })) });
      }
    } else if (url.pathname.startsWith("/api/photos/uploads/")) {
      const userId = await sessionUser(request, env);
      if (!userId) response = json({ error:"Unauthorized" },401);
      else {
        try {
          const suffix=url.pathname.replace("/api/photos/uploads/","");
          if(request.method==="POST" && suffix==="start") {
            const input=await request.json() as {accountId?:string;name?:string;mimeType?:string;size?:number};
            const name=String(input.name||"").trim().slice(0,255);
            const mimeType=String(input.mimeType||"").toLowerCase().slice(0,200);
            const size=Number(input.size||0);
            const isImage=mimeType.startsWith("image/");
            const isVideo=mimeType.startsWith("video/");
            if(!name||!Number.isSafeInteger(size)||size<=0||(!isImage&&!isVideo)) response=json({error:"Choose a valid photo or video file."},400);
            else if((isImage&&size>200*1024*1024)||(isVideo&&size>20*1024*1024*1024)) response=json({error:isImage?"Photos must be 200 MB or smaller.":"Videos must be 20 GB or smaller."},413);
            else {
              const account=await env.DB.prepare("SELECT id,google_email,encrypted_access_token,encrypted_refresh_token,token_expiry FROM connected_drives WHERE id=? AND user_id=? AND connection_status='connected'")
                .bind(String(input.accountId||""),userId).first<{id:string;google_email:string;encrypted_access_token:string|null;encrypted_refresh_token:string;token_expiry:string|null}>();
              if(!account) response=json({error:"Choose a connected Google Photos account."},404);
              else {
                const token=await accessTokenForDrive(env,account);
                const init=await fetch(PHOTOS_LIBRARY+"/uploads",{method:"POST",headers:{authorization:"Bearer "+token,"Content-Length":"0","X-Goog-Upload-Command":"start","X-Goog-Upload-Content-Type":mimeType,"X-Goog-Upload-Protocol":"resumable","X-Goog-Upload-Raw-Size":String(size)}});
                const sessionUri=init.headers.get("X-Goog-Upload-URL");
                if(!init.ok||!sessionUri) response=json({error:"Google Photos could not start this upload session.",detail:(await init.text()).slice(0,400)},502);
                else {
                  const id=crypto.randomUUID();
                  await env.DB.prepare("INSERT INTO resumable_uploads (id,user_id,drive_id,encrypted_session_uri,file_name,mime_type,file_size_bytes,uploaded_bytes,status,expires_at) VALUES (?,?,?,?,?,?,?,0,'uploading',?)")
                    .bind(id,userId,account.id,await encryptToken(sessionUri,env.TOKEN_ENCRYPTION_KEY),name,mimeType,size,Math.floor(Date.now()/1000)+7*24*60*60).run();
                  await env.DB.prepare("INSERT INTO upload_history (id,user_id,drive_id,file_name,file_size_bytes,upload_status) VALUES (?,?,?,?,?,'uploading')").bind(id,userId,account.id,name,size).run();
                  response=json({uploadId:id,chunkGranularity:Number(init.headers.get("X-Goog-Upload-Chunk-Granularity")||262144),uploadedTo:account.google_email,size});
                }
              }
            }
          } else if(request.method==="POST" && suffix==="chunk") {
            const uploadId=request.headers.get("x-upload-id")||"";
            const offset=Number(request.headers.get("x-upload-offset")||"NaN");
            const row=await env.DB.prepare("SELECT r.*,d.google_email,d.encrypted_access_token,d.encrypted_refresh_token,d.token_expiry FROM resumable_uploads r JOIN connected_drives d ON d.id=r.drive_id WHERE r.id=? AND r.user_id=? AND r.status='uploading' AND r.expires_at>?")
              .bind(uploadId,userId,Math.floor(Date.now()/1000)).first<{id:string;drive_id:string;encrypted_session_uri:string;file_name:string;mime_type:string;file_size_bytes:number;uploaded_bytes:number;google_email:string;encrypted_access_token:string|null;encrypted_refresh_token:string;token_expiry:string|null}>();
            const body=await request.arrayBuffer();
            if(!row) response=json({error:"Photo upload session not found or expired."},404);
            else if(!Number.isSafeInteger(offset)||offset<0||body.byteLength===0||body.byteLength>8*1024*1024||offset!==Number(row.uploaded_bytes)) response=json({error:"Invalid photo upload chunk offset or size."},400);
            else {
              const token=await accessTokenForDrive(env,row);
              const sessionUri=await decryptToken(row.encrypted_session_uri,env.TOKEN_ENCRYPTION_KEY);
              const end=offset+body.byteLength;
              const final=end>=Number(row.file_size_bytes);
              const google=await fetch(sessionUri,{method:"POST",headers:{"Content-Length":String(body.byteLength),"X-Goog-Upload-Command":final?"upload, finalize":"upload","X-Goog-Upload-Offset":String(offset)},body});
              if(!google.ok) response=json({error:"Google Photos rejected this upload chunk.",detail:(await google.text()).slice(0,400)},502);
              else if(!final) {
                await env.DB.prepare("UPDATE resumable_uploads SET uploaded_bytes=? WHERE id=? AND user_id=?").bind(end,uploadId,userId).run();
                response=json({complete:false,nextOffset:end,uploadedTo:row.google_email});
              } else {
                const uploadToken=(await google.text()).trim();
                if(!uploadToken) response=json({error:"Google Photos returned an empty upload token."},502);
                else {
                  const created=await fetch(PHOTOS_LIBRARY+"/mediaItems:batchCreate",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({newMediaItems:[{simpleMediaItem:{fileName:row.file_name,uploadToken}}]})});
                  const createdData=await created.json() as {newMediaItemResults?:Array<{status?:{message?:string};mediaItem?:{id?:string;filename?:string;mimeType?:string;mediaMetadata?:{creationTime?:string}}}>;error?:{message?:string}};
                  const item=createdData.newMediaItemResults?.[0]?.mediaItem;
                  if(!created.ok||!item?.id) response=json({error:createdData.error?.message||createdData.newMediaItemResults?.[0]?.status?.message||"Google Photos could not save the uploaded media."},502);
                  else {
                    await env.DB.prepare("UPDATE resumable_uploads SET uploaded_bytes=file_size_bytes,status='completed' WHERE id=? AND user_id=?").bind(uploadId,userId).run();
                    await env.DB.prepare("UPDATE upload_history SET google_file_id=?,upload_status='completed',completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND user_id=?").bind(item.id,uploadId,userId).run();
                    response=json({complete:true,nextOffset:Number(row.file_size_bytes),uploadedTo:row.google_email,mediaItem:item});
                  }
                }
              }
            }
          } else if(request.method==="GET" && suffix==="status") {
            const uploadId=url.searchParams.get("id")||"";
            const row=await env.DB.prepare("SELECT id,file_size_bytes,uploaded_bytes,status,encrypted_session_uri,drive_id FROM resumable_uploads WHERE id=? AND user_id=?")
              .bind(uploadId,userId).first<{id:string;file_size_bytes:number;uploaded_bytes:number;status:string;encrypted_session_uri:string;drive_id:string}>();
            if(!row) response=json({error:"Upload session not found."},404);
            else {
              let uploadedBytes=Number(row.uploaded_bytes);
              if(row.status==="uploading") {
                const account=await env.DB.prepare("SELECT id,encrypted_access_token,encrypted_refresh_token,token_expiry FROM connected_drives WHERE id=? AND user_id=?")
                  .bind(row.drive_id,userId).first<{id:string;encrypted_access_token:string|null;encrypted_refresh_token:string;token_expiry:string|null}>();
                if(account) {
                  const sessionUri=await decryptToken(row.encrypted_session_uri,env.TOKEN_ENCRYPTION_KEY);
                  const token=await accessTokenForDrive(env,account);
                  const check=await fetch(sessionUri,{method:"POST",headers:{authorization:"Bearer "+token,"Content-Length":"0","X-Goog-Upload-Command":"query"}});
                  if(check.ok) {
                    const received=Number(check.headers.get("X-Goog-Upload-Size-Received")||uploadedBytes);
                    if(Number.isFinite(received)&&received>=uploadedBytes) uploadedBytes=received;
                    await env.DB.prepare("UPDATE resumable_uploads SET uploaded_bytes=? WHERE id=?").bind(uploadedBytes,row.id).run();
                  }
                }
              }
              response=json({uploadId:row.id,size:Number(row.file_size_bytes),uploadedBytes,status:row.status});
            }
          } else if(request.method==="POST" && suffix==="cancel") {
            const uploadId=url.searchParams.get("id")||"";
            await env.DB.prepare("UPDATE resumable_uploads SET status='cancelled' WHERE id=? AND user_id=? AND status='uploading'").bind(uploadId,userId).run();
            await env.DB.prepare("UPDATE upload_history SET upload_status='cancelled' WHERE id=? AND user_id=? AND upload_status='uploading'").bind(uploadId,userId).run();
            response=json({ok:true});
          } else response=json({error:"Unsupported Google Photos upload operation."},405);
        } catch(error) { response=json({error:error instanceof Error?error.message:"Google Photos upload failed."},500); }
      }
    } else if (request.method === "POST" && url.pathname === "/api/uploads/resumable/start") {
      const userId = await sessionUser(request, env);
      if (!userId) response = json({ error: "Unauthorized" }, 401);
      else {
        try {
          const input = await request.json() as { name?: string; mimeType?: string; size?: number; driveId?: string; parentId?: string };
          const name = String(input.name || "").trim().slice(0, 255);
          const size = Number(input.size || 0);
          const mimeType = String(input.mimeType || "application/octet-stream").slice(0, 200);
          if (!name || !Number.isSafeInteger(size) || size <= 0) response = json({ error: "A valid file name and size are required." }, 400);
          else {
            const { results: drives } = await env.DB.prepare("SELECT id,google_email,encrypted_access_token,encrypted_refresh_token,token_expiry,total_storage_bytes,used_storage_bytes FROM connected_drives WHERE user_id = ? AND connection_status = 'connected'")
              .bind(userId).all<{ id: string; google_email: string; encrypted_access_token: string | null; encrypted_refresh_token: string; token_expiry: string | null; total_storage_bytes: number | null; used_storage_bytes: number | null }>();
            const target = drives.filter(d => !input.driveId || d.id === input.driveId)
              .map(d => ({ ...d, free: d.total_storage_bytes == null ? Number.POSITIVE_INFINITY : Math.max(0, Number(d.total_storage_bytes) - Number(d.used_storage_bytes || 0)) }))
              .filter(d => d.free >= size).sort((a,b) => b.free-a.free)[0];
            if (!target) response = json({ error: "No connected Google Drive has enough available space for this file." }, 409);
            else {
              const token = await accessTokenForDrive(env, target);
              const metadata: Record<string, unknown> = { name, mimeType };
              if (input.parentId) metadata.parents = [String(input.parentId)];
              const init = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,modifiedTime,webViewLink,parents", {
                method: "POST",
                headers: { authorization: "Bearer " + token, "content-type": "application/json; charset=UTF-8", "x-upload-content-type": mimeType, "x-upload-content-length": String(size) },
                body: JSON.stringify(metadata)
              });
              const sessionUri = init.headers.get("Location");
              if (!init.ok || !sessionUri) {
                const detail = await init.text();
                response = json({ error: "Google could not start a resumable upload.", detail: detail.slice(0, 500) }, 502);
              } else {
                const id = crypto.randomUUID();
                const encryptedUri = await encryptToken(sessionUri, env.TOKEN_ENCRYPTION_KEY);
                await env.DB.prepare("INSERT INTO resumable_uploads (id,user_id,drive_id,encrypted_session_uri,file_name,mime_type,file_size_bytes,uploaded_bytes,status,expires_at) VALUES (?,?,?,?,?,?,?,0,'uploading',?)")
                  .bind(id,userId,target.id,encryptedUri,name,mimeType,size,Math.floor(Date.now()/1000)+7*24*60*60).run();
                await env.DB.prepare("INSERT INTO upload_history (id,user_id,drive_id,file_name,file_size_bytes,upload_status) VALUES (?,?,?, ?,?,'uploading')")
                  .bind(id,userId,target.id,name,size).run();
                response = json({ uploadId: id, chunkSize: 8 * 1024 * 1024, uploadedTo: target.google_email, size });
              }
            }
          }
        } catch (error) { response = json({ error: error instanceof Error ? error.message : "Unable to start upload" }, 500); }
      }
    } else if (request.method === "POST" && url.pathname === "/api/uploads/resumable/chunk") {
      const userId = await sessionUser(request, env);
      const uploadId = request.headers.get("x-upload-id") || "";
      const contentRange = request.headers.get("content-range") || "";
      if (!userId) response = json({ error: "Unauthorized" }, 401);
      else {
        try {
          const row = await env.DB.prepare("SELECT r.*,d.google_email,d.encrypted_access_token,d.encrypted_refresh_token,d.token_expiry FROM resumable_uploads r JOIN connected_drives d ON d.id=r.drive_id WHERE r.id=? AND r.user_id=? AND r.status='uploading' AND r.expires_at>?")
            .bind(uploadId,userId,Math.floor(Date.now()/1000)).first<{id:string;drive_id:string;encrypted_session_uri:string;file_name:string;mime_type:string;file_size_bytes:number;uploaded_bytes:number;google_email:string;encrypted_access_token:string|null;encrypted_refresh_token:string;token_expiry:string|null}>();
          if (!row) response = json({ error: "Upload session not found or expired." }, 404);
          else {
            const match = contentRange.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
            const body = await request.arrayBuffer();
            if (!match || Number(match[3]) !== Number(row.file_size_bytes) || Number(match[2]) - Number(match[1]) + 1 !== body.byteLength || body.byteLength > 8*1024*1024 || Number(match[1]) > Number(row.uploaded_bytes)) {
              response = json({ error: "Invalid chunk range or chunk size. Refresh the upload status and retry." }, 400);
            } else {
              const drive = { id: row.drive_id, encrypted_access_token: row.encrypted_access_token, encrypted_refresh_token: row.encrypted_refresh_token, token_expiry: row.token_expiry };
              const token = await accessTokenForDrive(env, drive);
              const sessionUri = await decryptToken(row.encrypted_session_uri, env.TOKEN_ENCRYPTION_KEY);
              const google = await fetch(sessionUri, { method: "PUT", headers: { authorization: "Bearer " + token, "content-range": contentRange }, body });
              if (google.status === 308) {
                const range = google.headers.get("Range") || "";
                const last = range.match(/bytes=0-(\d+)/);
                const nextOffset = last ? Number(last[1])+1 : 0;
                await env.DB.prepare("UPDATE resumable_uploads SET uploaded_bytes=? WHERE id=? AND user_id=?").bind(nextOffset,uploadId,userId).run();
                response = json({ complete: false, nextOffset, uploadedTo: row.google_email });
              } else if (google.ok) {
                const uploaded = await google.json() as {id?:string;name?:string;mimeType?:string;size?:string;modifiedTime?:string;webViewLink?:string;parents?:string[]};
                if (!uploaded.id) response = json({ error: "Google finished the upload but returned no file ID." }, 502);
                else {
                  await env.DB.prepare("UPDATE resumable_uploads SET uploaded_bytes=file_size_bytes,status='completed' WHERE id=? AND user_id=?").bind(uploadId,userId).run();
                  await env.DB.prepare("UPDATE upload_history SET google_file_id=?,upload_status='completed',completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND user_id=?").bind(uploaded.id,uploadId,userId).run();
                  const about = await fetch(DRIVE_ABOUT,{headers:{authorization:"Bearer "+token}});
                  if (about.ok) {
                    const info = await about.json() as {storageQuota?:{limit?:string;usage?:string}};
                    await env.DB.prepare("UPDATE connected_drives SET total_storage_bytes=?,used_storage_bytes=?,last_synced_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?")
                      .bind(info.storageQuota?.limit?Number(info.storageQuota.limit):null,info.storageQuota?.usage?Number(info.storageQuota.usage):0,row.drive_id).run();
                  }
                  response = json({ complete: true, nextOffset: Number(row.file_size_bytes), uploadedTo: row.google_email, file: {id:uploaded.id,name:uploaded.name||row.file_name,mimeType:uploaded.mimeType||row.mime_type,size:Number(uploaded.size||row.file_size_bytes),modifiedTime:uploaded.modifiedTime||"",webViewLink:uploaded.webViewLink||"",parents:uploaded.parents||[],driveId:row.drive_id,driveEmail:row.google_email} });
                }
              } else {
                const detail = await google.text();
                response = json({ error: "Google Drive rejected this upload chunk.", detail: detail.slice(0,500) }, 502);
              }
            }
          }
        } catch (error) { response = json({ error: error instanceof Error ? error.message : "Chunk upload failed" }, 500); }
      }
    } else if (request.method === "GET" && url.pathname === "/api/uploads/resumable/status") {
      const userId = await sessionUser(request, env);
      const uploadId = url.searchParams.get("id") || "";
      if (!userId) response = json({ error: "Unauthorized" }, 401);
      else {
        const row = await env.DB.prepare("SELECT id,file_size_bytes,uploaded_bytes,status,drive_id FROM resumable_uploads WHERE id=? AND user_id=?")
          .bind(uploadId,userId).first<{id:string;file_size_bytes:number;uploaded_bytes:number;status:string;drive_id:string}>();
        response = row ? json({uploadId:row.id,size:Number(row.file_size_bytes),uploadedBytes:Number(row.uploaded_bytes),status:row.status}) : json({error:"Upload session not found."},404);
      }
    } else if (request.method === "POST" && url.pathname === "/api/uploads/resumable/cancel") {
      const userId = await sessionUser(request, env);
      const uploadId = url.searchParams.get("id") || "";
      if (!userId) response = json({ error: "Unauthorized" }, 401);
      else {
        await env.DB.prepare("UPDATE resumable_uploads SET status='cancelled' WHERE id=? AND user_id=? AND status='uploading'").bind(uploadId,userId).run();
        await env.DB.prepare("UPDATE upload_history SET upload_status='cancelled' WHERE id=? AND user_id=? AND upload_status='uploading'").bind(uploadId,userId).run();
        response = json({ok:true});
      }
    } else if (request.method === "POST" && url.pathname === "/api/uploads") {
      const userId = await sessionUser(request, env);
      if (!userId) response = json({ error: "Unauthorized" }, 401);
      else {
        try {
          const form = await request.formData();
          const file = form.get("file");
          const requestedDriveId = String(form.get("driveId") || "");
          const parentId = String(form.get("parentId") || "");
          if (!(file instanceof File)) response = json({ error: "Choose a file to upload" }, 400);
          else if (file.size <= 0) response = json({ error: "The selected file is empty" }, 400);
          else if (file.size > 90 * 1024 * 1024) response = json({ error: "This first upload version supports files up to 90 MB. Larger video uploads need resumable chunk uploads, which we'll add next." }, 413);
          else {
            const { results: availableDrives } = await env.DB.prepare("SELECT id,google_email,encrypted_access_token,encrypted_refresh_token,token_expiry,total_storage_bytes,used_storage_bytes FROM connected_drives WHERE user_id = ? AND connection_status = 'connected'")
              .bind(userId).all<{ id: string; google_email: string; encrypted_access_token: string | null; encrypted_refresh_token: string; token_expiry: string | null; total_storage_bytes: number | null; used_storage_bytes: number | null }>();
            const candidates = availableDrives
              .filter(d => !requestedDriveId || d.id === requestedDriveId)
              .map(d => ({ ...d, free: d.total_storage_bytes == null ? Number.POSITIVE_INFINITY : Math.max(0, Number(d.total_storage_bytes) - Number(d.used_storage_bytes || 0)) }))
              .filter(d => d.free >= file.size)
              .sort((a, b) => b.free - a.free);
            if (!candidates.length) response = json({ error: requestedDriveId ? "That Google Drive does not have enough available storage." : "None of your connected Google Drives has enough available storage for this file." }, 409);
            else {
              const target = candidates[0];
              const token = await accessTokenForDrive(env, target);
              const metadata: Record<string, unknown> = { name: file.name };
              if (parentId) metadata.parents = [parentId];
              const uploadForm = new FormData();
              uploadForm.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json; charset=UTF-8" }));
              uploadForm.append("file", file, file.name);
              const googleResponse = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink,parents", {
                method: "POST",
                headers: { authorization: "Bearer " + token },
                body: uploadForm
              });
              const uploaded = await googleResponse.json() as { id?: string; name?: string; mimeType?: string; size?: string; modifiedTime?: string; webViewLink?: string; parents?: string[]; error?: { message?: string } };
              if (!googleResponse.ok || !uploaded.id) response = json({ error: uploaded.error?.message || "Google Drive upload failed" }, googleResponse.status === 413 ? 413 : 502);
              else {
                const aboutResponse = await fetch(DRIVE_ABOUT, { headers: { authorization: "Bearer " + token } });
                const about = await aboutResponse.json() as { storageQuota?: { limit?: string; usage?: string } };
                if (aboutResponse.ok) {
                  await env.DB.prepare("UPDATE connected_drives SET total_storage_bytes = ?, used_storage_bytes = ?, last_synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
                    .bind(about.storageQuota?.limit ? Number(about.storageQuota.limit) : null, about.storageQuota?.usage ? Number(about.storageQuota.usage) : 0, target.id).run();
                } else {
                  await env.DB.prepare("UPDATE connected_drives SET used_storage_bytes = COALESCE(used_storage_bytes,0) + ?, last_synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
                    .bind(file.size, target.id).run();
                }
                const historyId = crypto.randomUUID();
                await env.DB.prepare("INSERT INTO upload_history (id,user_id,drive_id,google_file_id,file_name,file_size_bytes,upload_status,completed_at) VALUES (?,?,?,?,?,?,'completed',strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
                  .bind(historyId,userId,target.id,uploaded.id,uploaded.name || file.name,Number(uploaded.size || file.size)).run();
                response = json({ ok: true, file: { id: uploaded.id, name: uploaded.name || file.name, mimeType: uploaded.mimeType || file.type || "application/octet-stream", size: Number(uploaded.size || file.size), modifiedTime: uploaded.modifiedTime || "", webViewLink: uploaded.webViewLink || "", parents: uploaded.parents || [], driveId: target.id, driveEmail: target.google_email }, uploadedTo: target.google_email });
              }
            }
          }
        } catch (error) {
          response = json({ error: error instanceof Error ? error.message : "Upload failed" }, 500);
        }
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
