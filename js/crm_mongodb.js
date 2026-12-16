/**
 * js/crm_mongodb.js — v4
 * Sync en tiempo real con server.js (Express + MongoDB Atlas)
 * - Autenticación real con Bearer token
 * - Merge inteligente por updatedAt (PC + celular sin pisarse datos)
 * - Escucha eventos limpios de CRMStorage (sin monkey-patching de localStorage)
 */

const MongoSync = (() => {
  const CFG_KEY = 'crm_mongo_config';

  function getConfig() {
    try { return JSON.parse(localStorage.getItem(CFG_KEY)) || null; } catch (e) { return null; }
  }

  function saveConfig(cfg) {
    localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
  }

  function getBaseUrl() {
    const cfg = getConfig();
    const isHttps = window.location.protocol === 'https:';
    if (cfg?.serverUrl) {
      const saved = cfg.serverUrl.replace(/\/+$/, '');
      // En producción HTTPS ignorar cualquier localhost antiguo guardado
      if (!(isHttps && /^http:\/\/(localhost|127\.0\.0\.1)/i.test(saved))) {
        return saved;
      }
    }
    if (window.location.protocol.startsWith('http') && window.location.port !== '5500') {
      return window.location.origin;
    }
    return 'http://localhost:3000';
  }

  function genDeviceId() {
    return 'dev_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }

  function ensureDeviceId() {
    const cfg = getConfig() || {};
    if (!cfg.deviceId) {
      cfg.deviceId = genDeviceId();
      saveConfig(cfg);
    }
    return cfg.deviceId;
  }

  let _interval   = null;
  let _lastSync   = null;
  let _syncing    = false;
  let _pending    = false;
  let _forceNext  = false;
  let _onStatus   = null;
  let _unsubStore = null;
  let _focusBound = false;

  /* =====================================================
     HTTP HELPER
     ===================================================== */
  async function apiRequest(endpoint, options = {}) {
    const cfg = getConfig();
    const needsAuth = options.requireAuth !== false;
    if (needsAuth && !cfg?.token) {
      const err = new Error('Sesión no activa o cerrada en otra pestaña. Inicia sesión nuevamente.');
      err.status = 401;
      throw err;
    }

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
    if (res.status === 401 && needsAuth) {
      disconnect();
      const err = new Error(data.error || 'Sesión expirada. Inicia sesión nuevamente.');
      err.status = 401;
      throw err;
    }
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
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
     SYNC CON MERGE POR updatedAt
     ===================================================== */
  async function syncNow(force = false) {
    if (_syncing) return;
    if (!getConfig()?.token) return;
    _syncing = true;
    emitStatus('syncing');

    try {
      const localState = CRMStorage.getState(false);

      // Si hay cambios locales pendientes o es sync forzado/inicial, enviamos al servidor
      // El servidor hace mergeStates(remoto, local) y devuelve el estado unificado
      if (_pending || force || !_lastSync) {
        const res = await apiRequest('/api/proyectos/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            proyectos:    localState.proyectos,
            checked:      localState.checked,
            inprogress:   localState.inprogress,
            meta:         localState.meta,
            forceReplace: _forceNext,
          }),
        });

        _pending   = false;
        _forceNext = false;

        let remoteChanged = false;
        if (res.data) {
          remoteChanged = !CRMStorage.statesEqual(localState, res.data);
          CRMStorage.saveState(res.data, { source: 'remote' });
        }
        _lastSync = new Date();
        emitStatus('synced', null, remoteChanged);
        return { ok: true, remoteChanged };
      }

      // Si no hubo cambios locales, solo hacemos pull y fusionamos localmente
      const res = await apiRequest('/api/proyectos/pull', { method: 'GET' });
      let remoteChanged = false;
      if (res.data) {
        const merged = CRMStorage.mergeStates(localState, res.data);
        remoteChanged = !CRMStorage.statesEqual(localState, merged);
        if (remoteChanged) {
          CRMStorage.saveState(merged, { source: 'remote' });
        }
      }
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

  // Forzar subida completa (sobrescribe la nube con el estado local actual)
  async function pushNow(forceReplace = true) {
    if (!getConfig()?.token) throw new Error('Inicia sesión primero.');
    _pending   = true;
    _forceNext = !!forceReplace;
    return syncNow(true);
  }

  // Forzar descarga completa (sobrescribe local con lo que hay en Atlas)
  async function pullNow() {
    if (!getConfig()?.token) throw new Error('Inicia sesión primero.');
    _syncing = true;
    emitStatus('syncing');
    try {
      const res = await apiRequest('/api/proyectos/pull', { method: 'GET' });
      const remote = res.data;
      if (!remote) {
        _lastSync = new Date();
        emitStatus('synced', null, false);
        return { ok: true, changed: false };
      }
      CRMStorage.saveState(remote, { source: 'remote' });
      _lastSync = new Date();
      emitStatus('synced', null, true);
      return { ok: true, changed: true };
    } catch (e) {
      emitStatus('error', e.message);
      throw e;
    } finally {
      _syncing = false;
    }
  }

  /* =====================================================
     LOGIN / REGISTRO / LOGOUT
     ===================================================== */
  function saveSessionFromAuth(data, serverUrl) {
    const prev = getConfig() || {};
    saveConfig({
      serverUrl:   serverUrl || prev.serverUrl || getBaseUrl(),
      ownerId:     data.workspaceId || data.ownerId,
      workspaceId: data.workspaceId || data.ownerId,
      token:       data.token,
      nombre:      data.usuario?.nombre || '',
      email:       data.usuario?.email  || data.ownerId,
      rol:         data.usuario?.rol    || 'staff',
      deviceId:    prev.deviceId || genDeviceId(),
    });
  }

  /* =====================================================
     GESTIÓN DE EQUIPO (solo admin)
     ===================================================== */
  async function getTeam() {
    return apiRequest('/api/team/users', { method: 'GET' });
  }

  async function addTeamMember({ nombre, email, password, rol }) {
    return apiRequest('/api/team/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nombre, email, password, rol }),
    });
  }

  async function linkTeamMember({ email, rol }) {
    return apiRequest('/api/team/users/link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, rol }),
    });
  }

  async function updateTeamRole(email, rol) {
    return apiRequest(`/api/team/users/${encodeURIComponent(email)}/rol`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rol }),
    });
  }

  async function removeTeamMember(email) {
    return apiRequest(`/api/team/users/${encodeURIComponent(email)}`, {
      method: 'DELETE',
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

  async function register(email, password, nombre, rol = 'staff', serverUrl, workspaceCode = '') {
    const base = (serverUrl || getBaseUrl()).replace(/\/+$/, '');
    const deviceId = getConfig()?.deviceId || genDeviceId();
    const res = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-device-id': deviceId,
      },
      body: JSON.stringify({ email, password, nombre, rol, workspaceCode }),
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
    if (_unsubStore) { _unsubStore(); _unsubStore = null; }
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
    b.style.cssText = 'position:fixed;bottom:14px;right:18px;z-index:9990;background:#0f172a;border:1px solid #1e293b;border-radius:8px;padding:6px 12px;display:flex;align-items:center;gap:8px;font-family:-apple-system,sans-serif;font-size:11px;color:#94a3b8;cursor:pointer;transition:all .2s;box-shadow:0 4px 16px rgba(0,0,0,.35)';
    b.title   = 'MongoDB Sync — clic para abrir panel';
    b.onclick = () => { window.location.href = '/pages/crm_mongodb.html'; };
    b.innerHTML = `
      <span id="ms-dot" style="width:7px;height:7px;border-radius:50%;background:#334155;flex-shrink:0;transition:background .3s"></span>
      <span id="ms-lbl">MongoDB</span>
      <span id="ms-time" style="color:#64748b;font-size:10px;margin-left:2px"></span>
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
      pending: ['#f59e0b', 'Guardando…'],
      error:   ['#ef4444', 'Error de sync'],
      offline: ['#475569', 'Sin conexión'],
    };
    const [color, label] = MAP[state] || MAP.offline;
    dot.style.background = color;
    lbl.textContent = errorMsg ? `Error: ${errorMsg.slice(0, 26)}` : label;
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
    if (getConfig()?.token) syncNow(false).catch(() => {});
  }

  function bindStorageEvents() {
    if (_unsubStore) _unsubStore();
    _unsubStore = CRMStorage.onChange(({ source, forceReplace }) => {
      if (source !== 'local') return;
      if (!getConfig()?.token) return;
      _pending = true;
      if (forceReplace) _forceNext = true;
      emitStatus('pending');
      clearTimeout(MongoSync._debounce);
      MongoSync._debounce = setTimeout(() => {
        syncNow(true).catch(() => {});
      }, 700);
    });
  }

  /* =====================================================
     API PÚBLICA
     ===================================================== */
  return {
    _debounce: null,

    init(onStatusChange) {
      if (!getConfig()?.token) {
        return false;
      }
      ensureDeviceId();
      _onStatus = onStatusChange || null;
      bindStorageEvents();
      if (!window.location.pathname.endsWith('crm_mongodb.html')) {
        injectBadge();
      }
      clearInterval(_interval);
      syncNow(true).catch(() => {});
      _interval = setInterval(() => syncNow(false).catch(() => {}), 25_000);
      if (!_focusBound) {
        _focusBound = true;
        window.addEventListener('focus', onFocus);
      }
      return true;
    },

    healthCheck,
    checkSession,
    getTeam,
    addTeamMember,
    linkTeamMember,
    updateTeamRole,
    removeTeamMember,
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

// Auto-init en páginas del CRM (excepto login y la pantalla dedicada de mongodb que se inicia manualmente)
document.addEventListener('DOMContentLoaded', () => {
  const p = window.location.pathname;
  if (!p.endsWith('crm_mongodb.html') && !p.endsWith('crm_login.html') && MongoSync.getConfig()?.token) {
    MongoSync.init();
  }
});
