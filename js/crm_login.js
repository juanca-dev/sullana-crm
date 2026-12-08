/**
 * js/crm_login.js — Lógica de inicio de sesión y registro en MongoDB Atlas
 */

(function () {
  const tabLogin    = document.getElementById('tab-login');
  const tabRegister = document.getElementById('tab-register');
  const formLogin   = document.getElementById('form-login');
  const formReg     = document.getElementById('form-register');
  const msgBox      = document.getElementById('auth-msg');
  const srvBadge    = document.getElementById('srv-status');
  const btnOffline  = document.getElementById('btn-offline');

  function setMsg(ok, text) {
    msgBox.className = 'msg show ' + (ok ? 'ok' : 'err');
    msgBox.textContent = text;
  }

  function clearMsg() {
    msgBox.className = 'msg';
    msgBox.textContent = '';
  }

  function switchTab(mode) {
    const isLogin = mode === 'login';
    tabLogin.classList.toggle('active', isLogin);
    tabRegister.classList.toggle('active', !isLogin);
    formLogin.classList.toggle('hidden', !isLogin);
    formReg.classList.toggle('hidden', isLogin);
    clearMsg();
  }

  tabLogin.addEventListener('click', () => switchTab('login'));
  tabRegister.addEventListener('click', () => switchTab('register'));

  btnOffline.addEventListener('click', () => {
    CRMAuth.enterOfflineMode();
    window.location.href = '/pages/crm_index.html';
  });

  formLogin.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    clearMsg();
    const btn = document.getElementById('btn-login');
    btn.disabled = true;
    try {
      const email = document.getElementById('l-email').value.trim();
      const pass  = document.getElementById('l-pass').value;
      await MongoSync.login(email, pass);
      CRMAuth.clearOfflineMode();
      setMsg(true, 'Sesión iniciada. Sincronizando tus proyectos…');
      await MongoSync.syncNow().catch(() => {});
      window.location.href = '/pages/crm_index.html';
    } catch (e) {
      setMsg(false, e.message);
    } finally {
      btn.disabled = false;
    }
  });

  formReg.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    clearMsg();
    const btn = document.getElementById('btn-register');
    btn.disabled = true;
    try {
      const nombre = document.getElementById('r-nombre').value.trim();
      const rol    = document.getElementById('r-rol').value;
      const email  = document.getElementById('r-email').value.trim();
      const pass   = document.getElementById('r-pass').value;
      const wsCode = (document.getElementById('r-workspace')?.value || '').trim();
      await MongoSync.register(email, pass, nombre, rol, undefined, wsCode);
      CRMAuth.clearOfflineMode();
      setMsg(true, 'Cuenta creada. Preparando tu CRM…');
      await MongoSync.syncNow().catch(() => {});
      window.location.href = '/pages/crm_index.html';
    } catch (e) {
      setMsg(false, e.message);
    } finally {
      btn.disabled = false;
    }
  });

  async function boot() {
    // Verificar estado del servidor y MongoDB Atlas
    try {
      const h = await MongoSync.healthCheck();
      srvBadge.className = 'srv-pill online';
      srvBadge.innerHTML = `<span class="dot"></span> MongoDB Atlas conectado (${h.database || 'crm_db'})`;
    } catch (e) {
      srvBadge.className = 'srv-pill offline';
      srvBadge.innerHTML = `<span class="dot"></span> Servidor sin conexión — verifica node server.js`;
    }

    // Si ya hay sesión válida, entrar directamente al CRM
    if (MongoSync.getConfig()?.token) {
      try {
        await MongoSync.checkSession();
        window.location.replace('/pages/crm_index.html');
      } catch (e) {
        if (e.status === 401) MongoSync.clearConfig();
      }
    }
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
