import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowUpFromLine, Bell, ChevronDown, CircleHelp, Cloud, File,
  FileImage, FileText, Film, Folder, HardDrive, Home, LayoutGrid, MoreHorizontal,
  Plus, Search, Settings, ShieldCheck, Star, Trash2, UploadCloud, X, Sun, Moon, Menu,
} from 'lucide-react';

const primary = [
  { label: 'Dashboard', icon: Home }, { label: 'All files', icon: LayoutGrid },
  { label: 'My folders', icon: Folder }, { label: 'Videos', icon: Film },
  { label: 'Images', icon: FileImage }, { label: 'Documents', icon: FileText },
  { label: 'Other files', icon: File },
];
const secondary = [
  { label: 'Recent files', icon: Activity }, { label: 'Starred', icon: Star },
  { label: 'Trash', icon: Trash2 }, { label: 'Connected drives', icon: HardDrive },
];

const API_BASE = 'https://cloudmerge-api.mr-sampath321.workers.dev';
type Drive = { id: string; google_email: string; display_name: string | null; picture_url: string | null; total_storage_bytes: number | null; used_storage_bytes: number | null; connection_status: string; last_synced_at: string | null };
type DriveResponse = { drives: Drive[] };
type DriveFile = { id: string; name: string; mimeType: string; size: number; modifiedTime: string; createdTime: string; webViewLink: string; thumbnailLink: string; parents: string[]; starred: boolean; driveId: string; driveEmail: string };
type FilesResponse = { files: DriveFile[]; drives: Array<{ driveId: string; driveEmail: string; nextPageToken: string | null; error?: string }> };
function formatBytes(value: number) { if (!Number.isFinite(value) || value < 0) return '0 B'; const units = ['B','KB','MB','GB','TB']; let n=value, i=0; while(n>=1024 && i<units.length-1){n/=1024;i++;} return n.toFixed(i>=3?2:1)+' '+units[i]; }

