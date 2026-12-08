/**
 * js/crm_importar.js — Importador JSON en 4 pasos conectado a CRMStorage + MongoSync
 */

(function () {
  if (!CRMAuth.requireAuth()) return;

  let jsonData    = null;
  let mergeMode   = 'merge';
  let planPreview = [];

  function escH(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function mostrarOk(data) {
    const bar = document.getElementById('val-bar');
    const totalFases = data.proyectos.reduce((a, p) => a + (p.fases?.length || 0), 0);
    const totalTareas = data.proyectos.reduce((a, p) => a + (p.fases || []).reduce((b, f) => b + (f.sections || []).reduce((c, s) => c + (s.tasks?.length || 0), 0), 0), 0);
    bar.className = 'validation-bar ok show';
    document.getElementById('val-icon').className = 'ti ti-circle-check';
    document.getElementById('val-title').textContent = 'Archivo válido — listo para importar';
    document.getElementById('val-detail').textContent = `${data.proyectos.length} proyecto(s) · ${totalFases} fase(s) · ${totalTareas} tarea(s) encontradas`;
  }

  function mostrarWarn(errores) {
    const bar = document.getElementById('val-bar');
    bar.className = 'validation-bar warn show';
    document.getElementById('val-icon').className = 'ti ti-alert-triangle';
    document.getElementById('val-title').textContent = 'El archivo tiene problemas de estructura';
    document.getElementById('val-detail').innerHTML = '<ul>' + errores.map(e => `<li>${escH(e)}</li>`).join('') + '</ul>';
  }

  function mostrarError(msg) {
    const bar = document.getElementById('val-bar');
    bar.className = 'validation-bar err show';
    document.getElementById('val-icon').className = 'ti ti-circle-x';
    document.getElementById('val-title').textContent = 'Error al leer el archivo';
    document.getElementById('val-detail').textContent = msg;
  }

  function ocultarValidacion() {
    document.getElementById('val-bar').classList.remove('show');
  }

  function validarEstructura(data) {
    const errs = [];
    if (!data || typeof data !== 'object') {
      errs.push('El archivo no contiene un objeto JSON válido.');
      return errs;
    }
    if (!Array.isArray(data.proyectos)) {
      errs.push('Falta el campo "proyectos" (array).');
    } else {
      data.proyectos.forEach((p, i) => {
        if (!p.id)     errs.push(`Proyecto #${i + 1}: falta campo "id".`);
        if (!p.nombre) errs.push(`Proyecto #${i + 1}: falta campo "nombre".`);
        if (!Array.isArray(p.fases)) errs.push(`Proyecto "${p.nombre || i}": campo "fases" debe ser un array.`);
      });
    }
    if (data.checked !== undefined && typeof data.checked !== 'object') {
      errs.push('El campo "checked" debe ser un objeto.');
    }
    return errs;
  }

  function procesarJSON(raw) {
    try {
      const data = JSON.parse(raw);
      const errores = validarEstructura(data);
      if (errores.length) {
        mostrarWarn(errores);
        jsonData = null;
        document.getElementById('btn-step2').disabled = true;
      } else {
        jsonData = data;
        mostrarOk(data);
        document.getElementById('btn-step2').disabled = false;
      }
    } catch (e) {
      mostrarError('JSON inválido: ' + e.message.substring(0, 80));
      jsonData = null;
      document.getElementById('btn-step2').disabled = true;
    }
  }

  function leerArchivo(file) {
    if (file.size > 5 * 1024 * 1024) {
      mostrarError('El archivo supera el límite de 5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = ev => procesarJSON(ev.target.result);
    reader.readAsText(file);
  }

  function construirPlan() {
    const actuales = CRMStorage.getState(false).proyectos;
    planPreview = [];

    if (mergeMode === 'overwrite') {
      jsonData.proyectos.forEach(p => planPreview.push({ proj: p, action: 'replace', fasesNuevas: p.fases.length, fasesExistentes: 0 }));
      return;
    }

    jsonData.proyectos.forEach(p => {
      const existe = actuales.find(a => a.id === p.id);
      if (!existe) {
        planPreview.push({ proj: p, action: 'new', fasesNuevas: p.fases.length, fasesExistentes: 0 });
      } else if (mergeMode === 'skip') {
        planPreview.push({ proj: p, action: 'skip', fasesNuevas: 0, fasesExistentes: existe.fases.length });
      } else if (mergeMode === 'replace') {
        planPreview.push({ proj: p, action: 'replace', fasesNuevas: p.fases.length, fasesExistentes: existe.fases.length });
      } else {
        const fasesNuevas = p.fases.filter(f => !existe.fases.find(ef => ef.id === f.id));
        planPreview.push({ proj: p, action: 'merge', fasesNuevas: fasesNuevas.length, fasesExistentes: existe.fases.length });
      }
    });
  }

  function renderPreview() {
    const n  = planPreview.filter(x => x.action === 'new').length;
    const m  = planPreview.filter(x => x.action === 'merge').length;
    const sk = planPreview.filter(x => x.action === 'skip').length;
    const r  = planPreview.filter(x => x.action === 'replace').length;

    document.getElementById('summary-grid').innerHTML = `
      <div class="summary-card"><div class="s-num s-total">${planPreview.length}</div><div class="s-label">En el archivo</div></div>
      <div class="summary-card"><div class="s-num s-new">${n + r}</div><div class="s-label">Nuevos / reemplazos</div></div>
      <div class="summary-card"><div class="s-num s-merge">${m}</div><div class="s-label">A fusionar</div></div>
      <div class="summary-card"><div class="s-num s-skip">${sk}</div><div class="s-label">Sin cambios</div></div>
    `;

    const list = document.getElementById('preview-list');
    list.innerHTML = '';
    const badgeMap = {
      new:     '<span class="preview-status-badge badge-new">Nuevo</span>',
      merge:   '<span class="preview-status-badge badge-merge">Fusionar</span>',
      skip:    '<span class="preview-status-badge badge-skip">Sin cambios</span>',
      replace: '<span class="preview-status-badge badge-replace">Reemplazar</span>',
    };

    planPreview.forEach((item, i) => {
      const p = item.proj;
      const totalTareas = (p.fases || []).reduce((a, f) => a + (f.sections || []).reduce((b, s) => b + (s.tasks?.length || 0), 0), 0);
      const div = document.createElement('div');
      div.className = 'preview-proj';
      div.innerHTML = `
        <div class="preview-proj-head" data-toggle="${i}">
          ${badgeMap[item.action]}
          <span class="preview-proj-name">${escH(p.nombre)}</span>
          <span class="preview-proj-meta">${p.fases?.length || 0} fases · ${totalTareas} tareas</span>
          <i class="ti ti-chevron-down preview-chevron" id="pc${i}"></i>
        </div>
        <div class="preview-proj-body" id="pb${i}">
          <div style="font-size:12px;color:var(--text2);margin-bottom:8px">${escH(p.cliente || 'Sin descripción')}</div>
          ${(p.fases || []).map(f => {
            const t = (f.sections || []).reduce((a, s) => a + (s.tasks?.length || 0), 0);
            return `<div class="preview-phase"><i class="ti ti-git-fork"></i>${escH(f.title)}<span class="preview-phase-count">${t} tareas</span></div>`;
          }).join('') || '<div class="preview-phase" style="color:var(--text3)"><i class="ti ti-info-circle"></i>Sin fases</div>'}
        </div>
      `;
      list.appendChild(div);
    });
  }

  async function ejecutarImportacion() {
    const state = CRMStorage.getState(false);
    const now = CRMStorage.nowISO();
    const log = document.getElementById('import-log');
    const bar = document.getElementById('import-bar');
    let proyectosFinales = [...state.proyectos];
    const total = Math.max(1, planPreview.length);
    const logLines = [];

    function addLog(tipo, msg) {
      const iconMap = { ok: 'ti-circle-check', warn: 'ti-alert-triangle', skip: 'ti-minus' };
      logLines.push(`<div class="log-line ${tipo}"><i class="ti ${iconMap[tipo] || 'ti-circle-check'}"></i><span>${escH(msg)}</span></div>`);
      log.innerHTML = logLines.join('');
      log.scrollTop = log.scrollHeight;
    }

    const stampedIncoming = CRMStorage.stampProjects(jsonData.proyectos, now);

    if (mergeMode === 'overwrite') {
      proyectosFinales = stampedIncoming;
      state.meta.deleted = { proyectos: {}, fases: {}, tasks: {} };
      state.meta.taskStates = {};
      addLog('warn', 'Reemplazo total: todos los datos han sido sustituidos.');
      bar.style.width = '100%';
    } else {
      for (let i = 0; i < planPreview.length; i++) {
        const item = planPreview[i];
        const p    = CRMStorage.stampProjects([item.proj], now)[0];
        await new Promise(r => setTimeout(r, 90));
        bar.style.width = Math.round(((i + 1) / total) * 100) + '%';

        if (item.action === 'new') {
          proyectosFinales.push(p);
          delete state.meta.deleted.proyectos[p.id];
          addLog('ok', `Proyecto añadido: ${p.nombre}`);
        } else if (item.action === 'skip') {
          addLog('skip', `Sin cambios: ${p.nombre}`);
        } else if (item.action === 'replace') {
          proyectosFinales = proyectosFinales.map(a => a.id === p.id ? p : a);
          delete state.meta.deleted.proyectos[p.id];
          addLog('ok', `Reemplazado: ${p.nombre}`);
        } else if (item.action === 'merge') {
          const idx = proyectosFinales.findIndex(a => a.id === p.id);
          if (idx > -1) {
            const existente = proyectosFinales[idx];
            const fasesNuevas = p.fases.filter(f => !existente.fases.find(ef => ef.id === f.id));
            existente.fases.push(...fasesNuevas);
            p.fases.forEach(f => {
              const fExistente = existente.fases.find(ef => ef.id === f.id);
              if (fExistente) {
                (f.sections || []).forEach(s => {
                  let secExistente = fExistente.sections.find(se => se.label.toLowerCase() === s.label.toLowerCase());
                  if (!secExistente) {
                    fExistente.sections.push({ ...s });
                  } else {
                    const idsExistentes = new Set(secExistente.tasks.map(t => t.id));
                    s.tasks.forEach(t => { if (!idsExistentes.has(t.id)) secExistente.tasks.push(t); });
                  }
                });
                fExistente.updatedAt = now;
              }
            });
            existente.updatedAt = now;
            addLog('ok', `Fusionado: ${p.nombre} (+${item.fasesNuevas} fases nuevas)`);
          }
        }
      }
    }

    // Actualizar estados checked / inprogress con timestamp actual
    const checkedNuevo = jsonData.checked || {};
    const inprogNuevo  = jsonData.inprogress || {};
    const allIds = new Set([...Object.keys(checkedNuevo), ...Object.keys(inprogNuevo)]);
    allIds.forEach(tid => {
      state.meta.taskStates[tid] = {
        checked:    !!checkedNuevo[tid],
        inprogress: !checkedNuevo[tid] && !!inprogNuevo[tid],
        updatedAt:  now,
      };
    });

    state.proyectos = proyectosFinales;
    CRMStorage.saveState(state, {
      source: 'local',
      forceReplace: mergeMode === 'overwrite',
    });

    if (MongoSync.getConfig()?.token) {
      addLog('ok', 'Sincronizando cambios con MongoDB Atlas…');
      await MongoSync.syncNow().catch(e => addLog('warn', `Guardado localmente (sync pendiente: ${e.message})`));
    }

    await new Promise(r => setTimeout(r, 300));

    const nNuevos      = planPreview.filter(x => x.action === 'new').length;
    const nFusionados  = planPreview.filter(x => x.action === 'merge').length;
    const nReemplazos  = planPreview.filter(x => x.action === 'replace').length;

    document.getElementById('import-progress').classList.remove('show');
    document.getElementById('success-msg').textContent =
      `Se importaron ${nNuevos} proyecto(s) nuevo(s), ${nFusionados} fusionado(s) y ${nReemplazos} reemplazado(s). El CRM ya está actualizado.`;
    document.getElementById('success-screen').classList.add('show');
    setStep(4, true);
  }

  function setStep(n, done = false) {
    for (let i = 1; i <= 4; i++) {
      const el = document.getElementById('step-' + i);
      el.classList.remove('active', 'done');
      if (i < n || (i === n && done)) el.classList.add('done');
      else if (i === n) el.classList.add('active');
    }
  }

  function mostrarPanel(n) {
    [1, 2, 3, 4].forEach(i => document.getElementById('panel-' + i).classList.toggle('hidden', i !== n));
  }

  function limpiar() {
    jsonData = null;
    document.getElementById('json-paste').value = '';
    document.getElementById('file-input').value = '';
    document.getElementById('btn-step2').disabled = true;
    ocultarValidacion();
  }

  // Eventos
  const dz = document.getElementById('drop-zone');
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('hover'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('hover'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('hover');
    if (e.dataTransfer.files[0]) leerArchivo(e.dataTransfer.files[0]);
  });

  document.getElementById('file-input').addEventListener('change', (e) => {
    if (e.target.files[0]) leerArchivo(e.target.files[0]);
  });

  document.getElementById('json-paste').addEventListener('input', (e) => {
    if (e.target.value.trim()) procesarJSON(e.target.value);
    else ocultarValidacion();
  });

  const isAdmin = CRMAuth.isAdmin();
  if (!isAdmin) {
    const owOpt = document.querySelector('.merge-opt[data-mode="overwrite"]');
    if (owOpt) {
      owOpt.style.opacity = '0.45';
      owOpt.style.pointerEvents = 'none';
      const desc = owOpt.querySelector('.merge-opt-desc');
      if (desc) desc.textContent = 'Restringido a administradores (admin).';
    }
  }

  document.getElementById('merge-opts').addEventListener('click', (e) => {
    const opt = e.target.closest('.merge-opt');
    if (!opt) return;
    if (opt.dataset.mode === 'overwrite' && !isAdmin) return;
    mergeMode = opt.dataset.mode;
    document.querySelectorAll('.merge-opt').forEach(el => el.classList.toggle('selected', el === opt));
    document.getElementById('overwrite-warn').classList.toggle('hidden', mergeMode !== 'overwrite');
  });

  document.getElementById('preview-list').addEventListener('click', (e) => {
    const head = e.target.closest('[data-toggle]');
    if (!head) return;
    const i = head.dataset.toggle;
    document.getElementById('pb' + i).classList.toggle('open');
    document.getElementById('pc' + i).classList.toggle('open');
  });

  document.getElementById('btn-clear').addEventListener('click', limpiar);
  document.getElementById('btn-step2').addEventListener('click', () => { if (!jsonData) return; setStep(2); mostrarPanel(2); });
  document.getElementById('btn-back1').addEventListener('click', () => { setStep(1); mostrarPanel(1); });
  document.getElementById('btn-step3').addEventListener('click', () => { construirPlan(); renderPreview(); setStep(3); mostrarPanel(3); });
  document.getElementById('btn-back2').addEventListener('click', () => { setStep(2); mostrarPanel(2); });
  document.getElementById('btn-step4').addEventListener('click', () => { setStep(4); mostrarPanel(4); ejecutarImportacion(); });
  document.getElementById('btn-reset').addEventListener('click', () => {
    limpiar();
    planPreview = [];
    mergeMode = 'merge';
    document.querySelectorAll('.merge-opt').forEach((el, i) => el.classList.toggle('selected', i === 0));
    document.getElementById('overwrite-warn').classList.add('hidden');
    document.getElementById('import-log').innerHTML = '';
    document.getElementById('import-bar').style.width = '0%';
    document.getElementById('import-progress').classList.add('show');
    document.getElementById('success-screen').classList.remove('show');
    setStep(1);
    mostrarPanel(1);
  });
})();
