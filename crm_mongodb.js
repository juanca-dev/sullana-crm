/**
 * crm_mongodb.js — v3
 * Sync en tiempo real con server.js (Express + MongoDB Atlas)
 * Usa autenticación real con Bearer token y endpoints REST propios
 */

const MongoSync = (() => {

  const CFG_KEY = 'crm_mongo_config';
  const WATCHED = ['crm_v2_proyectos', 'crm_v2_checked', 'crm_v2_inprogress'];

  function getBaseUrl() {
    const cfg = getConfig();
    if (cfg?.serverUrl) return cfg.serverUrl.replace(/\/+$/, '');
    if (window.location.protocol.startsWith('http') && window.location.port !== '5500') {
      return window.location.origin;
    }
    return 'http://localhost:3000';
  }

  function genDeviceId() {
    return 'dev_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }

  function getConfig() {
    try { return JSON.parse(localStorage.getItem(CFG_KEY)) || null; } catch (e) { return null; }
  }

  function saveConfig(cfg) {
    localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
  }

  function loadLocal(k) {
    try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; }
  }

  let _interval     = null;
  let _lastSync     = null;
  let _syncing      = false;
  let _pending      = false;
  let _onStatus     = null;
  let _hooked       = false;
  let _suppressHook = false;
  let _focusBound   = false;

  function saveLocalQuiet(k, v) {
    _suppressHook = true;
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch (e) {
      console.error('[MongoSync] Error guardando localStorage:', e);
    } finally {
      _suppressHook = false;
    }
  }

  function ensureDeviceId() {
    const cfg = getConfig() || {};
    if (!cfg.deviceId) {
      cfg.deviceId = genDeviceId();
      saveConfig(cfg);
    }
    return cfg.deviceId;
  }

  /* =====================================================
     LLAMADAS AL SERVIDOR
     ===================================================== */
  async function apiRequest(endpoint, options = {}) {
    const cfg = getConfig();
    const headers = {
      'x-device-id': cfg?.deviceId || 'web',
      ...(options.headers || {}),
    };
    if (cfg?.token && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${cfg.token}`;
    }

    const res = await fetch(`${getBaseUrl()}${endpoint}`, {
      ...options,
      headers,
    });

    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && options.requireAuth !== false) {
      disconnect();
      throw new Error(data.error || 'Sesión expirada. Inicia sesión de nuevo.');
    }
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  async function healthCheck() {
    return apiRequest('/api/health', { method: 'GET', requireAuth: false });
  }

  async function checkSession() {
    return apiRequest('/api/auth/me', { method: 'GET' });
  }

  /* =====================================================
     PUSH — sube estado local al servidor
     ===================================================== */
  async function push() {
    const data = await apiRequest('/api/proyectos/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        proyectos:  loadLocal('crm_v2_proyectos')  || [],
        checked:    loadLocal('crm_v2_checked')    || {},
        inprogress: loadLocal('crm_v2_inprogress') || {},
      }),
    });
    _lastSync = new Date();
    _pending  = false;
    emitStatus('synced');
    return data;
  }

  /* =====================================================
     PULL — descarga estado desde el servidor
     ===================================================== */
  async function pull(forceOverwrite = false) {
    const res    = await apiRequest('/api/proyectos/pull', { method: 'GET' });
    const remote = res.data;
    if (!remote) return false;

    const cfg = getConfig();
    if (forceOverwrite || remote.deviceId !== cfg?.deviceId) {
      const localChecked  = loadLocal('crm_v2_checked') || {};
      const mergedChecked = forceOverwrite
        ? (remote.checked || {})
        : { ...localChecked, ...(remote.checked || {}) };

      saveLocalQuiet('crm_v2_proyectos',  remote.proyectos  || []);
      saveLocalQuiet('crm_v2_checked',    mergedChecked);
      saveLocalQuiet('crm_v2_inprogress', remote.inprogress || {});
      return true;
    }
    return false;
  }

  /* =====================================================
     SYNC BIDIRECCIONAL Y MANUAL
     ===================================================== */
  async function syncNow(force = false) {
    if (_syncing) return;
    if (!getConfig()?.token) return;
    _syncing = true;
    emitStatus('syncing');
    try {
      const remoteChanged = await pull(false);
      if (_pending || force || !_lastSync) await push();
      _lastSync = new Date();
      emitStatus('synced', null, remoteChanged);
      return { ok: true, remoteChanged };
    } catch (e) {
      console.error('[MongoSync]', e.message);
      emitStatus('error', e.message);
      throw e;
    } finally {
      _syncing = false;
    }
  }

  async function pushNow() {
    if (!getConfig()?.token) throw new Error('Inicia sesión primero.');
    _syncing = true;
    emitStatus('syncing');
    try {
      const res = await push();
      return res;
    } catch (e) {
      emitStatus('error', e.message);
      throw e;
    } finally {
      _syncing = false;
    }
  }

  async function pullNow() {
    if (!getConfig()?.token) throw new Error('Inicia sesión primero.');
    _syncing = true;
    emitStatus('syncing');
    try {
      const changed = await pull(true);
      _lastSync = new Date();
      emitStatus('synced', null, changed);
      return { ok: true, changed };
    } catch (e) {
      emitStatus('error', e.message);
      throw e;
    } finally {
      _syncing = false;
    }
  }

  /* =====================================================
     INTERCEPTAR localStorage (pausado durante pull)
     ===================================================== */
  function hookStorage() {
    if (_hooked) return;
    _hooked = true;
    const orig = localStorage.setItem.bind(localStorage);
    localStorage.setItem = function(key, value) {
      orig(key, value);
      if (!_suppressHook && WATCHED.includes(key) && getConfig()?.token) {
        _pending = true;
        emitStatus('pending');
        clearTimeout(MongoSync._debounce);
        MongoSync._debounce = setTimeout(() => {
          syncNow().catch(() => {});
        }, 800);
      }
    };
  }

  /* =====================================================
     LOGIN / REGISTRO / LOGOUT
     ===================================================== */
  function saveSessionFromAuth(data, serverUrl) {
    const prev = getConfig() || {};
    saveConfig({
      serverUrl: serverUrl || prev.serverUrl || getBaseUrl(),
      ownerId:   data.ownerId,
      token:     data.token,
      nombre:    data.usuario?.nombre || '',
      email:     data.usuario?.email  || data.ownerId,
      rol:       data.usuario?.rol    || 'staff',
      deviceId:  prev.deviceId || genDeviceId(),
    });
  }

  async function login(email, password, serverUrl) {
    const base = (serverUrl || getBaseUrl()).replace(/\/+$/, '');
    const deviceId = getConfig()?.deviceId || genDeviceId();
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-device-id': deviceId,
      },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Error al iniciar sesión');
    saveSessionFromAuth(data, base);
    return data;
  }

  async function register(email, password, nombre, rol = 'staff', serverUrl) {
    const base = (serverUrl || getBaseUrl()).replace(/\/+$/, '');
    const deviceId = getConfig()?.deviceId || genDeviceId();
    const res = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-device-id': deviceId,
      },
      body: JSON.stringify({ email, password, nombre, rol }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Error al crear la cuenta');
    if (data.token) saveSessionFromAuth(data, base);
    return data;
  }

  async function logout() {
    const cfg = getConfig();
    if (cfg?.token) {
      await fetch(`${getBaseUrl()}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${cfg.token}` },
      }).catch(() => {});
    }
    clearConfig();
  }

  function disconnect() {
    clearInterval(_interval);
    _interval = null;
    clearTimeout(MongoSync._debounce);
    _syncing = false;
    emitStatus('offline');
  }

  function clearConfig() {
    disconnect();
    localStorage.removeItem(CFG_KEY);
  }

  /* =====================================================
     BADGE FLOTANTE
     ===================================================== */
  function injectBadge() {
    if (document.getElementById('ms-badge')) return;
    const b = document.createElement('div');
    b.id = 'ms-badge';
    b.style.cssText = 'position:fixed;bottom:18px;left:18px;z-index:9999;background:#0f172a;border:1px solid #1e293b;border-radius:8px;padding:6px 12px;display:flex;align-items:center;gap:8px;font-family:-apple-system,sans-serif;font-size:11px;color:#94a3b8;cursor:pointer;transition:all .2s;box-shadow:0 4px 16px rgba(0,0,0,.4)';
    b.title   = 'MongoDB Sync — clic para abrir panel';
    b.onclick = () => window.open('/crm_mongodb.html', '_blank');
    b.innerHTML = `
      <span id="ms-dot" style="width:7px;height:7px;border-radius:50%;background:#334155;flex-shrink:0;transition:background .3s"></span>
      <span id="ms-lbl">MongoDB</span>
      <span id="ms-time" style="color:#475569;font-size:10px;margin-left:2px"></span>
    `;
    document.body.appendChild(b);
  }

  function updateBadge(state, errorMsg) {
    const dot  = document.getElementById('ms-dot');
    const lbl  = document.getElementById('ms-lbl');
    const time = document.getElementById('ms-time');
    if (!dot) return;
    const MAP = {
      syncing: ['#f59e0b', 'Sincronizando…'],
      synced:  ['#22c55e', 'Sincronizado'],
      pending: ['#f59e0b', 'Subiendo…'],
      error:   ['#ef4444', 'Error de sync'],
      offline: ['#334155', 'Sin conexión'],
    };
    const [color, label] = MAP[state] || MAP.offline;
    dot.style.background = color;
    lbl.textContent = errorMsg ? `Error: ${errorMsg.slice(0, 28)}` : label;
    if (time && _lastSync && state === 'synced') {
      time.textContent = _lastSync.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });
    }
  }

  function emitStatus(state, errorMsg = null, remoteChanged = false) {
    updateBadge(state, errorMsg);
    if (typeof _onStatus === 'function') {
      _onStatus({ state, errorMsg, remoteChanged, lastSyncedAt: _lastSync });
    }
  }

  function onFocus() {
    if (getConfig()?.token) syncNow().catch(() => {});
  }

  /* =====================================================
     API PÚBLICA
     ===================================================== */
  return {
    _debounce: null,

    init(onStatusChange) {
      if (!getConfig()?.token) {
        console.warn('[MongoSync] Sin sesión activa. Inicia sesión en crm_mongodb.html.');
        return false;
      }
      ensureDeviceId();
      _onStatus = onStatusChange || null;
      hookStorage();
      injectBadge();
      clearInterval(_interval);
      syncNow(true).catch(() => {});
      _interval = setInterval(() => syncNow().catch(() => {}), 30_000);
      if (!_focusBound) {
        _focusBound = true;
        window.addEventListener('focus', onFocus);
      }
      console.log('[MongoSync] ✅ Sync en tiempo real activo');
      return true;
    },

    healthCheck,
    checkSession,
    syncNow: () => syncNow(true),
    pushNow,
    pullNow,
    login,
    register,
    logout,
    saveConfig,
    getConfig,
    getBaseUrl,
    disconnect,
    clearConfig,

    getStatus: () => ({
      configured:   !!getConfig()?.token,
      syncing:      _syncing,
      pending:      _pending,
      lastSyncedAt: _lastSync,
      usuario:      getConfig()?.nombre || null,
      email:        getConfig()?.email || getConfig()?.ownerId || null,
      rol:          getConfig()?.rol || null,
    }),
  };

})();

// Auto-init si hay sesión con token guardado (en páginas del CRM)
document.addEventListener('DOMContentLoaded', () => {
  if (!window.location.pathname.endsWith('crm_mongodb.html') && MongoSync.getConfig()?.token) {
    MongoSync.init();
  }
});
