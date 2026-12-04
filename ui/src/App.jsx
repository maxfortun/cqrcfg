import { useState, useEffect, useCallback, useMemo } from 'react';
import './App.css';
import { ConfigBrowser } from './components/ConfigBrowser';
import { ConfigEditor } from './components/ConfigEditor';
import { TokenInput } from './components/TokenInput';
import { ThemeToggle } from './components/ThemeToggle';
import { ConfirmDialog, Toast } from './components/Modal';
import { api, isProxyAuthMode, ConflictError } from './api';

// Runtime config
const envName = window.__CQRCFG_ENV__ || '';
const nameClaim = window.__CQRCFG_NAME_CLAIM__ || 'sub';
const usernameClaim = window.__CQRCFG_USERNAME_CLAIM__ || 'sub';
const aclClaim = window.__CQRCFG_ACL_CLAIM__ || 'cqrcfg_acl';
const aclCacheTtl = (window.__CQRCFG_ACL_CACHE_TTL__ || 300) * 1000;
const navBgColor = window.__CQRCFG_NAV_BG_COLOR__ || 'seagreen';
const navTextColor = window.__CQRCFG_NAV_TEXT_COLOR__ || 'white';

// Cache for permissions fetched from URLs
const aclUrlCache = new Map();

// Parse JWT payload (without verification - server does that)
function parseJwtPayload(token) {
  if (!token) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(atob(parts[1]));
    return payload;
  } catch {
    return null;
  }
}

// Check if user has write permission for a given path
function hasWritePermission(permissions, path) {
  if (!permissions || !Array.isArray(permissions)) return false;

  for (const perm of permissions) {
    // Check if permission path is a prefix of the requested path (boundary-safe)
    if (path === perm.path || path.startsWith(perm.path + '/')) {
      if (Array.isArray(perm.allow) && perm.allow.includes('write')) {
        return true;
      }
    }
  }
  return false;
}

