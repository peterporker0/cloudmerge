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
type LocalUpload = { id: string; file: File; uploadId: string | null; uploadedBytes: number; createdAt: number; status: 'queued'|'uploading'|'paused'|'failed'|'completed'|'cancelled'; error?: string };
function openUploadDB(): Promise<IDBDatabase> {
  return new Promise((resolve,reject) => {
    const request = indexedDB.open('cloudmerge-upload-queue',1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains('uploads')) request.result.createObjectStore('uploads',{keyPath:'id'}); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open browser upload storage.'));
  });
}
async function saveLocalUpload(item: LocalUpload) {
  const db=await openUploadDB();
  await new Promise<void>((resolve,reject)=>{const tx=db.transaction('uploads','readwrite');tx.objectStore('uploads').put(item);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});
  db.close();
}
async function getLocalUploads(): Promise<LocalUpload[]> {
  const db=await openUploadDB();
  const rows=await new Promise<LocalUpload[]>((resolve,reject)=>{const tx=db.transaction('uploads','readonly');const req=tx.objectStore('uploads').getAll();req.onsuccess=()=>resolve(req.result as LocalUpload[]);req.onerror=()=>reject(req.error);});
  db.close(); return rows.sort((a,b)=>a.createdAt-b.createdAt);
}
async function removeLocalUpload(id:string) {
  const db=await openUploadDB();
  await new Promise<void>((resolve,reject)=>{const tx=db.transaction('uploads','readwrite');tx.objectStore('uploads').delete(id);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});
  db.close();
}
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
  const [disconnectingDrive, setDisconnectingDrive] = useState<string | null>(null);
  const [uploadQueue, setUploadQueue] = useState<LocalUpload[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploadMessage, setUploadMessage] = useState('');
  const [uploadPaused, setUploadPaused] = useState(false);
  const pauseUploadRef = useRef(false);
  const cancelUploadRef = useRef<string | null>(null);
  const [restoringUploads, setRestoringUploads] = useState(true);
  useEffect(() => {
    void getLocalUploads().then(rows => setUploadQueue(rows.map(row => ({...row,status:row.status==='uploading'?'paused':row.status})).filter(row => row.status !== 'completed' && row.status !== 'cancelled')))
      .catch(() => setUploadError('Browser storage could not restore previous uploads.'))
      .finally(() => setRestoringUploads(false));
  }, []);
  const addFilesToQueue = async (files: File[]) => {
    if (!files.length) return;
    setUploadError(''); setUploadMessage('');
    try {
      const additions: LocalUpload[] = files.map(file => ({id:crypto.randomUUID(),file,uploadId:null,uploadedBytes:0,createdAt:Date.now(),status:'queued'}));
      for (const item of additions) await saveLocalUpload(item);
      setUploadQueue(current => [...current,...additions]);
    } catch {
      setUploadError('Could not save these files for persistent resume. Check available browser storage and try fewer or smaller files.');
    }
  };
  const updateQueueItem = (id:string, patch:Partial<LocalUpload>) => setUploadQueue(current => current.map(item => item.id===id?{...item,...patch}:item));
  const uploadOne = async (item:LocalUpload) => {
    let uploadId=item.uploadId;
    let offset=item.uploadedBytes || 0;
    if(uploadId) {
      const sr=await fetch(API_BASE+'/api/uploads/resumable/status?id='+encodeURIComponent(uploadId),{credentials:'include'});
      if(!sr.ok) throw new Error('The saved Google upload session expired. Remove this item and add the file again.');
      const st=await sr.json() as {uploadedBytes?:number;size?:number;status?:string};
      if(st.size!==item.file.size || st.status!=='uploading') throw new Error('This upload session is no longer resumable. Add the file again.');
      offset=Number(st.uploadedBytes||0);
    } else {
      const sr=await fetch(API_BASE+'/api/uploads/resumable/start',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:item.file.name,mimeType:item.file.type||'application/octet-stream',size:item.file.size})});
      const st=await sr.json() as {error?:string;uploadId?:string};
      if(!sr.ok||!st.uploadId) throw new Error(st.error||'Could not start upload.');
      uploadId=st.uploadId;
      item={...item,uploadId,uploadedBytes:0,status:'uploading'};
      await saveLocalUpload(item); updateQueueItem(item.id,{uploadId,status:'uploading'});
    }
    if(!uploadId) throw new Error('Could not create an upload session.');
    const chunkSize=8*1024*1024;
    while(offset<item.file.size) {
      if(cancelUploadRef.current===item.id) return 'cancelled' as const;
      if(pauseUploadRef.current) { await saveLocalUpload({...item,uploadId,uploadedBytes:offset,status:'paused'}); return 'paused' as const; }
      const end=Math.min(offset+chunkSize,item.file.size)-1;
      const chunk=item.file.slice(offset,end+1);
      let sent=false; let lastError='Network error. Please retry.';
      for(let attempt=0;attempt<3&&!sent;attempt++) {
        try {
          const r=await fetch(API_BASE+'/api/uploads/resumable/chunk',{method:'POST',credentials:'include',headers:{'X-Upload-Id':uploadId,'Content-Range':'bytes '+offset+'-'+end+'/'+item.file.size,'Content-Type':'application/octet-stream'},body:chunk});
          const d=await r.json() as {error?:string;complete?:boolean;nextOffset?:number;uploadedTo?:string};
          if(!r.ok) throw new Error(d.error||'Chunk upload failed.');
          offset=Number(d.nextOffset??end+1);
          item={...item,uploadId,uploadedBytes:offset,status:'uploading'};
          await saveLocalUpload(item); updateQueueItem(item.id,{uploadedBytes:offset,status:'uploading'});
          sent=true;
          if(d.complete) { await removeLocalUpload(item.id); setUploadMessage('Uploaded '+item.file.name+' to '+(d.uploadedTo||'Google Drive')+'.'); return 'completed' as const; }
        } catch(err) {
          lastError=err instanceof Error?err.message:lastError;
          try {
            const status=await fetch(API_BASE+'/api/uploads/resumable/status?id='+encodeURIComponent(uploadId),{credentials:'include'});
            if(status.ok){const st=await status.json() as {uploadedBytes?:number};if(Number(st.uploadedBytes||0)>offset){offset=Number(st.uploadedBytes);item={...item,uploadId,uploadedBytes:offset,status:'uploading'};await saveLocalUpload(item);updateQueueItem(item.id,{uploadedBytes:offset});sent=true;}}
          } catch {}
          if(!sent&&attempt<2) await new Promise(resolve=>setTimeout(resolve,700*(attempt+1)));
        }
      }
      if(cancelUploadRef.current===item.id) return 'cancelled' as const;
      if(pauseUploadRef.current) { await saveLocalUpload({...item,uploadId,uploadedBytes:offset,status:'paused'}); return 'paused' as const; }
      if(!sent) throw new Error(lastError+' Progress is saved; retry to resume.');
    }
    return 'completed' as const;
  };
  const runUploadQueue = async () => {
    if(uploading) return;
    setUploading(true); setUploadPaused(false); setUploadError(''); pauseUploadRef.current=false; cancelUploadRef.current=null;
    try {
      const pending=await getLocalUploads();
      for(const item of pending) {
        if(pauseUploadRef.current) break;
        updateQueueItem(item.id,{status:'uploading',error:undefined});
        try {
          const result=await uploadOne({...item,status:'uploading'});
          if(result==='completed') updateQueueItem(item.id,{status:'completed',uploadedBytes:item.file.size});
          else if(result==='paused') {updateQueueItem(item.id,{status:'paused'});break;}
          else {updateQueueItem(item.id,{status:'cancelled'});}
        } catch(err) {
          const message=err instanceof Error?err.message:'Upload failed.';
          const saved=(await getLocalUploads()).find(row=>row.id===item.id);
          if(saved) await saveLocalUpload({...saved,status:'failed',error:message});
          updateQueueItem(item.id,{status:'failed',error:message});
          setUploadError(item.file.name+': '+message);
        }
      }
      await loadAccountData();
      if(active==='All files') await loadFiles();
    } finally {setUploading(false);setUploadPaused(pauseUploadRef.current);}
  };
  const pauseUpload = () => {pauseUploadRef.current=true;setUploadPaused(true);};
  const cancelUpload = async (id:string) => {
    const item=uploadQueue.find(row=>row.id===id);
    if(!item)return;
    cancelUploadRef.current=id;
    if(item.uploadId) await fetch(API_BASE+'/api/uploads/resumable/cancel?id='+encodeURIComponent(item.uploadId),{method:'POST',credentials:'include'});
    await removeLocalUpload(id);
    updateQueueItem(id,{status:'cancelled'});
  };
  const removeFinishedUpload = async (id:string) => {await removeLocalUpload(id).catch(()=>{});setUploadQueue(current=>current.filter(item=>item.id!==id));};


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
  const disconnectDrive = async (drive: Drive) => {
    if (!window.confirm('Remove '+drive.google_email+' from CloudMerge? Its files will remain in Google Drive, but this account will no longer be available here.')) return;
    setDisconnectingDrive(drive.id); setApiError('');
    try {
      const response=await fetch(API_BASE+'/api/drives/disconnect',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({driveId:drive.id})});
      const data=await response.json() as {error?:string};
      if(!response.ok) throw new Error(data.error||'Could not disconnect this Google account.');
      await loadAccountData();
      if(active==='All files') await loadFiles();
    } catch(error) { setApiError(error instanceof Error?error.message:'Unable to disconnect Google account.'); }
    finally {setDisconnectingDrive(null);}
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
        {drives.length > 0 ? <section className="connected-drive-list">{drives.map(drive => <article className="connected-drive-card" key={drive.id}><div className="connected-drive-avatar">{drive.picture_url ? <img src={drive.picture_url} alt="" /> : <HardDrive size={20} />}</div><div className="connected-drive-info"><b>{drive.display_name || drive.google_email}</b><small>{drive.google_email}</small><div className="drive-mini-bar"><span style={{ width: (drive.total_storage_bytes ? Math.min(100, Number(drive.used_storage_bytes || 0) / Number(drive.total_storage_bytes) * 100) : 0) + '%' }} /></div><small>{formatBytes(Number(drive.used_storage_bytes || 0))} used of {formatBytes(Number(drive.total_storage_bytes || 0))}</small></div><div className="drive-card-actions"><span className="drive-connected-status">Connected</span><button className="drive-remove-button" onClick={()=>void disconnectDrive(drive)} disabled={disconnectingDrive===drive.id}>{disconnectingDrive===drive.id?'Removing…':'Remove account'}</button></div></article>)}</section> : <section className="empty-drives"><div className="empty-illustration"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="drive-stack"><div className="drive-top"><Cloud size={25} /></div><div className="drive-base" /></div><div className="plus-bubble"><Plus size={15} /></div></div><h3>Your cloud starts here</h3><p>Connect your first Google Drive account to bring your storage together. You can add more accounts anytime.</p><button className="button-primary" onClick={() => setShowConnect(true)}><Plus size={16} /> Connect Google Drive</button><div className="secure-note"><ShieldCheck size={14} /> Your files stay in your Google Drive accounts</div></section>}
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
    {showUpload && <div className="modal-backdrop" onClick={e => e.target===e.currentTarget && !uploading && setShowUpload(false)}><div className="modal bulk-upload-modal" onClick={e => e.stopPropagation()}><button className="modal-close" onClick={() => !uploading && setShowUpload(false)} aria-label="Close"><X size={18}/></button><div className="modal-symbol upload-symbol"><UploadCloud size={25}/></div><h2>Upload your files</h2><p>Select multiple files. CloudMerge uploads them one at a time and saves progress in this browser so you can resume later.</p><label className="upload-picker"><UploadCloud size={22}/><b>Choose multiple files from your device</b><small>Large videos supported · 8 MB chunks · Persistent resume</small><input type="file" multiple onChange={e=>{void addFilesToQueue(Array.from(e.target.files||[]));e.currentTarget.value='';}} disabled={uploading}/></label>{restoringUploads&&<p className="muted">Restoring saved uploads…</p>}{uploadQueue.length>0&&<div className="bulk-upload-queue"><div className="bulk-queue-heading"><b>Upload queue</b><span>{uploadQueue.filter(x=>x.status==='completed').length} / {uploadQueue.length} completed</span></div>{uploadQueue.map(item=><div className="bulk-queue-item" key={item.id}><div className="bulk-queue-file"><b title={item.file.name}>{item.file.name}</b><small>{formatBytes(item.file.size)} · {item.status==='completed'?'Completed':item.status==='uploading'?'Uploading':item.status==='paused'?'Paused':item.status==='failed'?'Needs retry':item.status==='cancelled'?'Cancelled':'Queued'}</small></div><div className="bulk-queue-progress"><span style={{width:(item.status==='completed'?100:Math.min(100,item.uploadedBytes/item.file.size*100))+'%'}}/></div><div className="bulk-queue-actions">{item.status==='failed'&&<button className="text-button" onClick={()=>{void saveLocalUpload({...item,status:'queued',error:undefined}).then(()=>{updateQueueItem(item.id,{status:'queued',error:undefined});void runUploadQueue();});}}>Retry</button>}{item.status!=='completed'&&item.status!=='cancelled'&&<button className="text-button" onClick={()=>void cancelUpload(item.id)}>Remove</button>}{(item.status==='completed'||item.status==='cancelled')&&<button className="text-button" onClick={()=>void removeFinishedUpload(item.id)}>Dismiss</button>}</div></div>)}</div>}{uploadError&&<p className="api-error" role="alert">{uploadError}</p>}{uploadMessage&&<p className="upload-success" role="status">{uploadMessage}</p>}<div className="upload-destination-note"><ShieldCheck size={15}/> Files upload directly to your Google Drives. Resume data is stored in this browser.</div>{uploading?<button className="button-secondary full" onClick={pauseUpload}>Pause queue</button>:<button className="button-primary full" onClick={()=>void runUploadQueue()} disabled={uploadQueue.every(x=>x.status==='completed'||x.status==='cancelled')||drives.length===0}>{uploadPaused?'Resume upload queue':'Upload queue'}</button>}{drives.length===0&&<small className="modal-footnote">Connect a Google Drive before uploading.</small>}</div></div>}
  </div>;
}
export default App;
