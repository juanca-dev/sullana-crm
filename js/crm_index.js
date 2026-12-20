/**
 * js/crm_index.js — CRM Principal completo (Sullana CRM)
 * Incluye:
 * - Drag & Drop para reordenar fases y mover/reordenar tareas entre secciones
 * - Archivar / Restaurar proyectos terminados + filtro Ver archivados
 * - Panel "Hoy y Vencidas"
 * - Dashboard de resumen, velocidad semanal, distribución por tags y fecha estimada de cierre
 * - Gestión de Equipo y Roles (solo admin) sobre workspace compartido en MongoDB Atlas
 * - Acceso directo a Reporte ejecutivo PDF por proyecto
 */

(function () {
  const session = CRMAuth.requireAuth();
  if (!session) return;

  const isAdmin = CRMAuth.isAdmin();

  const COLORS = ['#e24b4a', '#0284c7', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4', '#64748b'];
  const BADGES = [
    { label: 'Urgente',     bg: '#fee2e2', color: '#991b1b' },
    { label: 'En progreso', bg: '#dbeafe', color: '#1e40af' },
    { label: 'Nuevo',       bg: '#ccfbf1', color: '#115e59' },
    { label: 'Pausado',     bg: '#fef3c7', color: '#92400e' },
    { label: 'Bloqueado',   bg: '#ede9fe', color: '#4c1d95' },
    { label: 'Revisión',    bg: '#e0f2fe', color: '#075985' },
    { label: 'Completado',  bg: '#bbf7d0', color: '#14532d' },
  ];
  const TAG_COLORS = [
    { bg: '#e6f1fb', color: '#185fa5' }, { bg: '#d1fae5', color: '#065f46' },
    { bg: '#ede9fe', color: '#4c1d95' }, { bg: '#fef3c7', color: '#92400e' },
    { bg: '#fee2e2', color: '#991b1b' }, { bg: '#e0f2fe', color: '#075985' },
    { bg: '#f3e8ff', color: '#6b21a8' }, { bg: '#ecfccb', color: '#365314' },
  ];

  let state        = CRMStorage.getState(true);
  let activo       = CRMStorage.getActivo() || state.proyectos.find(p => !p.archived)?.id || state.proyectos[0]?.id || null;
  let openPhases   = CRMStorage.getOpenPhases();
  let viewMode     = 'project'; // 'project' | 'today' | 'dashboard' | 'team'
  let showArchived = false;
  let searchQ      = '';
  let toastTimer   = null;
  let dragState    = null; // { type: 'phase'|'task', pid, fid, secLabel?, tid? }

  function genId() {
    return 'id_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  }

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function localTodayISO() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function addDaysISO(iso, days) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1, d + days);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }

  function diffDays(fromIso, toIso) {
    const [y1, m1, d1] = fromIso.split('-').map(Number);
    const [y2, m2, d2] = toIso.split('-').map(Number);
    return Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 86400000);
  }

  function formatFecha(iso) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  }

  function persistLocal() {
    state = CRMStorage.saveState(state, { source: 'local' });
    CRMStorage.setActivo(activo);
    CRMStorage.setOpenPhases(openPhases);
  }

  /* =========================================================
     TOAST & CONFIRM & PANEL
     ========================================================= */
  function toast(msg, type = 'success') {
    const el = document.getElementById('toast');
    const sp = document.getElementById('toast-msg');
    sp.textContent = msg;
    el.className = 'toast ' + type + ' show';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 2600);
  }

  function confirmar(title, msg, onOk, okLabel = 'Eliminar') {
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-msg').textContent = msg;
    const okBtn = document.getElementById('confirm-ok');
    okBtn.textContent = okLabel;
    document.getElementById('confirm-box').classList.add('show');
    okBtn.onclick = () => { cerrarConfirm(); onOk(); };
  }
  function cerrarConfirm() {
    document.getElementById('confirm-box').classList.remove('show');
  }

  function abrirPanel(title, bodyHTML, footerHTML) {
    document.getElementById('panel-title').textContent = title;
    document.getElementById('panel-body').innerHTML = bodyHTML;
    document.getElementById('panel-footer').innerHTML = footerHTML;
    document.getElementById('panel').classList.add('show');
    document.getElementById('overlay').classList.add('show');
  }
  function cerrarPanel() {
    document.getElementById('panel').classList.remove('show');
    document.getElementById('overlay').classList.remove('show');
  }

  /* =========================================================
     CRUD PROYECTO + ARCHIVAR / RESTAURAR
     ========================================================= */
  function abrirPanelProyecto(pid) {
    const p = pid ? state.proyectos.find(x => x.id === pid) : null;
    const body = `
      <div class="field"><label>Nombre del proyecto</label><input id="f-pnombre" type="text" value="${p ? escHtml(p.nombre) : ''}" placeholder="Ej: Sullana Motos"></div>
      <div class="field"><label>Cliente / Descripción</label><input id="f-pcliente" type="text" value="${p ? escHtml(p.cliente) : ''}" placeholder="Ej: E-commerce Next.js"></div>
      ${p ? `
        <div class="sep"></div>
        <button class="btn-full ghost" id="btn-arch-proj" type="button" style="margin-bottom:8px">
          <i class="ti ${p.archived ? 'ti-archive-off' : 'ti-archive'}"></i>
          ${p.archived ? 'Restaurar proyecto archivado' : 'Archivar este proyecto'}
        </button>
        ${isAdmin
          ? `<button class="btn-full danger-ghost" id="btn-del-proj" type="button"><i class="ti ti-trash"></i> Eliminar este proyecto</button>`
          : `<p style="font-size:11px;color:var(--text-3);text-align:center;margin-top:6px"><i class="ti ti-lock"></i> Solo un administrador puede eliminar proyectos.</p>`}
      ` : ''}
    `;
    const footer = `
      <button class="btn-full ghost" id="btn-cancel-panel" type="button">Cancelar</button>
      <button class="btn-full primary" id="btn-save-proj" type="button"><i class="ti ti-check"></i> ${p ? 'Guardar cambios' : 'Crear proyecto'}</button>
    `;
    abrirPanel(p ? 'Editar proyecto' : 'Nuevo proyecto', body, footer);

    document.getElementById('btn-cancel-panel').addEventListener('click', cerrarPanel);
    document.getElementById('btn-save-proj').addEventListener('click', () => guardarProyecto(pid || ''));
    if (p) {
      document.getElementById('btn-arch-proj').addEventListener('click', () => {
        cerrarPanel();
        toggleArchiveProject(p.id);
      });
      const delBtn = document.getElementById('btn-del-proj');
      if (delBtn) delBtn.addEventListener('click', () => eliminarProyecto(p.id));
    }
  }

  function guardarProyecto(pid) {
    const nombre = document.getElementById('f-pnombre').value.trim();
    const cliente = document.getElementById('f-pcliente').value.trim();
    if (!nombre) { toast('Escribe un nombre para el proyecto', 'error'); return; }
    const now = CRMStorage.nowISO();

    if (pid) {
      const p = state.proyectos.find(x => x.id === pid);
      if (p) { p.nombre = nombre; p.cliente = cliente; p.updatedAt = now; }
    } else {
      const id = nombre.toLowerCase().replace(/[^a-z0-9]/g, '-') + '-' + Date.now();
      state.proyectos.push({ id, nombre, cliente, archived: false, updatedAt: now, fases: [] });
      activo = id;
      showArchived = false;
      viewMode = 'project';
    }
    persistLocal();
    cerrarPanel();
    renderAll();
    toast(pid ? 'Proyecto actualizado' : 'Proyecto creado');
  }

  function toggleArchiveProject(pid) {
    const p = state.proyectos.find(x => x.id === pid);
    if (!p) return;
    p.archived = !p.archived;
    p.updatedAt = CRMStorage.nowISO();
    if (p.archived && !showArchived) {
      const nextActive = state.proyectos.find(x => !x.archived);
      activo = nextActive ? nextActive.id : null;
    } else if (!p.archived) {
      showArchived = false;
      activo = p.id;
    }
    persistLocal();
    renderAll();
    toast(p.archived ? 'Proyecto archivado' : 'Proyecto restaurado');
  }

  function eliminarProyecto(pid) {
    if (!isAdmin) { toast('Solo un administrador puede eliminar proyectos', 'error'); return; }
    cerrarPanel();
    confirmar('Eliminar proyecto', 'Se eliminarán todas las fases y tareas de este proyecto. ¿Continuar?', () => {
      const now = CRMStorage.nowISO();
      const target = state.proyectos.find(x => x.id === pid);
      state.meta.deleted.proyectos[pid] = now;
      if (target) {
        (target.fases || []).forEach(f => {
          state.meta.deleted.fases[f.id] = now;
          (f.sections || []).forEach(s => {
            (s.tasks || []).forEach(t => { state.meta.deleted.tasks[t.id] = now; });
          });
        });
      }
      state.proyectos = state.proyectos.filter(x => x.id !== pid);
      if (activo === pid) activo = state.proyectos.find(p => !!p.archived === showArchived)?.id || null;
      persistLocal();
      renderAll();
      toast('Proyecto eliminado', 'error');
    });
  }

  /* =========================================================
     CRUD FASE
     ========================================================= */
  function abrirPanelFase(fid, pidOverride) {
    const proy = state.proyectos.find(x => x.id === (pidOverride || activo));
    if (!proy) return;
    const f = fid ? proy.fases.find(x => x.id === fid) : null;
    const selBadge = f ? f.badge : 'Nuevo';
    const selDot   = f ? f.dot : COLORS[1];
    const body = `
      <div class="field"><label>Título de la fase</label><input id="f-ftitle" type="text" value="${f ? escHtml(f.title) : ''}" placeholder="Ej: Fase 2 — Diseño UI"></div>
      <div class="field"><label>Fecha / Periodo</label><input id="f-ftime" type="text" value="${f ? escHtml(f.time || '') : ''}" placeholder="Ej: Esta semana, Dic 2026..."></div>
      <div class="field">
        <label>Color de la fase</label>
        <div class="color-row" id="color-row">
          ${COLORS.map(c => `<div class="color-opt${c === selDot ? ' selected' : ''}" style="background:${c}" data-c="${c}"></div>`).join('')}
        </div>
        <input type="hidden" id="f-fdot" value="${selDot}">
      </div>
      <div class="field">
        <label>Estado / Badge</label>
        <div class="badge-row" id="badge-row">
          ${BADGES.map(b => `<div class="badge-opt${b.label === selBadge ? ' selected' : ''}" style="background:${b.bg};color:${b.color}" data-b="${b.label}" data-bg="${b.bg}" data-color="${b.color}">${b.label}</div>`).join('')}
        </div>
        <input type="hidden" id="f-fbadge" value="${selBadge}">
        <input type="hidden" id="f-fbadge-bg" value="${f ? f.badgeBg : BADGES[2].bg}">
        <input type="hidden" id="f-fbadge-color" value="${f ? f.badgeColor : BADGES[2].color}">
      </div>
      ${f ? `<div class="sep"></div><button class="btn-full danger-ghost" id="btn-del-fase" type="button"><i class="ti ti-trash"></i> Eliminar esta fase</button>` : ''}
    `;
    const footer = `
      <button class="btn-full ghost" id="btn-cancel-panel" type="button">Cancelar</button>
      <button class="btn-full primary" id="btn-save-fase" type="button"><i class="ti ti-check"></i> ${f ? 'Guardar cambios' : 'Crear fase'}</button>
    `;
    abrirPanel(f ? 'Editar fase' : 'Nueva fase', body, footer);

    document.getElementById('color-row').addEventListener('click', (ev) => {
      const el = ev.target.closest('.color-opt');
      if (!el) return;
      document.getElementById('f-fdot').value = el.dataset.c;
      document.querySelectorAll('.color-opt').forEach(x => x.classList.toggle('selected', x === el));
    });
    document.getElementById('badge-row').addEventListener('click', (ev) => {
      const el = ev.target.closest('.badge-opt');
      if (!el) return;
      document.getElementById('f-fbadge').value = el.dataset.b;
      document.getElementById('f-fbadge-bg').value = el.dataset.bg;
      document.getElementById('f-fbadge-color').value = el.dataset.color;
      document.querySelectorAll('.badge-opt').forEach(x => x.classList.toggle('selected', x === el));
    });
    document.getElementById('btn-cancel-panel').addEventListener('click', cerrarPanel);
    document.getElementById('btn-save-fase').addEventListener('click', () => guardarFase(proy.id, fid || ''));
    if (f) {
      document.getElementById('btn-del-fase').addEventListener('click', () => eliminarFase(proy.id, f.id));
    }
  }

  function guardarFase(pid, fid) {
    const title = document.getElementById('f-ftitle').value.trim();
    if (!title) { toast('Escribe un título para la fase', 'error'); return; }
    const proy = state.proyectos.find(x => x.id === pid);
    if (!proy) return;
    const now = CRMStorage.nowISO();
    const data = {
      title,
      time:       document.getElementById('f-ftime').value.trim(),
      dot:        document.getElementById('f-fdot').value,
      badge:      document.getElementById('f-fbadge').value,
      badgeBg:    document.getElementById('f-fbadge-bg').value,
      badgeColor: document.getElementById('f-fbadge-color').value,
      updatedAt:  now,
    };
    if (fid) {
      const f = proy.fases.find(x => x.id === fid);
      if (f) Object.assign(f, data);
    } else {
      const newId = genId();
      proy.fases.push({ id: newId, order: proy.fases.length, sections: [], ...data });
      openPhases['pb_' + newId] = true;
    }
    proy.updatedAt = now;
    persistLocal();
    cerrarPanel();
    renderAll();
    toast(fid ? 'Fase actualizada' : 'Fase creada');
  }

  function eliminarFase(pid, fid) {
    cerrarPanel();
    confirmar('Eliminar fase', 'Se eliminarán todas las tareas de esta fase. ¿Continuar?', () => {
      const proy = state.proyectos.find(x => x.id === pid);
      if (!proy) return;
      const now = CRMStorage.nowISO();
      const target = proy.fases.find(f => f.id === fid);
      state.meta.deleted.fases[fid] = now;
      if (target) {
        (target.sections || []).forEach(s => {
          (s.tasks || []).forEach(t => { state.meta.deleted.tasks[t.id] = now; });
        });
      }
      proy.fases = proy.fases.filter(x => x.id !== fid);
      proy.fases.forEach((f, idx) => { f.order = idx; });
      proy.updatedAt = now;
      persistLocal();
      renderAll();
      toast('Fase eliminada', 'error');
    });
  }

  /* =========================================================
     CRUD TAREA
     ========================================================= */
  function abrirPanelTarea(pid, fid, secLabel, tid) {
    const proy = state.proyectos.find(x => x.id === pid);
    const fase = proy?.fases.find(x => x.id === fid);
    if (!fase) return;
    let tarea = null, seccion = null;
    if (tid) {
      seccion = fase.sections.find(s => s.tasks.some(t => t.id === tid));
      tarea   = seccion ? seccion.tasks.find(t => t.id === tid) : null;
    }
    const selTagIdx = tarea ? Math.max(0, TAG_COLORS.findIndex(c => c.bg === tarea.tagBg)) : 0;
    const body = `
      <div class="field"><label>Descripción de la tarea</label><textarea id="f-ttext" placeholder="Detalla el requerimiento...">${tarea ? escHtml(tarea.text) : ''}</textarea></div>
      <div class="field"><label>Notas adicionales (opcional)</label><textarea id="f-tnote" placeholder="Contexto, links, referencias...">${tarea ? escHtml(tarea.note || '') : ''}</textarea></div>
      <div class="field"><label>Grupo / Sección</label><input id="f-tsec" type="text" value="${tarea ? (seccion ? escHtml(seccion.label) : '') : escHtml(secLabel || '')}" placeholder="Ej: Backend, Frontend, Testing"></div>
      <div class="field"><label>Etiqueta (tag)</label><input id="f-ttag" type="text" maxlength="16" value="${tarea ? escHtml(tarea.tag) : ''}" placeholder="Ej: Backend"></div>
      <div class="field">
        <label>Color de la etiqueta</label>
        <div class="tag-colors-preview" id="tag-color-row">
          ${TAG_COLORS.map((c, i) => `<div class="tag-c${i === selTagIdx ? ' selected' : ''}" style="background:${c.bg};border-color:${i === selTagIdx ? c.color : 'transparent'}" data-i="${i}"></div>`).join('')}
        </div>
        <input type="hidden" id="f-ttagbg" value="${tarea ? tarea.tagBg : TAG_COLORS[0].bg}">
        <input type="hidden" id="f-ttagcolor" value="${tarea ? tarea.tagColor : TAG_COLORS[0].color}">
      </div>
      <div class="field"><label>Fecha límite (opcional)</label><input id="f-tfecha" type="date" value="${tarea ? tarea.fecha || '' : ''}"></div>
      ${tarea ? `<div class="sep"></div><button class="btn-full danger-ghost" id="btn-del-tarea" type="button"><i class="ti ti-trash"></i> Eliminar tarea</button>` : ''}
    `;
    const footer = `
      <button class="btn-full ghost" id="btn-cancel-panel" type="button">Cancelar</button>
      <button class="btn-full primary" id="btn-save-tarea" type="button"><i class="ti ti-check"></i> ${tarea ? 'Guardar cambios' : 'Agregar tarea'}</button>
    `;
    abrirPanel(tarea ? 'Editar tarea' : 'Nueva tarea', body, footer);

    document.getElementById('tag-color-row').addEventListener('click', (ev) => {
      const el = ev.target.closest('.tag-c');
      if (!el) return;
      const idx = Number(el.dataset.i);
      const c = TAG_COLORS[idx];
      document.getElementById('f-ttagbg').value = c.bg;
      document.getElementById('f-ttagcolor').value = c.color;
      document.querySelectorAll('.tag-c').forEach(x => {
        const i = Number(x.dataset.i);
        x.classList.toggle('selected', i === idx);
        x.style.borderColor = i === idx ? TAG_COLORS[i].color : 'transparent';
      });
    });
    document.getElementById('btn-cancel-panel').addEventListener('click', cerrarPanel);
    document.getElementById('btn-save-tarea').addEventListener('click', () => guardarTarea(pid, fid, tid || ''));
    if (tarea) {
      document.getElementById('btn-del-tarea').addEventListener('click', () => eliminarTarea(pid, fid, tarea.id));
    }
  }

  function guardarTarea(pid, fid, tid) {
    const text = document.getElementById('f-ttext').value.trim();
    if (!text) { toast('Escribe la descripción de la tarea', 'error'); return; }
    const proy = state.proyectos.find(x => x.id === pid);
    const fase = proy?.fases.find(x => x.id === fid);
    if (!fase) return;

    const now = CRMStorage.nowISO();
    const secLabel = (document.getElementById('f-tsec').value || 'General').trim() || 'General';
    const tagRaw   = document.getElementById('f-ttag').value.trim();
    const data = {
      text,
      note:      document.getElementById('f-tnote').value.trim(),
      tag:       tagRaw || secLabel.substring(0, 12),
      tagBg:     document.getElementById('f-ttagbg').value,
      tagColor:  document.getElementById('f-ttagcolor').value,
      fecha:     document.getElementById('f-tfecha').value,
      updatedAt: now,
    };

    if (tid) {
      let oldSec = null;
      fase.sections.forEach(s => {
        const idx = s.tasks.findIndex(t => t.id === tid);
        if (idx > -1) { oldSec = s; s.tasks.splice(idx, 1); }
      });
      if (oldSec && oldSec.tasks.length === 0) fase.sections = fase.sections.filter(s => s !== oldSec);
      let sec = fase.sections.find(s => s.label.toLowerCase() === secLabel.toLowerCase());
      if (!sec) { sec = { label: secLabel, tasks: [] }; fase.sections.push(sec); }
      sec.tasks.push({ id: tid, order: sec.tasks.length, ...data });
      sec.tasks.forEach((t, i) => { t.order = i; });
    } else {
      let sec = fase.sections.find(s => s.label.toLowerCase() === secLabel.toLowerCase());
      if (!sec) { sec = { label: secLabel, tasks: [] }; fase.sections.push(sec); }
      sec.tasks.push({ id: genId(), order: sec.tasks.length, ...data });
    }
    fase.updatedAt = now;
    proy.updatedAt = now;
    persistLocal();
    cerrarPanel();
    renderAll();
    toast(tid ? 'Tarea actualizada' : 'Tarea agregada');
  }

  function eliminarTarea(pid, fid, tid) {
    cerrarPanel();
    confirmar('Eliminar tarea', 'Esta acción no se puede deshacer.', () => {
      const proy = state.proyectos.find(x => x.id === pid);
      const fase = proy?.fases.find(x => x.id === fid);
      if (!fase) return;
      const now = CRMStorage.nowISO();
      fase.sections.forEach(s => {
        s.tasks = s.tasks.filter(t => t.id !== tid);
        s.tasks.forEach((t, i) => { t.order = i; });
      });
      fase.sections = fase.sections.filter(s => s.tasks.length > 0);
      state.meta.deleted.tasks[tid] = now;
      delete state.meta.taskStates[tid];
      fase.updatedAt = now;
      proy.updatedAt = now;
      persistLocal();
      renderAll();
      toast('Tarea eliminada', 'error');
    });
  }

  /* =========================================================
     DRAG & DROP REORDENAR FASES Y TAREAS (1.1)
     ========================================================= */
  function reorderPhase(pid, fromFid, toFid) {
    if (!fromFid || !toFid || fromFid === toFid) return;
    const proy = state.proyectos.find(p => p.id === pid);
    if (!proy) return;
    const fromIdx = proy.fases.findIndex(f => f.id === fromFid);
    const toIdx   = proy.fases.findIndex(f => f.id === toFid);
    if (fromIdx < 0 || toIdx < 0) return;

    const now = CRMStorage.nowISO();
    const [moved] = proy.fases.splice(fromIdx, 1);
    proy.fases.splice(toIdx, 0, moved);
    proy.fases.forEach((f, idx) => {
      f.order = idx;
      f.updatedAt = now;
    });
    proy.updatedAt = now;
    persistLocal();
    renderProjectView();
    toast('Orden de fases actualizado');
  }

  function moveOrReorderTask(pid, fid, fromTid, targetSecLabel, beforeTid = null) {
    if (!fromTid || fromTid === beforeTid) return;
    const proy = state.proyectos.find(p => p.id === pid);
    const fase = proy?.fases.find(f => f.id === fid);
    if (!fase) return;

    let movingTask = null;
    let sourceSec  = null;
    for (const sec of fase.sections) {
      const idx = sec.tasks.findIndex(t => t.id === fromTid);
      if (idx > -1) {
        sourceSec = sec;
        [movingTask] = sec.tasks.splice(idx, 1);
        break;
      }
    }
    if (!movingTask) return;

    let targetSec = fase.sections.find(s => s.label === targetSecLabel);
    if (!targetSec) {
      targetSec = { label: targetSecLabel, tasks: [] };
      fase.sections.push(targetSec);
    }

    if (beforeTid) {
      const targetIdx = targetSec.tasks.findIndex(t => t.id === beforeTid);
      if (targetIdx > -1) targetSec.tasks.splice(targetIdx, 0, movingTask);
      else targetSec.tasks.push(movingTask);
    } else {
      targetSec.tasks.push(movingTask);
    }

    const now = CRMStorage.nowISO();
    if (sourceSec && sourceSec.tasks.length === 0) {
      fase.sections = fase.sections.filter(s => s !== sourceSec);
    }
    fase.sections.forEach(s => {
      s.tasks.forEach((t, idx) => {
        t.order = idx;
        t.updatedAt = now;
      });
    });
    fase.updatedAt = now;
    proy.updatedAt = now;
    persistLocal();
    renderProjectView();
    toast('Tarea reordenada');
  }

  /* =========================================================
     ESTADÍSTICAS, PANEL HOY Y DASHBOARD (1.3)
     ========================================================= */
  function proyectoStats(p) {
    let total = 0, done = 0, inprog = 0;
    (p.fases || []).forEach(f => (f.sections || []).forEach(s => (s.tasks || []).forEach(tk => {
      total++;
      if (state.checked[tk.id]) done++;
      else if (state.inprogress[tk.id]) inprog++;
    })));
    return { total, done, inprog, pending: total - done - inprog, pct: total ? Math.round((done / total) * 100) : 0 };
  }

  function faseStats(f) {
    let t = 0, d = 0;
    (f.sections || []).forEach(s => (s.tasks || []).forEach(tk => {
      t++;
      if (state.checked[tk.id]) d++;
    }));
    return { t, d, pct: t ? Math.round((d / t) * 100) : 0 };
  }

  function collectTodayBuckets() {
    const today = localTodayISO();
    const limit7 = addDaysISO(today, 7);
    const overdue = [], dueToday = [], upcoming = [];

    state.proyectos.filter(p => !p.archived).forEach(p => {
      (p.fases || []).forEach(f => {
        (f.sections || []).forEach(s => {
          (s.tasks || []).forEach(tk => {
            if (!tk.fecha || state.checked[tk.id]) return;
            const entry = {
              task: tk, proyId: p.id, proyNombre: p.nombre,
              faseId: f.id, faseTitle: f.title, faseDot: f.dot, secLabel: s.label,
            };
            if (tk.fecha < today) overdue.push(entry);
            else if (tk.fecha === today) dueToday.push(entry);
            else if (tk.fecha <= limit7) upcoming.push(entry);
          });
        });
      });
    });

    overdue.sort((a, b) => a.task.fecha.localeCompare(b.task.fecha));
    upcoming.sort((a, b) => a.task.fecha.localeCompare(b.task.fecha));
    return { today, overdue, dueToday, upcoming };
  }

  function renderDashboardView() {
    const area = document.getElementById('content-area');
    const today = localTodayISO();
    const activeProjs = state.proyectos.filter(p => !p.archived);
    const archivedProjs = state.proyectos.filter(p => p.archived);

    let totalTasks = 0, doneTasks = 0, inprogTasks = 0;
    const tagStats = new Map();
    const taskProjectMap = new Map();

    activeProjs.forEach(p => {
      (p.fases || []).forEach(f => (f.sections || []).forEach(s => (s.tasks || []).forEach(tk => {
        totalTasks++;
        taskProjectMap.set(tk.id, p.id);
        const isDone = !!state.checked[tk.id];
        if (isDone) doneTasks++;
        else if (state.inprogress[tk.id]) inprogTasks++;

        const tagKey = (tk.tag || 'Sin etiqueta').trim();
        if (!tagStats.has(tagKey)) {
          tagStats.set(tagKey, { label: tagKey, bg: tk.tagBg || '#e2e8f0', color: tk.tagColor || '#334155', total: 0, done: 0 });
        }
        const st = tagStats.get(tagKey);
        st.total++;
        if (isDone) st.done++;
      })));
    });

    // Velocidad semanal (últimas 4 semanas usando completedAt)
    const nowMs = Date.now();
    const weekMs = 7 * 86400000;
    const weeklyCounts = [0, 0, 0, 0]; // [hace 3 sem, hace 2 sem, sem pasada, esta semana]
    const perProjVelocity = new Map();

    Object.entries(state.meta.taskStates || {}).forEach(([tid, st]) => {
      if (!st?.checked || !st.completedAt || st.completedAt === CRMStorage.EPOCH) return;
      const dt = Date.parse(st.completedAt);
      if (Number.isNaN(dt)) return;
      const ageMs = nowMs - dt;
      if (ageMs >= 0 && ageMs < 4 * weekMs) {
        const wIdx = 3 - Math.floor(ageMs / weekMs);
        if (wIdx >= 0 && wIdx < 4) weeklyCounts[wIdx]++;
        const pid = taskProjectMap.get(tid);
        if (pid) perProjVelocity.set(pid, (perProjVelocity.get(pid) || 0) + 1);
      }
    });

    const total28d = weeklyCounts.reduce((a, b) => a + b, 0);
    const avgPerWeek = +(total28d / 4).toFixed(1);
    const maxWeek = Math.max(1, ...weeklyCounts);
    const globalPct = totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 0;

    function estimateClosure(p, st) {
      const rem = st.total - st.done;
      if (st.total === 0) return 'Sin tareas';
      if (rem === 0) return 'Completado';
      // 1) Si tiene velocidad propia en 28 días, estimar por ritmo
      const completed28 = perProjVelocity.get(p.id) || 0;
      const ratePerDay = completed28 > 0 ? (completed28 / 28) : (total28d > 0 ? (total28d / 28) : 0);
      if (ratePerDay > 0) {
        const days = Math.ceil(rem / ratePerDay);
        return `~${formatFecha(addDaysISO(today, days))} (${days}d)`;
      }
      // 2) Fallback: fecha límite más lejana entre tareas pendientes
      let latestDate = '';
      (p.fases || []).forEach(f => (f.sections || []).forEach(s => (s.tasks || []).forEach(tk => {
        if (!state.checked[tk.id] && tk.fecha && tk.fecha > latestDate) latestDate = tk.fecha;
      })));
      return latestDate ? `Meta ${formatFecha(latestDate)}` : 'Sin ritmo aún';
    }

    const weekLabels = ['Hace 3 sem', 'Hace 2 sem', 'Sem. pasada', 'Esta semana'];
    const tagList = [...tagStats.values()].sort((a, b) => b.total - a.total).slice(0, 7);

    const rowsHTML = activeProjs.length
      ? activeProjs.map(p => {
          const st = proyectoStats(p);
          const color = st.pct === 100 ? '#16a34a' : st.pct > 60 ? '#0284c7' : st.pct > 30 ? '#f59e0b' : '#94a3b8';
          return `
            <tr>
              <td>
                <button class="today-proj-link" data-action="open-proj" data-pid="${escHtml(p.id)}" type="button">${escHtml(p.nombre)}</button>
                <div style="font-size:11px;color:var(--text-3);margin-top:2px">${escHtml(p.cliente || '')}</div>
              </td>
              <td>
                <div class="mini-bar"><div class="mini-fill" style="width:${st.pct}%;background:${color}"></div></div>
                <strong>${st.pct}%</strong>
              </td>
              <td>${st.done}/${st.total}</td>
              <td>${st.inprog}</td>
              <td style="font-size:12px;color:var(--text-2)">${escHtml(estimateClosure(p, st))}</td>
              <td>
                <a class="btn-sm" href="crm_reporte.html?id=${encodeURIComponent(p.id)}" target="_blank" title="Generar reporte PDF">
                  <i class="ti ti-file-type-pdf"></i> Reporte
                </a>
              </td>
            </tr>
          `;
        }).join('')
      : `<tr><td colspan="6" style="text-align:center;color:var(--text-3);padding:20px">No hay proyectos activos.</td></tr>`;

    area.innerHTML = `
      <div class="view-card">
        <div class="view-title-row">
          <div>
            <div class="view-title"><i class="ti ti-chart-bar" style="color:var(--blue)"></i> Dashboard y Estadísticas</div>
            <div class="view-sub">${activeProjs.length} activos · ${archivedProjs.length} archivados</div>
          </div>
          <a class="btn-sm" href="crm_kanban.html"><i class="ti ti-layout-kanban"></i> Ver Kanban</a>
        </div>
        <div class="kpi-grid">
          <div class="kpi-box blue"><div class="kpi-num">${globalPct}%</div><div class="kpi-lbl">Progreso global (${doneTasks}/${totalTasks})</div></div>
          <div class="kpi-box green"><div class="kpi-num">${weeklyCounts[3]}</div><div class="kpi-lbl">Cerradas esta semana</div></div>
          <div class="kpi-box amber"><div class="kpi-num">${inprogTasks}</div><div class="kpi-lbl">En progreso ahora</div></div>
          <div class="kpi-box"><div class="kpi-num" style="color:var(--purple)">${avgPerWeek}/sem</div><div class="kpi-lbl">Velocidad promedio (4 sem)</div></div>
        </div>
      </div>

      <div class="dash-grid">
        <div class="dash-panel">
          <h3><i class="ti ti-trending-up" style="color:var(--blue)"></i> Velocidad semanal (tareas cerradas)</h3>
          <div class="vel-bars">
            ${weeklyCounts.map((c, i) => `
              <div class="vel-col">
                <span class="vel-val">${c}</span>
                <div class="vel-bar" style="height:${Math.max(8, Math.round((c / maxWeek) * 84))}px"></div>
                <span class="vel-lbl">${weekLabels[i]}</span>
              </div>
            `).join('')}
          </div>
        </div>

        <div class="dash-panel">
          <h3><i class="ti ti-tags" style="color:var(--purple)"></i> Distribución por etiqueta</h3>
          ${tagList.length ? tagList.map(t => {
            const p = t.total ? Math.round((t.done / t.total) * 100) : 0;
            return `
              <div class="tag-stat-row">
                <span class="task-tag" style="background:${escHtml(t.bg)};color:${escHtml(t.color)};min-width:74px;text-align:center">${escHtml(t.label)}</span>
                <div class="tag-stat-bar"><div class="tag-stat-fill" style="width:${p}%;background:${escHtml(t.color)}"></div></div>
                <span style="font-size:11px;color:var(--text-2);min-width:48px;text-align:right">${t.done}/${t.total}</span>
              </div>
            `;
          }).join('') : '<p style="font-size:12px;color:var(--text-3)">Crea tareas con etiquetas para ver estadísticas aquí.</p>'}
        </div>
      </div>

      <div class="dash-panel">
        <h3><i class="ti ti-folders" style="color:var(--green)"></i> Resumen y cierre estimado por proyecto</h3>
        <div style="overflow-x:auto">
          <table class="proj-table">
            <thead>
              <tr>
                <th>Proyecto</th>
                <th>Avance</th>
                <th>Tareas</th>
                <th>En curso</th>
                <th>Cierre estimado</th>
                <th>Acción</th>
              </tr>
            </thead>
            <tbody>${rowsHTML}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  /* =========================================================
     VISTA EQUIPO Y ROLES (2.2 — SOLO ADMIN)
     ========================================================= */
  async function renderTeamView() {
    const area = document.getElementById('content-area');
    if (!isAdmin) {
      area.innerHTML = `<div class="empty-state"><i class="ti ti-lock"></i><p>Esta sección es exclusiva para administradores (admin).</p></div>`;
      return;
    }

    area.innerHTML = `
      <div class="view-card">
        <div class="view-title-row">
          <div>
            <div class="view-title"><i class="ti ti-users-group" style="color:var(--green)"></i> Equipo y Roles</div>
            <div class="view-sub">Comparte este workspace en MongoDB Atlas con tu equipo</div>
          </div>
        </div>
        <p style="font-size:13px;color:var(--text-2);line-height:1.5;margin-bottom:14px">
          Los miembros que agregues aquí verán y sincronizarán los mismos proyectos en tiempo real.
          Los usuarios con rol <strong>staff</strong> pueden trabajar en fases, tareas y Kanban, pero no pueden eliminar proyectos, sobrescribir la nube ni administrar usuarios.
        </p>
        <div id="team-members-wrap"><p style="font-size:12px;color:var(--text-3)">Cargando miembros del equipo…</p></div>
      </div>

      <div class="view-card">
        <h3 style="font-size:14px;font-weight:600;margin-bottom:10px"><i class="ti ti-link" style="color:var(--purple)"></i> Vincular usuario ya registrado</h3>
        <p style="font-size:12px;color:var(--text-2);margin-bottom:12px">Si alguien ya creó su cuenta desde el login (por ejemplo <code style="font-family:var(--mono)">pedrotest@test.com</code>), ingresa su correo aquí para unirlo a tu equipo.</p>
        <form id="form-link-member" autocomplete="off">
          <div class="team-form">
            <div class="field"><label>Correo del usuario existente</label><input id="lk-email" type="email" required placeholder="pedrotest@test.com" autocomplete="off"></div>
            <div class="field"><label>Rol en tu equipo</label><select id="lk-rol"><option value="staff">Staff (colaborador)</option><option value="admin">Admin (control total)</option></select></div>
          </div>
          <div style="display:flex;justify-content:flex-end;margin-top:4px">
            <button class="btn-sm primary" id="btn-link-member" type="submit"><i class="ti ti-link"></i> Vincular a mi equipo</button>
          </div>
        </form>
      </div>

      <div class="view-card">
        <h3 style="font-size:14px;font-weight:600;margin-bottom:12px"><i class="ti ti-user-plus" style="color:var(--blue)"></i> Crear y agregar miembro nuevo</h3>
        <form id="form-add-member" autocomplete="off">
          <div class="team-form">
            <div class="field"><label>Nombre completo</label><input id="tm-nombre" type="text" required placeholder="Ej: Ana Torres" autocomplete="off"></div>
            <div class="field"><label>Rol</label><select id="tm-rol"><option value="staff">Staff (colaborador)</option><option value="admin">Admin (control total)</option></select></div>
            <div class="field"><label>Correo electrónico</label><input id="tm-email" type="email" required placeholder="ana@empresa.com" autocomplete="off"></div>
            <div class="field"><label>Contraseña inicial (mín. 6)</label><input id="tm-pass" type="password" required minlength="6" placeholder="••••••••" autocomplete="new-password"></div>
          </div>
          <div style="display:flex;justify-content:flex-end;margin-top:6px">
            <button class="btn-sm primary" id="btn-add-member" type="submit"><i class="ti ti-user-plus"></i> Crear y agregar al equipo</button>
          </div>
        </form>
      </div>
    `;

    const linkForm = document.getElementById('form-link-member');
    linkForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = document.getElementById('btn-link-member');
      btn.disabled = true;
      try {
        await MongoSync.linkTeamMember({
          email: document.getElementById('lk-email').value.trim(),
          rol:   document.getElementById('lk-rol').value,
        });
        toast('Usuario vinculado a tu equipo');
        linkForm.reset();
        loadTeamList();
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    const form = document.getElementById('form-add-member');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = document.getElementById('btn-add-member');
      btn.disabled = true;
      try {
        await MongoSync.addTeamMember({
          nombre:   document.getElementById('tm-nombre').value.trim(),
          email:    document.getElementById('tm-email').value.trim(),
          password: document.getElementById('tm-pass').value,
          rol:      document.getElementById('tm-rol').value,
        });
        toast('Miembro agregado al equipo');
        form.reset();
        loadTeamList();
      } catch (e) {
        toast(e.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    await loadTeamList();
  }

  async function loadTeamList() {
    const wrap = document.getElementById('team-members-wrap');
    if (!wrap) return;
    try {
      const res = await MongoSync.getTeam();
      const members = res.members || [];
      wrap.innerHTML = `
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;flex-wrap:wrap">
          <span style="font-size:11.5px;color:var(--text-2);font-family:var(--mono);background:#f1f5f9;padding:4px 9px;border-radius:6px;border:1px solid var(--border)">Workspace ID: <strong>${escHtml(res.workspaceId)}</strong></span>
          <button class="btn-sm" id="btn-copy-ws" type="button" style="font-size:11px;padding:4px 9px"><i class="ti ti-copy"></i> Copiar código</button>
        </div>
        <div class="team-list">
          ${members.map(m => {
            const isSelf = m.email === session.email;
            return `
              <div class="team-row">
                <div class="team-avatar">${escHtml((m.nombre || m.email).slice(0, 1).toUpperCase())}</div>
                <div class="team-info">
                  <div class="team-name">${escHtml(m.nombre || 'Sin nombre')} ${isSelf ? '<span style="font-size:10px;color:var(--blue)">(Tú)</span>' : ''}</div>
                  <div class="team-email">${escHtml(m.email)}</div>
                </div>
                <select class="btn-sm" data-action="change-role" data-email="${escHtml(m.email)}" ${isSelf ? 'disabled' : ''}>
                  <option value="admin" ${m.rol === 'admin' ? 'selected' : ''}>Admin</option>
                  <option value="staff" ${m.rol !== 'admin' ? 'selected' : ''}>Staff</option>
                </select>
                ${!isSelf ? `<button class="btn-sm" style="color:var(--red);border-color:#fca5a5" data-action="remove-member" data-email="${escHtml(m.email)}" type="button"><i class="ti ti-trash"></i></button>` : ''}
              </div>
            `;
          }).join('')}
        </div>
      `;

      const btnCopyWs = document.getElementById('btn-copy-ws');
      if (btnCopyWs) {
        btnCopyWs.addEventListener('click', () => {
          navigator.clipboard?.writeText(res.workspaceId).then(() => toast('Workspace ID copiado'));
        });
      }

      wrap.querySelectorAll('[data-action="change-role"]').forEach(sel => {
        sel.addEventListener('change', async () => {
          try {
            await MongoSync.updateTeamRole(sel.dataset.email, sel.value);
            toast('Rol actualizado');
          } catch (e) {
            toast(e.message, 'error');
            loadTeamList();
          }
        });
      });

      wrap.querySelectorAll('[data-action="remove-member"]').forEach(btn => {
        btn.addEventListener('click', () => {
          confirmar('Quitar miembro', `¿Eliminar a ${btn.dataset.email} del equipo? Su sesión se cerrará inmediatamente.`, async () => {
            try {
              await MongoSync.removeTeamMember(btn.dataset.email);
              toast('Miembro eliminado', 'error');
              loadTeamList();
            } catch (e) {
              toast(e.message, 'error');
            }
          });
        });
      });
    } catch (e) {
      const needLogin = e.status === 401;
      wrap.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 14px;border-radius:8px;background:var(--red-light);color:var(--red);font-size:12.5px">
          <span>${escHtml(e.message)}</span>
          ${needLogin ? `<a class="btn-sm primary" href="crm_login.html"><i class="ti ti-login"></i> Iniciar sesión</a>` : ''}
        </div>
      `;
    }
  }

  /* =========================================================
     PANEL HOY VIEW
     ========================================================= */
  function renderTodayView() {
    const area = document.getElementById('content-area');
    const { today, overdue, dueToday, upcoming } = collectTodayBuckets();
    const fechaHumana = new Date().toLocaleDateString('es-PE', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    });

    function renderGroup(title, icon, cls, items, emptyMsg) {
      const rows = !items.length
        ? `<div style="padding:18px;text-align:center;font-size:12px;color:var(--text-3)">${escHtml(emptyMsg)}</div>`
        : items.map(item => {
            const tk = item.task;
            const isProg = !!state.inprogress[tk.id];
            const daysDiff = diffDays(tk.fecha, today);
            let dateBadge = '';
            if (daysDiff > 0) dateBadge = `<span class="overdue-pill">Vencida hace ${daysDiff}d (${formatFecha(tk.fecha)})</span>`;
            else if (daysDiff === 0) dateBadge = `<span class="task-date" style="color:var(--amber);font-weight:600"><i class="ti ti-calendar-event"></i> Hoy</span>`;
            else dateBadge = `<span class="upcoming-pill">En ${Math.abs(daysDiff)}d (${formatFecha(tk.fecha)})</span>`;

            return `
              <div class="today-item">
                <div class="task-check" data-action="toggle-task" data-tid="${escHtml(tk.id)}" title="Completar tarea"></div>
                <div class="task-info">
                  <div class="task-name">${escHtml(tk.text)}</div>
                  ${tk.note ? `<div class="task-note">${escHtml(tk.note)}</div>` : ''}
                  <div class="task-row">
                    <button class="today-proj-link" data-action="jump-proj" data-pid="${escHtml(item.proyId)}" data-fid="${escHtml(item.faseId)}" type="button">
                      <span style="width:6px;height:6px;border-radius:50%;background:${escHtml(item.faseDot)}"></span>
                      ${escHtml(item.proyNombre)} · ${escHtml(item.faseTitle.replace(/^Fase \d+ — /, ''))}
                    </button>
                    <span class="task-tag" style="background:${escHtml(tk.tagBg)};color:${escHtml(tk.tagColor)}">${escHtml(tk.tag)}</span>
                    <button class="today-prog-btn${isProg ? ' active' : ''}" data-action="toggle-inprog" data-tid="${escHtml(tk.id)}" type="button">
                      ${isProg ? 'En progreso' : 'Iniciar'}
                    </button>
                    ${dateBadge}
                  </div>
                </div>
                <button class="task-edit-btn" data-action="edit-task" data-pid="${escHtml(item.proyId)}" data-fid="${escHtml(item.faseId)}" data-sec="${escHtml(item.secLabel)}" data-tid="${escHtml(tk.id)}" title="Editar tarea" type="button">
                  <i class="ti ti-pencil"></i>
                </button>
              </div>
            `;
          }).join('');

      return `
        <div class="today-group">
          <div class="today-group-head ${cls}"><i class="ti ${icon}"></i><span>${escHtml(title)}</span><span class="today-group-count">${items.length}</span></div>
          ${rows}
        </div>
      `;
    }

    area.innerHTML = `
      <div class="view-card">
        <div class="view-title-row">
          <div>
            <div class="view-title"><i class="ti ti-sun" style="color:#f59e0b"></i> Panel de Hoy</div>
            <div class="view-sub">${escHtml(fechaHumana)}</div>
          </div>
          <a class="btn-sm" href="crm_kanban.html"><i class="ti ti-layout-kanban"></i> Abrir Kanban</a>
        </div>
        <div class="kpi-grid cols-3">
          <div class="kpi-box red"><div class="kpi-num">${overdue.length}</div><div class="kpi-lbl">Vencidas</div></div>
          <div class="kpi-box amber"><div class="kpi-num">${dueToday.length}</div><div class="kpi-lbl">Vencen hoy</div></div>
          <div class="kpi-box blue"><div class="kpi-num">${upcoming.length}</div><div class="kpi-lbl">Próximos 7 días</div></div>
        </div>
      </div>
      ${renderGroup('Tareas vencidas', 'ti-alert-circle', 'red', overdue, '¡Genial! No tienes tareas vencidas.')}
      ${renderGroup('Vencen hoy', 'ti-calendar-event', 'amber', dueToday, 'Sin tareas pendientes con fecha de hoy.')}
      ${renderGroup('Próximos 7 días', 'ti-calendar-week', 'blue', upcoming, 'No hay tareas programadas para los próximos 7 días.')}
    `;
  }

  /* =========================================================
     SIDEBAR Y VISTA DE PROYECTO
     ========================================================= */
  function updateNavButtons() {
    const { overdue, dueToday } = collectTodayBuckets();
    const totalUrgent = overdue.length + dueToday.length;
    const badge = document.getElementById('today-badge');
    badge.textContent = String(totalUrgent);
    badge.className = 'side-badge' + (overdue.length ? ' has-overdue' : (dueToday.length ? ' has-today' : ''));

    document.getElementById('btn-view-today').classList.toggle('active', viewMode === 'today');
    document.getElementById('btn-view-dashboard').classList.toggle('active', viewMode === 'dashboard');
    const teamBtn = document.getElementById('btn-view-team');
    if (isAdmin && session.mode === 'cloud') {
      teamBtn.classList.remove('hidden');
      teamBtn.classList.toggle('active', viewMode === 'team');
    } else {
      teamBtn.classList.add('hidden');
    }

    const archivedCount = state.proyectos.filter(p => p.archived).length;
    document.getElementById('archived-count-lbl').textContent = showArchived ? 'Ver activos' : `Archivados (${archivedCount})`;
    document.getElementById('proj-list-lbl').textContent = showArchived ? 'Proyectos archivados' : 'Proyectos';
    document.getElementById('btn-toggle-archived').classList.toggle('active', showArchived);
  }

  function renderSidebar() {
    updateNavButtons();
    const ul = document.getElementById('proj-list');
    ul.innerHTML = '';
    const q = searchQ.toLowerCase();
    const list = state.proyectos.filter(p => !!p.archived === showArchived);

    if (!list.length) {
      ul.innerHTML = `<li style="padding:16px 12px;font-size:12px;color:#64748b;text-align:center">${showArchived ? 'No hay proyectos archivados' : 'Sin proyectos activos'}</li>`;
      return;
    }

    list.forEach(p => {
      if (q && !p.nombre.toLowerCase().includes(q) && !(p.cliente || '').toLowerCase().includes(q)) return;
      const st = proyectoStats(p);
      const li = document.createElement('li');
      li.className = 'proj-item' + (viewMode === 'project' && p.id === activo ? ' active' : '');
      li.dataset.pid = p.id;
      li.innerHTML = `
        <div class="proj-item-row">
          <span class="proj-item-name">${escHtml(p.nombre)}</span>
          <div class="proj-actions">
            <button class="btn-micro" data-action="edit-proj" data-pid="${escHtml(p.id)}" title="Editar" type="button"><i class="ti ti-pencil"></i></button>
          </div>
        </div>
        <div class="proj-item-meta">
          <span>${p.fases.length} fase${p.fases.length !== 1 ? 's' : ''}</span>
          <strong style="color:${st.pct === 100 ? '#4ade80' : 'inherit'}">${st.pct}%</strong>
        </div>
      `;
      ul.appendChild(li);
    });
  }

  function renderProjectView() {
    const area = document.getElementById('content-area');
    const visibleList = state.proyectos.filter(p => !!p.archived === showArchived);
    let p = state.proyectos.find(x => x.id === activo);
    if (!p || !!p.archived !== showArchived) {
      p = visibleList[0] || null;
      activo = p ? p.id : null;
    }

    if (!p) {
      area.innerHTML = `
        <div class="empty-state">
          <i class="ti ${showArchived ? 'ti-archive' : 'ti-layout-kanban'}"></i>
          <p>${showArchived ? 'No tienes proyectos archivados.' : 'Aún no tienes proyectos activos. Crea uno para comenzar.'}</p>
          ${!showArchived ? `<button class="btn-sm primary" data-action="new-proj" type="button"><i class="ti ti-plus"></i> Nuevo proyecto</button>` : ''}
        </div>
      `;
      return;
    }

    const today = localTodayISO();
    const st = proyectoStats(p);
    const barColor = st.pct === 100 ? '#16a34a' : st.pct > 60 ? '#0284c7' : st.pct > 30 ? '#f59e0b' : '#94a3b8';

    let fasesHTML = '';
    if (!p.fases.length) {
      fasesHTML = `
        <div class="empty-state">
          <i class="ti ti-git-fork"></i>
          <p>Este proyecto no tiene fases aún.<br>Crea la primera para empezar.</p>
          <button class="btn-sm primary" data-action="new-fase" type="button"><i class="ti ti-plus"></i> Crear primera fase</button>
        </div>
      `;
    } else {
      p.fases.forEach(f => {
        const { t, d, pct: fpct } = faseStats(f);
        const bodyId = 'pb_' + f.id;
        const isOpen = !!openPhases[bodyId];
        let secHTML = '';

        (f.sections || []).forEach(s => {
          secHTML += `<div class="section-branch" data-drop-sec="1" data-fid="${escHtml(f.id)}" data-sec="${escHtml(s.label)}"><div class="section-label"><i class="ti ti-folder" style="font-size:11px"></i>${escHtml(s.label)}</div>`;
          (s.tasks || []).forEach(tk => {
            const isDone = !!state.checked[tk.id];
            const isProg = !isDone && !!state.inprogress[tk.id];
            const isOverdue = tk.fecha && tk.fecha < today && !isDone;
            secHTML += `
              <div class="task" draggable="true" data-drag-task="1" data-pid="${escHtml(p.id)}" data-fid="${escHtml(f.id)}" data-sec="${escHtml(s.label)}" data-tid="${escHtml(tk.id)}">
                <span class="drag-handle" title="Arrastra para reordenar o mover de sección"><i class="ti ti-grip-vertical"></i></span>
                <div class="task-check${isDone ? ' done' : ''}" data-action="toggle-task" data-tid="${escHtml(tk.id)}" style="${isDone ? 'background:' + escHtml(f.dot) + ';border-color:transparent;' : ''}">
                  ${isDone ? '<i class="ti ti-check"></i>' : ''}
                </div>
                <div class="task-info">
                  <div class="task-name${isDone ? ' done' : ''}">${escHtml(tk.text)}</div>
                  ${tk.note ? `<div class="task-note">${escHtml(tk.note)}</div>` : ''}
                  <div class="task-row">
                    <span class="task-tag" style="background:${escHtml(tk.tagBg)};color:${escHtml(tk.tagColor)}">${escHtml(tk.tag)}</span>
                    ${isProg ? '<span class="task-tag" style="background:#fef3c7;color:#92400e">En progreso</span>' : ''}
                    ${tk.fecha ? `<span class="task-date${isOverdue ? ' overdue' : ''}"><i class="ti ti-calendar" style="font-size:10px"></i>${formatFecha(tk.fecha)}${isOverdue ? ' · Vencida' : ''}</span>` : ''}
                  </div>
                </div>
                <button class="task-edit-btn" data-action="edit-task" data-pid="${escHtml(p.id)}" data-fid="${escHtml(f.id)}" data-sec="${escHtml(s.label)}" data-tid="${escHtml(tk.id)}" title="Editar tarea" type="button">
                  <i class="ti ti-pencil"></i>
                </button>
              </div>
            `;
          });
          secHTML += `
            <div style="margin-top:6px">
              <button class="btn-sm" style="font-size:11px;padding:4px 10px" data-action="new-task" data-pid="${escHtml(p.id)}" data-fid="${escHtml(f.id)}" data-sec="${escHtml(s.label)}" type="button">
                <i class="ti ti-plus" style="font-size:11px"></i> Tarea en "${escHtml(s.label)}"
              </button>
            </div></div>
          `;
        });

        fasesHTML += `
          <div class="phase" draggable="true" data-drag-phase="1" data-pid="${escHtml(p.id)}" data-fid="${escHtml(f.id)}">
            <div class="phase-header" data-action="toggle-phase" data-body="${escHtml(bodyId)}">
              <span class="drag-handle" title="Arrastra para reordenar fase" onclick="event.stopPropagation()"><i class="ti ti-grip-vertical"></i></span>
              <div class="phase-dot" style="background:${escHtml(f.dot)}"></div>
              <div class="phase-title">${escHtml(f.title)}</div>
              ${f.time ? `<span class="phase-meta">${escHtml(f.time)}</span>` : ''}
              <span class="phase-badge" style="background:${escHtml(f.badgeBg)};color:${escHtml(f.badgeColor)}">${escHtml(f.badge)}</span>
              <div class="phase-acts">
                <button class="btn-micro" data-action="edit-fase" data-fid="${escHtml(f.id)}" title="Editar fase" style="color:var(--text-2)" type="button"><i class="ti ti-pencil"></i></button>
                <button class="btn-micro" data-action="new-task" data-pid="${escHtml(p.id)}" data-fid="${escHtml(f.id)}" data-sec="" title="Agregar tarea" style="color:var(--text-2)" type="button"><i class="ti ti-circle-plus"></i></button>
              </div>
              <i class="ti ti-chevron-down phase-chev${isOpen ? ' open' : ''}"></i>
            </div>
            <div class="phase-body${isOpen ? ' open' : ''}" id="${escHtml(bodyId)}">
              <div class="phase-prog-row">
                <span class="phase-prog-txt">${d}/${t} tareas</span>
                <div class="phase-prog-bar"><div class="phase-prog-fill" style="background:${escHtml(f.dot)};width:${fpct}%"></div></div>
                <span class="phase-prog-txt" style="font-weight:600;color:var(--text-1)">${fpct}%</span>
              </div>
              ${secHTML}
              <div style="margin-top:12px">
                <button class="btn-sm" data-action="new-task" data-pid="${escHtml(p.id)}" data-fid="${escHtml(f.id)}" data-sec="" type="button"><i class="ti ti-plus"></i> Nueva tarea en esta fase</button>
              </div>
            </div>
          </div>
        `;
      });
    }

    area.innerHTML = `
      ${p.archived ? `
        <div class="archived-banner">
          <span><i class="ti ti-archive"></i> Este proyecto está <strong>archivado</strong>.</span>
          <button class="btn-sm amber" data-action="toggle-archive" data-pid="${escHtml(p.id)}" type="button"><i class="ti ti-archive-off"></i> Restaurar</button>
        </div>
      ` : ''}
      <div class="proj-header">
        <div class="proj-header-top">
          <div>
            <div class="proj-title">${escHtml(p.nombre)}</div>
            <div class="proj-client">${escHtml(p.cliente)}</div>
          </div>
          <div class="header-actions">
            <a class="btn-sm" href="crm_reporte.html?id=${encodeURIComponent(p.id)}" target="_blank" title="Abrir reporte ejecutivo para PDF">
              <i class="ti ti-file-type-pdf" style="color:var(--red)"></i> Reporte PDF
            </a>
            <a class="btn-sm" href="crm_kanban.html"><i class="ti ti-layout-kanban"></i> Kanban</a>
            <button class="btn-sm${!p.archived && st.pct === 100 ? ' amber' : ''}" data-action="toggle-archive" data-pid="${escHtml(p.id)}" type="button">
              <i class="ti ${p.archived ? 'ti-archive-off' : 'ti-archive'}"></i> ${p.archived ? 'Restaurar' : 'Archivar'}
            </button>
            <button class="btn-sm" data-action="edit-proj" data-pid="${escHtml(p.id)}" type="button"><i class="ti ti-pencil"></i> Editar</button>
          </div>
        </div>
        <div class="progress-wrap">
          <div class="progress-label"><span>Progreso total (${st.done}/${st.total} tareas)</span><strong>${st.pct}%</strong></div>
          <div class="progress-bar-bg"><div class="progress-bar-fill" style="background:${barColor};width:${st.pct}%"></div></div>
        </div>
      </div>
      <div class="phases-wrap">${fasesHTML}</div>
      ${p.fases.length > 0 ? `<div class="dnd-hint"><i class="ti ti-grip-vertical"></i> Consejo: arrastra las fases o tareas desde el icono de puntos para reordenarlas o moverlas de sección.</div>` : ''}
      <button class="btn-add-phase" data-action="new-fase" type="button">
        <i class="ti ti-git-fork"></i> Agregar nueva fase a este proyecto
      </button>
    `;
  }

  function renderAll() {
    renderSidebar();
    if (viewMode === 'today') renderTodayView();
    else if (viewMode === 'dashboard') renderDashboardView();
    else if (viewMode === 'team') renderTeamView();
    else renderProjectView();
  }

  /* =========================================================
     EVENTOS DELEGADOS + DRAG & DROP
     ========================================================= */
  document.getElementById('btn-new-proj').addEventListener('click', () => abrirPanelProyecto());
  document.getElementById('btn-close-panel').addEventListener('click', cerrarPanel);
  document.getElementById('overlay').addEventListener('click', cerrarPanel);
  document.getElementById('confirm-cancel').addEventListener('click', cerrarConfirm);

  function closeMobileSidebar() {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebar-backdrop')?.classList.remove('show');
  }

  document.getElementById('btn-toggle-sidebar').addEventListener('click', () => {
    const sb = document.getElementById('sidebar');
    const isOpen = sb.classList.toggle('open');
    document.getElementById('sidebar-backdrop')?.classList.toggle('show', isOpen);
  });

  document.getElementById('sidebar-backdrop')?.addEventListener('click', closeMobileSidebar);
  document.getElementById('btn-mobile-new-proj')?.addEventListener('click', () => {
    closeMobileSidebar();
    abrirPanelProyecto();
  });

  document.getElementById('btn-view-today').addEventListener('click', () => {
    viewMode = 'today';
    closeMobileSidebar();
    renderAll();
  });

  document.getElementById('btn-view-dashboard').addEventListener('click', () => {
    viewMode = 'dashboard';
    closeMobileSidebar();
    renderAll();
  });

  document.getElementById('btn-view-team').addEventListener('click', () => {
    viewMode = 'team';
    closeMobileSidebar();
    renderAll();
  });

  document.getElementById('btn-toggle-archived').addEventListener('click', () => {
    showArchived = !showArchived;
    viewMode = 'project';
    const first = state.proyectos.find(p => !!p.archived === showArchived);
    activo = first ? first.id : null;
    renderAll();
  });

  document.getElementById('search-input').addEventListener('input', (ev) => {
    searchQ = ev.target.value;
    renderSidebar();
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    const payload = {
      proyectos:  state.proyectos,
      checked:    state.checked,
      inprogress: state.inprogress,
      exportedAt: CRMStorage.nowISO(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `sullana_crm_backup_${localTodayISO()}.json`;
    a.click();
    toast('Backup JSON exportado');
  });

  document.getElementById('proj-list').addEventListener('click', (ev) => {
    const editBtn = ev.target.closest('[data-action="edit-proj"]');
    if (editBtn) {
      ev.stopPropagation();
      abrirPanelProyecto(editBtn.dataset.pid);
      return;
    }
    const li = ev.target.closest('.proj-item');
    if (li) {
      activo = li.dataset.pid;
      viewMode = 'project';
      CRMStorage.setActivo(activo);
      closeMobileSidebar();
      renderAll();
    }
  });

  const contentArea = document.getElementById('content-area');

  contentArea.addEventListener('click', (ev) => {
    const actEl = ev.target.closest('[data-action]');
    if (!actEl) return;
    const act = actEl.dataset.action;

    if (act === 'toggle-task') {
      state = CRMStorage.toggleTaskChecked(actEl.dataset.tid);
      renderAll();
    } else if (act === 'toggle-inprog') {
      const tid = actEl.dataset.tid;
      state = CRMStorage.setTaskStatus(tid, { checked: false, inprogress: !state.inprogress[tid] });
      renderAll();
    } else if (act === 'jump-proj') {
      const targetP = state.proyectos.find(p => p.id === actEl.dataset.pid);
      showArchived = !!targetP?.archived;
      activo = actEl.dataset.pid;
      openPhases['pb_' + actEl.dataset.fid] = true;
      CRMStorage.setActivo(activo);
      CRMStorage.setOpenPhases(openPhases);
      viewMode = 'project';
      renderAll();
    } else if (act === 'open-proj') {
      const targetP = state.proyectos.find(p => p.id === actEl.dataset.pid);
      showArchived = !!targetP?.archived;
      activo = actEl.dataset.pid;
      CRMStorage.setActivo(activo);
      viewMode = 'project';
      renderAll();
    } else if (act === 'toggle-archive') {
      toggleArchiveProject(actEl.dataset.pid);
    } else if (act === 'new-proj') {
      abrirPanelProyecto();
    } else if (act === 'edit-proj') {
      abrirPanelProyecto(actEl.dataset.pid);
    } else if (act === 'new-fase') {
      abrirPanelFase();
    } else if (act === 'edit-fase') {
      ev.stopPropagation();
      abrirPanelFase(actEl.dataset.fid);
    } else if (act === 'new-task') {
      ev.stopPropagation();
      abrirPanelTarea(actEl.dataset.pid, actEl.dataset.fid, actEl.dataset.sec || '');
    } else if (act === 'edit-task') {
      ev.stopPropagation();
      abrirPanelTarea(actEl.dataset.pid, actEl.dataset.fid, actEl.dataset.sec || '', actEl.dataset.tid);
    } else if (act === 'toggle-phase') {
      const bodyId = actEl.dataset.body;
      openPhases[bodyId] = !openPhases[bodyId];
      CRMStorage.setOpenPhases(openPhases);
      renderProjectView();
    }
  });

  // Drag & drop delegado para tareas y fases
  function clearDropHighlights() {
    contentArea.querySelectorAll('.drag-over-phase,.drag-over-sec,.drag-over-task').forEach(el => {
      el.classList.remove('drag-over-phase', 'drag-over-sec', 'drag-over-task');
    });
  }

  contentArea.addEventListener('dragstart', (ev) => {
    const taskEl = ev.target.closest('[data-drag-task]');
    if (taskEl) {
      ev.stopPropagation();
      dragState = {
        type: 'task',
        pid: taskEl.dataset.pid,
        fid: taskEl.dataset.fid,
        sec: taskEl.dataset.sec,
        tid: taskEl.dataset.tid,
      };
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', taskEl.dataset.tid);
      setTimeout(() => taskEl.classList.add('dragging'), 0);
      return;
    }
    const phaseEl = ev.target.closest('[data-drag-phase]');
    if (phaseEl) {
      dragState = {
        type: 'phase',
        pid: phaseEl.dataset.pid,
        fid: phaseEl.dataset.fid,
      };
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', phaseEl.dataset.fid);
      setTimeout(() => phaseEl.classList.add('dragging'), 0);
    }
  });

  contentArea.addEventListener('dragend', () => {
    contentArea.querySelectorAll('.dragging').forEach(el => el.classList.remove('dragging'));
    clearDropHighlights();
    dragState = null;
  });

  contentArea.addEventListener('dragover', (ev) => {
    if (!dragState) return;
    if (dragState.type === 'task') {
      const targetTask = ev.target.closest('[data-drag-task]');
      if (targetTask && targetTask.dataset.fid === dragState.fid && targetTask.dataset.tid !== dragState.tid) {
        ev.preventDefault();
        clearDropHighlights();
        targetTask.classList.add('drag-over-task');
        return;
      }
      const targetSec = ev.target.closest('[data-drop-sec]');
      if (targetSec && targetSec.dataset.fid === dragState.fid) {
        ev.preventDefault();
        clearDropHighlights();
        targetSec.classList.add('drag-over-sec');
      }
    } else if (dragState.type === 'phase') {
      const targetPhase = ev.target.closest('[data-drag-phase]');
      if (targetPhase && targetPhase.dataset.pid === dragState.pid && targetPhase.dataset.fid !== dragState.fid) {
        ev.preventDefault();
        clearDropHighlights();
        targetPhase.classList.add('drag-over-phase');
      }
    }
  });

  contentArea.addEventListener('drop', (ev) => {
    if (!dragState) return;
    clearDropHighlights();

    if (dragState.type === 'task') {
      const targetTask = ev.target.closest('[data-drag-task]');
      if (targetTask && targetTask.dataset.fid === dragState.fid) {
        ev.preventDefault();
        moveOrReorderTask(dragState.pid, dragState.fid, dragState.tid, targetTask.dataset.sec, targetTask.dataset.tid);
        dragState = null;
        return;
      }
      const targetSec = ev.target.closest('[data-drop-sec]');
      if (targetSec && targetSec.dataset.fid === dragState.fid) {
        ev.preventDefault();
        moveOrReorderTask(dragState.pid, dragState.fid, dragState.tid, targetSec.dataset.sec, null);
        dragState = null;
      }
    } else if (dragState.type === 'phase') {
      const targetPhase = ev.target.closest('[data-drag-phase]');
      if (targetPhase && targetPhase.dataset.pid === dragState.pid) {
        ev.preventDefault();
        reorderPhase(dragState.pid, dragState.fid, targetPhase.dataset.fid);
        dragState = null;
      }
    }
  });

  // Actualización en vivo cuando llegan cambios de MongoDB Atlas u otra pestaña
  CRMStorage.onChange(({ source, state: nextState }) => {
    if (source === 'local') return;
    state = nextState;
    if (viewMode !== 'team') renderAll();
    if (source === 'remote') toast('Datos actualizados desde MongoDB Atlas');
  });

  CRMAuth.mostrarUsuario('user-box');
  renderAll();
})();
