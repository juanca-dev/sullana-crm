/**
 * js/auth.js — Gestión de sesión y roles (admin / staff) para CRM Sullana
 */

const CRMAuth = (() => {
  const OFFLINE_KEY = 'crm_offline_mode';

  function getSession() {
    const cfg = typeof MongoSync !== 'undefined' ? MongoSync.getConfig() : null;
    if (cfg && cfg.token) {
      return {
        authenticated: true,
        mode: 'cloud',
        nombre: cfg.nombre || cfg.ownerId || 'Usuario',
        email: cfg.email || cfg.ownerId || '',
        rol: cfg.rol || 'staff',
        token: cfg.token,
      };
    }
    if (localStorage.getItem(OFFLINE_KEY) === '1') {
      return {
        authenticated: true,
        mode: 'local',
        nombre: 'Modo Local',
        email: 'Sin sincronización',
        rol: 'admin',
        token: null,
      };
    }
    return null;
  }

  function enterOfflineMode() {
    localStorage.setItem(OFFLINE_KEY, '1');
  }

  function clearOfflineMode() {
    localStorage.removeItem(OFFLINE_KEY);
  }

  function requireAuth() {
    const sess = getSession();
    if (!sess) {
      window.location.replace('/pages/crm_login.html');
      return null;
    }
    return sess;
  }

  function isAdmin() {
    return getSession()?.rol === 'admin';
  }

  async function logout() {
    clearOfflineMode();
    if (typeof MongoSync !== 'undefined') {
      await MongoSync.logout();
    }
    window.location.replace('/pages/crm_login.html');
  }

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function mostrarUsuario(containerId = 'user-box') {
    const el = document.getElementById(containerId);
    if (!el) return;
    const sess = getSession();
    if (!sess) return;

    const initial = (sess.nombre || 'U').trim().slice(0, 1).toUpperCase();
    const rolLabel = sess.mode === 'local' ? 'local' : (sess.rol || 'staff');
    const rolBg = sess.rol === 'admin' ? 'rgba(56,189,248,.16)' : 'rgba(148,163,184,.16)';
    const rolColor = sess.rol === 'admin' ? '#38bdf8' : '#cbd5e1';

    el.innerHTML = `
      <div class="user-card">
        <div class="user-avatar">${escHtml(initial)}</div>
        <div class="user-meta">
          <div class="user-name">
            <span>${escHtml(sess.nombre)}</span>
            <span class="user-role" style="background:${rolBg};color:${rolColor}">${escHtml(rolLabel)}</span>
          </div>
          <div class="user-email">${escHtml(sess.email)}</div>
        </div>
        <button class="btn-icon danger" id="btn-auth-logout" title="Cerrar sesión" type="button">
          <i class="ti ti-logout"></i>
        </button>
      </div>
    `;
    const btn = el.querySelector('#btn-auth-logout');
    if (btn) btn.addEventListener('click', () => logout());
  }

  return {
    getSession,
    enterOfflineMode,
    clearOfflineMode,
    requireAuth,
    isAdmin,
    logout,
    mostrarUsuario,
  };
})();