function App() {
  const [token, setToken] = useState(() => {
    // In proxy auth mode, start with empty token (will be fetched or assumed present)
    if (isProxyAuthMode) return '__PROXY_AUTH__';
    return localStorage.getItem('cqrcfg_token') || '';
  });
  const [currentPath, setCurrentPath] = useState('/config');
  const [paths, setPaths] = useState([]);
  const [selectedPath, setSelectedPath] = useState(null);
  const [configData, setConfigData] = useState(null);
  const [newConfig, setNewConfig] = useState(null); // { templatePath } while an unsaved, template-filled config is open
  const [revision, setRevision] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [remoteChange, setRemoteChange] = useState(null);
  const [dirty, setDirty] = useState(false); // editor has unsaved changes
  const [dialog, setDialog] = useState(null); // confirm dialog being shown
  const [toast, setToast] = useState(null); // { message, kind }
  // Sidebar width, draggable via the divider and remembered between visits
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(localStorage.getItem('cqrcfg_sidebar_width'));
    return Number.isFinite(saved) && saved >= 200 && saved <= 800 ? saved : 300;
  });
  const [highlightKeys, setHighlightKeys] = useState([]); // properties found by the active property search

  // Auto-dismiss toasts
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  // Warn before the tab is closed or reloaded with unsaved changes
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  // Run an action that would discard the open editor's changes, asking first if there are any
  const guardUnsaved = (action) => {
    if (!dirty) {
      action();
      return;
    }
    setDialog({
      title: 'Discard unsaved changes?',
      message: 'You have unsaved changes to this configuration. They will be lost if you continue.',
      confirmLabel: 'Discard changes',
      danger: true,
      onConfirm: () => {
        setDialog(null);
        setDirty(false);
        action();
      },
    });
  };

  // Proxy auth claims (fetched from /whoami endpoint)
  const [proxyClaims, setProxyClaims] = useState(null);

  useEffect(() => {
    if (!isProxyAuthMode) return;
    api.fetchWhoami().then(claims => { if (claims) setProxyClaims(claims); });
  }, []);

  // Parse JWT payload
  const jwtPayload = useMemo(() => {
    if (isProxyAuthMode) return proxyClaims;
    return parseJwtPayload(token);
  }, [token, proxyClaims]);

  // State for async-fetched permissions
  const [fetchedAcl, setFetchedPermissions] = useState(null);

  // Parse permissions from JWT - could be array, JSON string, or URL
  const rawAcl = useMemo(() => {
    if (isProxyAuthMode) {
      return [{ path: '/config', allow: ['read', 'write', 'list'] }];
    }
    let perms = jwtPayload?.[aclClaim] || [];
    if (typeof perms === 'string') {
      try {
        return JSON.parse(perms);
      } catch {
        // Return the string (URL) for async fetch
        return perms;
      }
    }
    return perms;
  }, [jwtPayload]);

  // Fetch permissions from URL if needed
  useEffect(() => {
    if (typeof rawAcl !== 'string') {
      setFetchedPermissions(null);
      return;
    }

    if (!rawAcl.startsWith('http://') && !rawAcl.startsWith('https://')) {
      setFetchedPermissions([]);
      return;
    }

    const url = rawAcl;
    const now = Date.now();
    const cached = aclUrlCache.get(url);

    if (cached && cached.expiry > now) {
      setFetchedPermissions(cached.permissions);
      return;
    }

    fetch(url)
      .then(res => res.ok ? res.json() : [])
      .then(perms => {
        aclUrlCache.set(url, { permissions: perms, expiry: now + aclCacheTtl });
        setFetchedPermissions(perms);
      })
      .catch(() => setFetchedPermissions(cached?.permissions || []));
  }, [rawAcl]);

  // Final permissions - use fetched if raw was a URL string
  const permissions = typeof rawAcl === 'string' ? (fetchedAcl || []) : rawAcl;

  // Get user display info from JWT claims
  const userInfo = useMemo(() => {
    if (!jwtPayload) return null;
    const name = jwtPayload[nameClaim] || jwtPayload.sub || '';
    const username = jwtPayload[usernameClaim] || jwtPayload.sub || '';
    return { name, username };
  }, [jwtPayload]);

  // Check write permission for current path context
  const canWriteCurrentPath = useMemo(() => {
    return hasWritePermission(permissions, currentPath);
  }, [permissions, currentPath]);

  // Check write permission for selected path
  const canWriteSelectedPath = useMemo(() => {
    if (!selectedPath) return false;
    return hasWritePermission(permissions, selectedPath);
  }, [permissions, selectedPath]);

  const handleTokenChange = (newToken) => {
    setToken(newToken);
    localStorage.setItem('cqrcfg_token', newToken);
    setError(null);
  };

  const loadPaths = useCallback(async (path) => {
    if (!token) return;

    setLoading(true);
    setError(null);

    try {
      const result = await api.listPaths(path, token);
      setPaths(result.keys || []);
      setCurrentPath(path);
    } catch (err) {
      setError(err.message);
      setPaths([]);
    } finally {
      setLoading(false);
    }
  }, [token]);

  const loadConfig = useCallback(async (path) => {
    if (!token) return;

    setLoading(true);
    setError(null);
    setRemoteChange(null);
    setNewConfig(null);

    try {
      const result = await api.getConfig(path, token);
      setConfigData(result.data);
      setRevision(result.revision);
      setSelectedPath(path);
    } catch (err) {
      setError(err.message);
      setConfigData(null);
      setRevision(null);
    } finally {
      setLoading(false);
    }
  }, [token]);

  const saveConfig = async (path, data) => {
    if (!token) return;

    setLoading(true);
    setError(null);

    try {
      const result = await api.putConfig(path, data, token, revision);
      setRevision(result.revision || null);
      setRemoteChange(null);
      await loadConfig(path);
      await loadPaths(currentPath);
      setToast({ message: `Saved ${path}`, kind: 'success' });
    } catch (err) {
      if (err instanceof ConflictError) {
        setError('Save failed: this configuration was modified by another user. Reload to see the latest version, or force save to overwrite.');
        setRemoteChange({
          path,
          revision: err.currentRevision,
          conflict: true,
        });
      } else {
        setError(err.message);
      }
    } finally {
      setLoading(false);
    }
  };

  const forceSaveConfig = async (path, data) => {
    if (!token) return;

    setLoading(true);
    setError(null);

    try {
      // Save without revision check (no rev query parameter)
      const result = await api.putConfig(path, data, token, null);
      setRevision(result.revision || null);
      setRemoteChange(null);
      await loadConfig(path);
      await loadPaths(currentPath);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  // After a bulk "search and replace": report, refresh the list, and refresh
  // the open config unless that would discard unsaved edits.
  const handleReplaceComplete = async ({ updated, skipped, failed }) => {
    const parts = [`Updated ${updated.length} ${updated.length === 1 ? 'entry' : 'entries'}`];
    if (skipped.length) parts.push(`${skipped.length} skipped`);
    if (failed.length) parts.push(`${failed.length} failed`);
    setToast({ message: parts.join(', '), kind: failed.length ? 'error' : 'success' });

    await loadPaths(currentPath);
    if (selectedPath && updated.includes(selectedPath)) {
      if (dirty) {
        setToast({ message: `${parts.join(', ')}. ${selectedPath} has unsaved edits and was not reloaded.`, kind: 'error' });
      } else {
        await loadConfig(selectedPath);
      }
    }
  };

  const clampSidebar = (w) => Math.min(800, Math.max(200, w));

  const startSidebarResize = (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    let latest = startWidth;
    document.body.classList.add('is-resizing');
    const onMove = (ev) => {
      latest = clampSidebar(startWidth + ev.clientX - startX);
      setSidebarWidth(latest);
    };
    const onUp = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.body.classList.remove('is-resizing');
      localStorage.setItem('cqrcfg_sidebar_width', String(latest));
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  };

  // Keyboard: arrows resize in 20px steps
  const onSidebarHandleKeyDown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = clampSidebar(sidebarWidth + (e.key === 'ArrowRight' ? 20 : -20));
    setSidebarWidth(next);
    localStorage.setItem('cqrcfg_sidebar_width', String(next));
  };

  const reloadConfig = async () => {
    if (selectedPath) {
      setRemoteChange(null);
      await loadConfig(selectedPath);
    }
  };

  const deleteConfig = (path) => {
    if (!token) return;
    setDialog({
      title: 'Delete configuration',
      message: `Delete the configuration at ${path}? This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: () => {
        setDialog(null);
        performDelete(path);
      },
    });
  };

  const performDelete = async (path) => {
    setLoading(true);
    setError(null);

    try {
      await api.deleteConfig(path, token);
      setSelectedPath(null);
      setConfigData(null);
      setNewConfig(null);
      setRevision(null);
      setRemoteChange(null);
      setDirty(false);
      await loadPaths(currentPath);
      setToast({ message: `Deleted ${path}`, kind: 'success' });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const promoteConfig = async (path) => {
    if (!token) return;

    setError(null);

    try {
      const result = await api.promoteConfig(path, token);
      setError(null);
      setToast({ message: `Promoted ${path} to branch "${result.targetBranch}"`, kind: 'success' });
    } catch (err) {
      setError(err.message);
      throw err;
    }
  };

  const previewConfig = (path) => api.getResolvedConfig(path, token);

  const createConfig = async (path, data) => {
    if (!token) return;

    setLoading(true);
    setError(null);

    try {
      const template = await api.findTemplate(path, token);
      if (template) {
        // Open as an unsaved draft; nothing is stored until the user saves
        setConfigData(template.data);
        setRevision(null);
        setRemoteChange(null);
        setSelectedPath(path);
        setNewConfig({ templatePath: template.path });
        return;
      }
      await api.putConfig(path, data, token, null);
      await loadPaths(currentPath);
      await loadConfig(path);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (token) {
      loadPaths(currentPath);
    }
  }, [token, loadPaths, currentPath]);

  const navigateUp = () => {
    const parts = currentPath.split('/').filter(Boolean);
    if (parts.length > 1) {
      const newPath = '/' + parts.slice(0, -1).join('/');
      setCurrentPath(newPath);
      loadPaths(newPath);
    }
  };

  const navigateToPath = (path) => {
    setCurrentPath(path);
    loadPaths(path);
  };

  return (
    <div className="app">
      <header className="app-header" style={{ background: navBgColor, color: navTextColor }}>
        <div className="header-title">
          <h1>Config Manager</h1>
          {envName && <span className="env-badge">{envName}</span>}
        </div>
        <div className="header-controls">
          <ThemeToggle />
          {userInfo && (
            <span className="user-info" title={userInfo.username !== userInfo.name ? userInfo.username : ''}>
              {userInfo.name}
            </span>
          )}
          {!isProxyAuthMode && (
            <TokenInput token={token} onTokenChange={handleTokenChange} />
          )}
          {isProxyAuthMode && !userInfo && (
            <span className="proxy-auth-badge">Proxy Auth</span>
          )}
        </div>
      </header>

      {error && (
        <div className="error-banner">
          {error}
          <button onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}

      {loading && <div className="loading-bar" />}

      <main className="app-main">
        <aside className="sidebar" style={{ width: sidebarWidth }}>
          <ConfigBrowser
            currentPath={currentPath}
            paths={paths}
            selectedPath={selectedPath}
            onNavigateUp={navigateUp}
            onNavigateTo={navigateToPath}
            onSelectPath={(path) => guardUnsaved(() => loadConfig(path))}
            onCreateNew={(path, data) => guardUnsaved(() => createConfig(path, data))}
            token={token}
            canWrite={canWriteCurrentPath}
            onReplaceComplete={handleReplaceComplete}
            onHighlightChange={setHighlightKeys}
          />
        </aside>

        <div
          className="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuenow={sidebarWidth}
          aria-valuemin={200}
          aria-valuemax={800}
          tabIndex={0}
          onPointerDown={startSidebarResize}
          onKeyDown={onSidebarHandleKeyDown}
          onDoubleClick={() => { setSidebarWidth(300); localStorage.removeItem('cqrcfg_sidebar_width'); }}
        />

        <section className="content">
          {selectedPath ? (
            <ConfigEditor
              path={selectedPath}
              data={configData}
              onSave={saveConfig}
              onForceSave={forceSaveConfig}
              onDelete={deleteConfig}
              onPromote={promoteConfig}
              onReload={reloadConfig}
              onPreview={previewConfig}
              onDirtyChange={setDirty}
              onClose={() => guardUnsaved(() => {
                setSelectedPath(null);
                setConfigData(null);
                setNewConfig(null);
                setRevision(null);
                setRemoteChange(null);
              })}
              canWrite={canWriteSelectedPath}
              remoteChange={remoteChange}
              newConfig={newConfig}
              highlightKeys={highlightKeys}
            />
          ) : (
            <div className="placeholder">
              <p>Select a configuration path to view and edit</p>
            </div>
          )}
        </section>
      </main>

      {dialog && (
        <ConfirmDialog
          title={dialog.title}
          message={dialog.message}
          confirmLabel={dialog.confirmLabel}
          danger={dialog.danger}
          onConfirm={dialog.onConfirm}
          onCancel={() => setDialog(null)}
        />
      )}

      {toast && <Toast message={toast.message} kind={toast.kind} onDismiss={() => setToast(null)} />}
    </div>
  );
}

export default App;
