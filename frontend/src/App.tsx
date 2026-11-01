import { useEffect, useMemo, useState } from 'react';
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
      </div>
    </main>
    {showConnect && <div className="modal-backdrop" onClick={() => setShowConnect(false)}><div className="modal" onClick={e => e.stopPropagation()}><button className="modal-close" onClick={() => setShowConnect(false)} aria-label="Close"><X size={18} /></button><div className="modal-symbol"><Cloud size={25} /></div><h2>Connect a Google Drive</h2><p>Authorize a Google account to view its storage and manage files from CloudMerge.</p><div className="permission-note"><ShieldCheck size={17} /><span><b>Secure Google authorization</b><small>You'll be redirected to Google's official sign-in and consent screen. No password is shared with CloudMerge.</small></span></div><button className="button-primary full" onClick={startGoogleConnect} disabled={connecting}>{connecting ? 'Redirecting to Google…' : 'Continue with Google ↗'}</button><small className="modal-footnote">You'll authorize your Google account securely through Google.</small></div></div>}
    {showUpload && <div className="modal-backdrop" onClick={() => setShowUpload(false)}><div className="modal" onClick={e => e.stopPropagation()}><button className="modal-close" onClick={() => setShowUpload(false)} aria-label="Close"><X size={18} /></button><div className="modal-symbol upload-symbol"><UploadCloud size={25} /></div><h2>Upload your files</h2><p>Connect at least one Google Drive before uploading. Files will be stored directly in your selected Drive.</p><div className="upload-placeholder"><ArrowUpFromLine size={22} /><b>Ready when your drives are connected</b><small>No files are uploaded to CloudMerge servers.</small></div><button className="button-primary full" onClick={() => { setShowUpload(false); setShowConnect(true); }}><Plus size={16} /> Connect a Google Drive</button></div></div>}
  </div>;
}
export default App;