function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => (localStorage.getItem('cloudmerge-theme') as 'light' | 'dark') || 'light');
  const toggleTheme = () => setTheme(current => {
    const next = current === 'light' ? 'dark' : 'light';
    localStorage.setItem('cloudmerge-theme', next);
    return next;
  });
  const [active, setActive] = useState('Dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [showConnect, setShowConnect] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [query, setQuery] = useState('');
  const [drives, setDrives] = useState<Drive[]>([]);
  const [userEmail, setUserEmail] = useState('');
  const [loadingDrives, setLoadingDrives] = useState(true);
  const [apiError, setApiError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploadMessage, setUploadMessage] = useState('');
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadPaused, setUploadPaused] = useState(false);
  const uploadIdRef = useRef<string | null>(null);
  const pauseUploadRef = useRef(false);
  const cancelUploadRef = useRef(false);
  const uploadSelectedFile = async () => {
    if (!selectedFile || uploading) return;
    setUploading(true); setUploadError(''); setUploadMessage(''); pauseUploadRef.current = false; cancelUploadRef.current = false; setUploadPaused(false);
    try {
      let uploadId = uploadIdRef.current;
      let offset = 0;
      const chunkSize = 8 * 1024 * 1024;
      if (uploadId) {
        const sr = await fetch(API_BASE + '/api/uploads/resumable/status?id=' + encodeURIComponent(uploadId), { credentials: 'include' });
        if (!sr.ok) throw new Error('Upload session expired. Select the file again.');
        const st = await sr.json() as { uploadedBytes?: number; size?: number; status?: string };
        if (st.size !== selectedFile.size || st.status !== 'uploading') throw new Error('Upload session cannot be resumed. Select the file again.');
        offset = Number(st.uploadedBytes || 0);
      } else {
        const sr = await fetch(API_BASE + '/api/uploads/resumable/start', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: selectedFile.name, mimeType: selectedFile.type || 'application/octet-stream', size: selectedFile.size }) });
        const st = await sr.json() as { error?: string; uploadId?: string };
        if (!sr.ok || !st.uploadId) throw new Error(st.error || 'Could not start upload.');
        uploadId = st.uploadId; uploadIdRef.current = uploadId;
      }
      if (!uploadId) throw new Error('Could not create an upload session.');
      while (offset < selectedFile.size) {
        if (cancelUploadRef.current) return;
        if (pauseUploadRef.current) { setUploadPaused(true); setUploading(false); return; }
        const end = Math.min(offset + chunkSize, selectedFile.size) - 1;
        const chunk = selectedFile.slice(offset, end + 1);
        let sent = false; let lastError = 'Network error. Please retry.';
        for (let attempt = 0; attempt < 3 && !sent; attempt++) {
          try {
            const r = await fetch(API_BASE + '/api/uploads/resumable/chunk', { method: 'POST', credentials: 'include', headers: { 'X-Upload-Id': uploadId, 'Content-Range': 'bytes ' + offset + '-' + end + '/' + selectedFile.size, 'Content-Type': 'application/octet-stream' }, body: chunk });
            const d = await r.json() as { error?: string; complete?: boolean; nextOffset?: number; uploadedTo?: string; file?: DriveFile };
            if (!r.ok) throw new Error(d.error || 'Chunk upload failed.');
            offset = Number(d.nextOffset ?? end + 1); setUploadProgress(Math.min(100, Math.floor(offset / selectedFile.size * 100))); sent = true;
            if (d.complete) {
              setUploadMessage('Uploaded ' + (d.file?.name || selectedFile.name) + ' to ' + (d.uploadedTo || 'Google Drive') + '.');
              setUploadProgress(100); setSelectedFile(null); uploadIdRef.current = null; setUploading(false);
              await loadAccountData(); if (active === 'All files') await loadFiles(); return;
            }
          } catch (err) {
            lastError = err instanceof Error ? err.message : lastError;
            const status = await fetch(API_BASE + '/api/uploads/resumable/status?id=' + encodeURIComponent(uploadId), { credentials: 'include' });
            if (status.ok) { const st = await status.json() as { uploadedBytes?: number }; if (Number(st.uploadedBytes || 0) > offset) { offset = Number(st.uploadedBytes); sent = true; } }
            if (!sent && attempt < 2) await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
          }
        }
        if (cancelUploadRef.current) return;
        if (pauseUploadRef.current) { setUploadPaused(true); setUploading(false); return; }
        if (!sent) throw new Error(lastError + ' Completed chunks are retained; retry the upload.');
      }
      setUploading(false);
    } catch (err) { setUploadError(err instanceof Error ? err.message : 'Upload failed.'); setUploading(false); }
  };
  const pauseUpload = () => { pauseUploadRef.current = true; setUploadPaused(true); };
  const cancelUpload = async () => { cancelUploadRef.current = true; const id = uploadIdRef.current; if (id) await fetch(API_BASE + '/api/uploads/resumable/cancel?id=' + encodeURIComponent(id), { method: 'POST', credentials: 'include' }); uploadIdRef.current = null; setSelectedFile(null); setUploadProgress(0); setUploadPaused(false); setUploading(false); setUploadError(''); setUploadMessage(''); };

  const [files, setFiles] = useState<DriveFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState('');
  const [folderStack, setFolderStack] = useState<Array<{ id: string; name: string }>>([]);
  const currentFolderId = folderStack.length ? folderStack[folderStack.length - 1].id : '';
  const loadFiles = async () => {
    setLoadingFiles(true); setFilesError('');
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (currentFolderId) params.set('folderId', currentFolderId);
      const response = await fetch(API_BASE + '/api/files?' + params.toString(), { credentials: 'include' });
      if (response.status === 401) throw new Error('Your session expired. Reconnect your Google account and try again.');
      if (!response.ok) throw new Error('Could not load files from Google Drive.');
      const data = await response.json() as FilesResponse;
      setFiles(Array.isArray(data.files) ? data.files : []);
      const failed = (data.drives || []).filter(d => d.error);
      if (failed.length) setFilesError(failed.map(d => d.driveEmail + ': ' + d.error).join(' · '));
    } catch (error) {
      setFilesError(error instanceof Error ? error.message : 'Unable to load files.');
      setFiles([]);
    } finally { setLoadingFiles(false); }
  };
  useEffect(() => {
    if (active === 'All files') void loadFiles();
  }, [active, query, currentFolderId]);
  const totalStorage = useMemo(() => drives.reduce((sum, d) => sum + (Number(d.total_storage_bytes) || 0), 0), [drives]);
  const usedStorage = useMemo(() => drives.reduce((sum, d) => sum + (Number(d.used_storage_bytes) || 0), 0), [drives]);
  const availableStorage = Math.max(0, totalStorage - usedStorage);
  const usagePercent = totalStorage > 0 ? Math.min(100, usedStorage / totalStorage * 100) : 0;
  const loadAccountData = async () => {
    setLoadingDrives(true); setApiError('');
    try {
      const responses = await Promise.all([
        fetch(API_BASE + '/api/me', { credentials: 'include' }),
        fetch(API_BASE + '/api/drives', { credentials: 'include' })
      ]);
      if (responses.some(r => r.status === 401)) { setUserEmail(''); setDrives([]); setApiError('Your session could not be read. Please reconnect your Google account.'); return; }
      if (responses.some(r => !r.ok)) throw new Error('API request failed');
      const me = await responses[0].json() as { user?: { email?: string } };
      const data = await responses[1].json() as DriveResponse;
      setUserEmail(me.user?.email || '');
      setDrives(Array.isArray(data.drives) ? data.drives : []);
    } catch { setApiError('Unable to load your CloudMerge account. Please refresh and try again.'); }
    finally { setLoadingDrives(false); }
  };
  useEffect(() => { void loadAccountData(); }, []);
  const startGoogleConnect = () => {
    setConnecting(true);
    window.location.href = API_BASE + '/api/auth/google/start?intent=' + (userEmail ? 'link' : 'login');
  };
  const today = new Intl.DateTimeFormat('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  }).format(new Date()).toUpperCase();

  return <div className={`app-shell ${theme}-theme`}>
    {mobileNavOpen && <button className="mobile-nav-backdrop" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}
    <aside className={`sidebar ${mobileNavOpen ? 'mobile-open' : ''}`}>
      <div className="brand"><div className="brand-mark"><Cloud size={21} /></div><span>cloud<span className="brand-light">merge</span></span></div>
      <button className="workspace-switch"><div className="workspace-avatar">C</div><span><b>My workspace</b><small>Personal account</small></span><ChevronDown size={15} /></button>
      <button className="add-drive" onClick={startGoogleConnect}><Plus size={17} /> Add Google Drive</button>
      <div className="nav-label">WORKSPACE</div>
      <nav>{primary.map(item => <button key={item.label} className={active === item.label ? 'nav-item active' : 'nav-item'} onClick={() => { setActive(item.label); setMobileNavOpen(false); }}><item.icon size={17} />{item.label}</button>)}</nav>
      <div className="nav-label nav-label-spaced">LIBRARY</div>
      <nav>{secondary.map(item => <button key={item.label} className={active === item.label ? 'nav-item active' : 'nav-item'} onClick={() => setActive(item.label)}><item.icon size={17} />{item.label}</button>)}</nav>
      <div className="sidebar-bottom">
        <button className="nav-item" onClick={() => { setActive('Settings'); setMobileNavOpen(false); }}><Settings size={17} />Settings</button>
        <div className="help-card"><div className="help-icon"><CircleHelp size={17} /></div><b>Need a hand?</b><p>Learn how CloudMerge works.</p><button onClick={() => setActive('Help center')}>Visit help center ↗</button></div>
        <div className="profile-row"><div className="profile-avatar">{userEmail ? userEmail.slice(0,1).toUpperCase() : 'U'}</div><span><b>{userEmail || 'Your account'}</b><small>Free workspace</small></span><MoreHorizontal size={18} /></div>
      </div>
    </aside>
    <main className="main-area">
      <header className="topbar">
        <button className="mobile-menu-button" aria-label="Open navigation" onClick={() => setMobileNavOpen(true)}><Menu size={20} /></button>
        <div className="breadcrumb">Workspace <span>/</span> <b>{active}</b></div>
        <div className="top-actions"><div className="search-wrap"><Search size={16} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search files and folders" /></div><button className="icon-button theme-toggle" onClick={toggleTheme} aria-label="Toggle dark and light mode" title="Toggle dark and light mode">{theme === "light" ? <Moon size={18} /> : <Sun size={18} />}</button><button className="icon-button" aria-label="Notifications"><Bell size={18} /></button><div className="top-avatar">U</div></div>
      </header>
      <div className="content">
        <div className="page-heading"><div><div className="eyebrow">{today}</div><h1>Good morning <span className="wave">✦</span></h1><p className="subheading">Your files, all in one place.</p></div><div className="heading-actions"><button className="button-secondary" onClick={startGoogleConnect}><Plus size={16} /> Add Google Drive</button><button className="button-primary" onClick={() => setShowUpload(true)}><ArrowUpFromLine size={16} /> Upload files</button></div></div>
        {active === 'All files' && <section className="file-browser">
          <div className="file-browser-heading"><div><h2>All files</h2><p>Files and folders from all connected Google Drives.</p></div><button className="button-secondary" onClick={() => void loadFiles()} disabled={loadingFiles}>{loadingFiles ? 'Refreshing…' : '↻ Refresh'}</button></div>
          <div className="file-breadcrumb"><button onClick={() => setFolderStack([])}>All files</button>{folderStack.map((folder, index) => <span key={folder.id}> / <button onClick={() => setFolderStack(folderStack.slice(0, index + 1))}>{folder.name}</button></span>)}</div>
          {filesError && <p className="api-error" role="alert">{filesError}</p>}
          {loadingFiles ? <div className="file-empty-state">Loading files from your connected drives…</div> : files.length === 0 ? <div className="file-empty-state"><Folder size={27}/><b>No files found</b><span>There are no files in this location, or your search returned no matches.</span></div> :
          <div className="file-table-wrap"><table className="file-table"><thead><tr><th>Name</th><th>Google account</th><th>Modified</th><th>Size</th><th></th></tr></thead><tbody>{files.map(file => {
            const isFolder = file.mimeType === 'application/vnd.google-apps.folder';
            const Icon = isFolder ? Folder : file.mimeType.startsWith('video/') ? Film : file.mimeType.startsWith('image/') ? FileImage : file.mimeType.includes('pdf') || file.mimeType.includes('document') || file.mimeType.includes('spreadsheet') ? FileText : File;
            return <tr key={file.driveId + ':' + file.id}><td><div className="file-name-cell"><Icon size={18}/>{isFolder ? <button className="file-name-button" onClick={() => setFolderStack([...folderStack, { id: file.id, name: file.name }])}>{file.name}</button> : <a className="file-name-link" href={file.webViewLink || '#'} target="_blank" rel="noreferrer">{file.name}</a>}</div></td><td><span className="file-owner">{file.driveEmail}</span></td><td>{file.modifiedTime ? new Date(file.modifiedTime).toLocaleDateString() : '—'}</td><td>{isFolder ? '—' : formatBytes(file.size)}</td><td>{file.starred ? <Star size={15} fill="currentColor"/> : null}</td></tr>;
          })}</tbody></table></div>}
          <div className="file-browser-footnote">Showing up to 100 files per connected Drive. Files remain stored in their original Google accounts.</div>
        </section>}
        {active !== 'All files' && <>
        <section className="storage-panel">
          <div className="storage-main"><div className="section-kicker"><span className="status-dot" /> STORAGE OVERVIEW</div><div className="storage-number">{loadingDrives ? '…' : formatBytes(totalStorage)} <span>total</span></div><p className="muted">{drives.length ? formatBytes(usedStorage) + ' used · ' + formatBytes(availableStorage) + ' available across your connected accounts.' : 'Connect a Google Drive to see your combined storage.'}</p><div className="storage-bar"><span style={{ width: usagePercent + '%' }} /></div><div className="storage-legend"><span><i className="legend-used" /> Used <b>{loadingDrives ? '…' : formatBytes(usedStorage)}</b></span><span><i className="legend-free" /> Available <b>{loadingDrives ? '…' : formatBytes(availableStorage)}</b></span><span className="legend-right">Live account data</span></div></div>
          <div className="storage-divider" /><div className="storage-stats">
            <div className="stat-row"><div className="stat-icon blue"><HardDrive size={17} /></div><div><small>Connected drives</small><b>{loadingDrives ? '…' : drives.length} <em>accounts</em></b></div></div>
            <div className="stat-row"><div className="stat-icon violet"><File size={17} /></div><div><small>Total files</small><b>0 <em>files</em></b></div></div>
            <div className="stat-row"><div className="stat-icon green"><Folder size={17} /></div><div><small>Total folders</small><b>0 <em>folders</em></b></div></div>
          </div>
        </section>
        <div className="section-header"><div><h2>Connected drives</h2><p>Manage all your Google accounts from one place.</p></div><button className="text-button" onClick={() => setActive('Connected drives')}>View all →</button></div>
        {drives.length > 0 ? <section className="connected-drive-list">{drives.map(drive => <article className="connected-drive-card" key={drive.id}><div className="connected-drive-avatar">{drive.picture_url ? <img src={drive.picture_url} alt="" /> : <HardDrive size={20} />}</div><div className="connected-drive-info"><b>{drive.display_name || drive.google_email}</b><small>{drive.google_email}</small><div className="drive-mini-bar"><span style={{ width: (drive.total_storage_bytes ? Math.min(100, Number(drive.used_storage_bytes || 0) / Number(drive.total_storage_bytes) * 100) : 0) + '%' }} /></div><small>{formatBytes(Number(drive.used_storage_bytes || 0))} used of {formatBytes(Number(drive.total_storage_bytes || 0))}</small></div><span className="drive-connected-status">Connected</span></article>)}</section> : <section className="empty-drives"><div className="empty-illustration"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="drive-stack"><div className="drive-top"><Cloud size={25} /></div><div className="drive-base" /></div><div className="plus-bubble"><Plus size={15} /></div></div><h3>Your cloud starts here</h3><p>Connect your first Google Drive account to bring your storage together. You can add more accounts anytime.</p><button className="button-primary" onClick={() => setShowConnect(true)}><Plus size={16} /> Connect Google Drive</button><div className="secure-note"><ShieldCheck size={14} /> Your files stay in your Google Drive accounts</div></section>}
        {apiError && <p className="api-error" role="alert">{apiError} <button onClick={() => void loadAccountData()}>Retry</button></p>}
        <div className="section-header files-heading"><div><h2>Quick access</h2><p>Pick up where you left off.</p></div></div>
        <section className="quick-grid">
          <div className="quick-card"><div className="quick-icon video"><Film size={19} /></div><div><b>Videos</b><small>0 files</small></div><span>→</span></div>
          <div className="quick-card"><div className="quick-icon image"><FileImage size={19} /></div><div><b>Images</b><small>0 files</small></div><span>→</span></div>
          <div className="quick-card"><div className="quick-icon docs"><FileText size={19} /></div><div><b>Documents</b><small>0 files</small></div><span>→</span></div>
          <div className="quick-card"><div className="quick-icon starred"><Star size={19} /></div><div><b>Starred</b><small>0 files</small></div><span>→</span></div>
        </section>
        <footer>CloudMerge <span>·</span> One dashboard. Multiple drives. <span className="footer-right">Storage data appears after connecting an account.</span></footer>
        </>}
      </div>
    </main>
    {showConnect && <div className="modal-backdrop" onClick={() => setShowConnect(false)}><div className="modal" onClick={e => e.stopPropagation()}><button className="modal-close" onClick={() => setShowConnect(false)} aria-label="Close"><X size={18} /></button><div className="modal-symbol"><Cloud size={25} /></div><h2>Connect a Google Drive</h2><p>Authorize a Google account to view its storage and manage files from CloudMerge.</p><div className="permission-note"><ShieldCheck size={17} /><span><b>Secure Google authorization</b><small>You'll be redirected to Google's official sign-in and consent screen. No password is shared with CloudMerge.</small></span></div><button className="button-primary full" onClick={startGoogleConnect} disabled={connecting}>{connecting ? 'Redirecting to Google…' : 'Continue with Google ↗'}</button><small className="modal-footnote">You'll authorize your Google account securely through Google.</small></div></div>}
    {showUpload && <div className="modal-backdrop" onClick={() => !uploading && setShowUpload(false)}><div className="modal" onClick={e => e.stopPropagation()}><button className="modal-close" onClick={() => !uploading && setShowUpload(false)} aria-label="Close"><X size={18} /></button><div className="modal-symbol upload-symbol"><UploadCloud size={25} /></div><h2>Upload your files</h2><p>CloudMerge will choose the connected Google Drive with the most available space that can fit your file.</p><label className="upload-picker"><UploadCloud size={22}/><b>{selectedFile ? selectedFile.name : 'Choose a file from your device'}</b><small>{selectedFile ? formatBytes(selectedFile.size) : 'Large files supported · Uploaded in 8 MB chunks'}</small><input type="file" onChange={e => { setSelectedFile(e.target.files?.[0] || null); uploadIdRef.current = null; setUploadProgress(0); setUploadPaused(false); setUploadError(''); setUploadMessage(''); }} disabled={uploading}/></label>{(uploading || uploadPaused || uploadProgress > 0) && <div className="large-upload-progress"><div className="large-upload-progress-label"><b>{uploadPaused ? 'Upload paused' : 'Uploading in chunks'}</b><span>{uploadProgress}%</span></div><div className="large-upload-progress-track"><span style={{width: uploadProgress + '%'}}/></div><div className="large-upload-progress-actions">{uploading ? <button className="button-secondary" onClick={pauseUpload}>Pause</button> : uploadPaused ? <button className="button-secondary" onClick={() => void uploadSelectedFile()}>Resume</button> : null}<button className="text-button" onClick={() => void cancelUpload()}>Cancel upload</button></div></div>}{uploadError && <p className="api-error" role="alert">{uploadError}</p>}{uploadMessage && <p className="upload-success" role="status">{uploadMessage}</p>}<div className="upload-destination-note"><ShieldCheck size={15}/> Your file is sent to Google Drive, not stored in CloudMerge.</div><button className="button-primary full" onClick={() => void uploadSelectedFile()} disabled={!selectedFile || uploading || uploadPaused || drives.length === 0}>{uploading ? 'Uploading to Google Drive…' : uploadPaused ? 'Resume upload above' : 'Upload to best available Drive'}</button>{drives.length === 0 && <small className="modal-footnote">Connect a Google Drive before uploading.</small>}</div></div>}
  </div>;
}
export default App;
