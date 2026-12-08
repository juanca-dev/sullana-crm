/**
 * js/crm_mongodb_page.js — Controlador de la pantalla pages/crm_mongodb.html
 */

(function () {
  function log(msg, tipo = 'info') {
    const el = document.getElementById('sync-log');
    if (!el) return;
    const cls = { ok: 'log-ok', warn: 'log-warn', err: 'log-err', info: 'log-info' }[tipo] || 'log-info';
    const t = new Date().toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const br = document.createElement('br');
    const span = document.createElement('span');
    span.className = cls;
    span.textContent = `[${t}] ${msg}`;
    el.appendChild(br);
    el.appendChild(span);
    el.scrollTop = el.scrollHeight;
  }

  function showResult(prefix, ok, title, detail) {
    const el = document.getElementById(`${prefix}-result`);
    document.getElementById(`${prefix}-icon`).className = ok ? 'ti ti-circle-check' : 'ti ti-circle-x';
    document.getElementById(`${prefix}-title`).textContent = title;
    document.getElementById(`${prefix}-detail`).textContent = detail;
    el.className = 'test-result show ' + (ok ? 'ok' : 'err');
  }

  function markStep(id, done, num) {
    const el = document.getElementById(id);
    if (!el) return;
    if (done) {
      el.classList.add('done');
      el.innerHTML = '<i class="ti ti-check" style="font-size:11px"></i>';
    } else {
      el.classList.remove('done');
      el.textContent = String(num);
    }
  }

  function actualizarEstadisticas() {
    const state = CRMStorage.getState(false);
    let t = 0;
    state.proyectos.forEach(x => (x.fases || []).forEach(f => (f.sections || []).forEach(s => { t += (s.tasks || []).length; })));
    document.getElementById('st-proyectos').textContent = state.proyectos.length;
    document.getElementById('st-tareas').textContent = t;
    const st = MongoSync.getStatus();
    document.getElementById('st-lastsync').textContent = st.lastSyncedAt
      ? st.lastSyncedAt.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : '—';
  }

  function actualizarUI(status) {
    const dot   = document.getElementById('s-dot');
    const title = document.getElementById('s-title');
    const sub   = document.getElementById('s-sub');
    const btnS  = document.getElementById('btn-sync-now');
    const btnL  = document.getElementById('btn-logout-top');
    const sessActive = document.getElementById('session-active');
    const authForms  = document.getElementById('auth-forms');
    const cfg = MongoSync.getConfig();

    if (!cfg?.token) {
      dot.style.background = '#4a5568';
      title.textContent = 'Sin sesión activa';
      sub.textContent = 'Inicia sesión o crea una cuenta para activar el sync con MongoDB Atlas.';
      btnS.classList.add('hidden');
      btnL.classList.add('hidden');
      sessActive.classList.add('hidden');
      authForms.classList.remove('hidden');
      markStep('auth-num', false, 2);
      markStep('ctrl-num', false, 3);
      return;
    }

    const st = status?.state || 'synced';
    const map = {
      synced:  ['#00d084', 'Sincronizado'],
      syncing: ['#f5a623', 'Sincronizando…'],
      pending: ['#f5a623', 'Cambios pendientes'],
      error:   ['#ff5c5c', 'Error de sincronización'],
      offline: ['#4a5568', 'Desconectado'],
    };
    const [color, label] = map[st] || map.synced;
    dot.style.background = color;
    title.textContent = label;
    sub.textContent = st === 'error'
      ? (status?.errorMsg || 'Revisa que server.js esté corriendo.')
      : `${cfg.nombre || cfg.ownerId} (${cfg.rol || 'staff'}) · ${MongoSync.getBaseUrl()}`;

    btnS.classList.remove('hidden');
    btnL.classList.remove('hidden');
    sessActive.classList.remove('hidden');
    authForms.classList.add('hidden');

    document.getElementById('sess-avatar').textContent = (cfg.nombre || cfg.ownerId || 'U').slice(0, 1).toUpperCase();
    document.getElementById('sess-name').textContent = cfg.nombre || 'Usuario';
    document.getElementById('sess-rol').textContent = cfg.rol || 'staff';
    document.getElementById('sess-email').textContent = cfg.email || cfg.ownerId || '';

    const btnPush = document.getElementById('btn-push');
    if (btnPush) {
      const isAdmin = cfg.rol === 'admin';
      btnPush.disabled = !isAdmin;
      btnPush.title = isAdmin ? 'Reemplaza la nube con tu estado local' : 'Solo un administrador puede sobrescribir la nube';
    }

    markStep('auth-num', true, 2);
    markStep('ctrl-num', st === 'synced', 3);
  }

  function getServerUrlInput() {
    const val = document.getElementById('f-server').value.trim();
    return (val || MongoSync.getBaseUrl()).replace(/\/+$/, '');
  }

  async function verificarServidor() {
    const btn = document.getElementById('btn-health');
    const url = getServerUrlInput();
    const prev = MongoSync.getConfig() || {};
    MongoSync.saveConfig({ ...prev, serverUrl: url });

    btn.disabled = true;
    try {
      const res = await MongoSync.healthCheck();
      showResult('srv', true, 'Servidor y MongoDB Atlas en línea', `Base de datos: ${res.database || 'crm_db'} · Estado: ${res.db}`);
      markStep('srv-num', true, 1);
      log(`✓ Backend conectado a MongoDB Atlas (${res.database || 'crm_db'})`, 'ok');
    } catch (e) {
      showResult('srv', false, 'No se pudo conectar al servidor', `${e.message}. Verifica que "npm start" esté ejecutándose en ${url}.`);
      markStep('srv-num', false, 1);
      log(`✗ Error conectando con ${url}: ${e.message}`, 'err');
    } finally {
      btn.disabled = false;
    }
  }

  function iniciarSyncEnPagina() {
    MongoSync.init(s => {
      actualizarUI(s);
      actualizarEstadisticas();
      if (s.state === 'synced') {
        log(s.remoteChanged ? '↓ Merge aplicado con cambios desde MongoDB Atlas' : '✓ Sincronizado con MongoDB Atlas', 'ok');
      } else if (s.state === 'error') {
        log(`✗ ${s.errorMsg}`, 'err');
      }
    });
  }

  document.getElementById('tab-login').addEventListener('click', () => {
    document.getElementById('tab-login').classList.add('active');
    document.getElementById('tab-register').classList.remove('active');
    document.getElementById('form-login').classList.remove('hidden');
    document.getElementById('form-register').classList.add('hidden');
    document.getElementById('auth-result').className = 'test-result';
  });

  document.getElementById('tab-register').addEventListener('click', () => {
    document.getElementById('tab-register').classList.add('active');
    document.getElementById('tab-login').classList.remove('active');
    document.getElementById('form-register').classList.remove('hidden');
    document.getElementById('form-login').classList.add('hidden');
    document.getElementById('auth-result').className = 'test-result';
  });

  document.getElementById('form-login').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = document.getElementById('btn-login');
    btn.disabled = true;
    try {
      const email = document.getElementById('l-email').value.trim();
      const pass  = document.getElementById('l-pass').value;
      const data  = await MongoSync.login(email, pass, getServerUrlInput());
      CRMAuth.clearOfflineMode();
      log(`✓ Sesión iniciada como ${data.usuario.nombre}`, 'ok');
      actualizarUI({ state: 'syncing' });
      iniciarSyncEnPagina();
    } catch (e) {
      showResult('auth', false, 'Error al iniciar sesión', e.message);
      log(`✗ Login fallido: ${e.message}`, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('form-register').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = document.getElementById('btn-register');
    btn.disabled = true;
    try {
      const nombre = document.getElementById('r-nombre').value.trim();
      const rol    = document.getElementById('r-rol').value;
      const email  = document.getElementById('r-email').value.trim();
      const pass   = document.getElementById('r-pass').value;
      const data   = await MongoSync.register(email, pass, nombre, rol, getServerUrlInput());
      CRMAuth.clearOfflineMode();
      log(`✓ Cuenta creada: ${data.usuario.nombre} (${data.usuario.rol})`, 'ok');
      actualizarUI({ state: 'syncing' });
      iniciarSyncEnPagina();
    } catch (e) {
      showResult('auth', false, 'No se pudo crear la cuenta', e.message);
      log(`✗ Registro fallido: ${e.message}`, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  async function cerrarSesion() {
    await MongoSync.logout();
    log('⚠ Sesión cerrada', 'warn');
    actualizarUI();
    actualizarEstadisticas();
  }

  document.getElementById('btn-health').addEventListener('click', verificarServidor);
  document.getElementById('btn-logout').addEventListener('click', cerrarSesion);
  document.getElementById('btn-logout-top').addEventListener('click', cerrarSesion);

  const runSync = async () => {
    log('↻ Sync inteligente (merge por updatedAt)…', 'info');
    try { await MongoSync.syncNow(); actualizarEstadisticas(); } catch (e) { log(`✗ ${e.message}`, 'err'); }
  };
  document.getElementById('btn-sync-now').addEventListener('click', runSync);
  document.getElementById('btn-sync-manual').addEventListener('click', runSync);

  document.getElementById('btn-push').addEventListener('click', async () => {
    log('↑ Sobrescribiendo nube con datos locales…', 'warn');
    try {
      await MongoSync.pushNow(true);
      log('✓ Nube actualizada con el estado local', 'ok');
      actualizarEstadisticas();
    } catch (e) {
      log(`✗ Error subiendo: ${e.message}`, 'err');
    }
  });

  document.getElementById('btn-pull').addEventListener('click', async () => {
    log('↓ Sobrescribiendo local con datos de Atlas…', 'warn');
    try {
      const res = await MongoSync.pullNow();
      log(res.changed ? '✓ Estado local reemplazado con Atlas' : 'ℹ No había datos en la nube aún', 'ok');
      actualizarEstadisticas();
    } catch (e) {
      log(`✗ Error descargando: ${e.message}`, 'err');
    }
  });

  document.addEventListener('DOMContentLoaded', async () => {
    const cfg = MongoSync.getConfig();
    document.getElementById('f-server').value = cfg?.serverUrl || MongoSync.getBaseUrl();
    actualizarEstadisticas();
    actualizarUI();
    await verificarServidor();
    if (MongoSync.getConfig()?.token) {
      try {
        await MongoSync.checkSession();
        iniciarSyncEnPagina();
      } catch (e) {
        if (e.status === 401) {
          log(`⚠ Sesión previa expirada: ${e.message}`, 'warn');
          MongoSync.clearConfig();
          actualizarUI();
        } else {
          log(`⚠ No se pudo verificar la sesión aún: ${e.message}`, 'warn');
        }
      }
    }
  });
})();
