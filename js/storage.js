/**
 * js/storage.js — Capa central de almacenamiento y merge por updatedAt (CRM Sullana)
 * Soporta: timestamps updatedAt, completedAt (para métricas de velocidad),
 * proyectos archivados (archived), tombstones de borrado y eventos en vivo.
 */

const CRMStorage = (() => {
  const KEYS = {
    proyectos:  'crm_v2_proyectos',
    checked:    'crm_v2_checked',
    inprogress: 'crm_v2_inprogress',
    activo:     'crm_v2_activo',
    open:       'crm_v2_open',
    meta:       'crm_v2_meta',
    mongoCfg:   'crm_mongo_config',
  };

  const EPOCH = '1970-01-01T00:00:00.000Z';

  const DEFAULT_PROJECTS = [{
    id: 'sullana-motos',
    nombre: 'Sullana Motos',
    cliente: 'Proyecto Base de Datos & Next.js',
    archived: false,
    updatedAt: EPOCH,
    fases: [{
      id: 'sm_p1',
      title: 'Fase 1 — Seguridad y estabilidad',
      dot: '#e24b4a',
      badge: 'Urgente',
      badgeBg: '#fee2e2',
      badgeColor: '#991b1b',
      time: '',
      updatedAt: EPOCH,
      sections: [{
        label: 'Control de acceso',
        tasks: [
          { id: 'sm_t1', text: 'Proteger rutas del backend según rol (admin/staff/visitante)', tag: 'Backend', tagBg: '#e6f1fb', tagColor: '#185fa5', note: '', fecha: '', updatedAt: EPOCH },
          { id: 'sm_t2', text: 'Eliminar acceso del visitante al panel /admin', tag: 'Backend', tagBg: '#e6f1fb', tagColor: '#185fa5', note: '', fecha: '', updatedAt: EPOCH },
        ],
      }],
    }],
  }];

  const listeners = new Set();

  function nowISO() {
    return new Date().toISOString();
  }

  function ts(iso) {
    if (!iso) return 0;
    const n = Date.parse(iso);
    return Number.isNaN(n) ? 0 : n;
  }

  function maxISO(a, b) {
    return ts(a) >= ts(b) ? (a || EPOCH) : (b || EPOCH);
  }

  function readRaw(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeRaw(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {
      console.error('[CRMStorage] Error escribiendo', key, e);
    }
  }

  function emptyMeta() {
    return {
      taskStates: {},
      deleted: { proyectos: {}, fases: {}, tasks: {} },
    };
  }

  function normalizeMeta(meta, checked = {}, inprogress = {}) {
    const base = emptyMeta();
    if (meta && typeof meta === 'object') {
      if (meta.taskStates && typeof meta.taskStates === 'object') {
        base.taskStates = { ...meta.taskStates };
      }
      if (meta.deleted && typeof meta.deleted === 'object') {
        base.deleted = {
          proyectos: { ...(meta.deleted.proyectos || {}) },
          fases:     { ...(meta.deleted.fases     || {}) },
          tasks:     { ...(meta.deleted.tasks     || {}) },
        };
      }
    }
    const ids = new Set([...Object.keys(checked || {}), ...Object.keys(inprogress || {})]);
    ids.forEach(id => {
      if (!base.taskStates[id]) {
        base.taskStates[id] = {
          checked: !!checked[id],
          inprogress: !checked[id] && !!inprogress[id],
          completedAt: checked[id] ? EPOCH : null,
          updatedAt: EPOCH,
        };
      }
    });
    return base;
  }

  function stampProjects(proyectos, stamp) {
    const list = Array.isArray(proyectos) ? proyectos : [];
    return list.map(p => ({
      ...p,
      archived: !!p.archived,
      updatedAt: p.updatedAt || stamp || EPOCH,
      fases: (Array.isArray(p.fases) ? p.fases : []).map((f, fIdx) => ({
        ...f,
        order: typeof f.order === 'number' ? f.order : fIdx,
        updatedAt: f.updatedAt || p.updatedAt || stamp || EPOCH,
        sections: (Array.isArray(f.sections) ? f.sections : []).map(s => ({
          label: s.label || 'General',
          tasks: (Array.isArray(s.tasks) ? s.tasks : []).map((t, tIdx) => ({
            ...t,
            order: typeof t.order === 'number' ? t.order : tIdx,
            updatedAt: t.updatedAt || f.updatedAt || p.updatedAt || stamp || EPOCH,
          })),
        })),
      })),
    }));
  }

  function getState(useDefaultIfEmpty = false) {
    const rawProjs = readRaw(KEYS.proyectos, null);
    const proyectos = rawProjs !== null
      ? stampProjects(rawProjs)
      : (useDefaultIfEmpty ? stampProjects(JSON.parse(JSON.stringify(DEFAULT_PROJECTS))) : []);
    const checked    = readRaw(KEYS.checked, {}) || {};
    const inprogress = readRaw(KEYS.inprogress, {}) || {};
    const meta       = normalizeMeta(readRaw(KEYS.meta, null), checked, inprogress);

    return { proyectos, checked, inprogress, meta };
  }

  function emit(detail) {
    listeners.forEach(fn => {
      try { fn(detail); } catch (e) { console.error('[CRMStorage] listener error:', e); }
    });
    window.dispatchEvent(new CustomEvent('crm:data-updated', { detail }));
  }

  function saveState(state, options = {}) {
    const { source = 'local', forceReplace = false } = options;
    const proyectos  = stampProjects(state.proyectos || []);
    const checked    = state.checked || {};
    const inprogress = state.inprogress || {};
    const meta       = normalizeMeta(state.meta, checked, inprogress);

    const syncedChecked = {};
    const syncedInprog  = {};
    Object.entries(meta.taskStates).forEach(([tid, st]) => {
      if (st.checked) syncedChecked[tid] = true;
      else if (st.inprogress) syncedInprog[tid] = true;
    });

    writeRaw(KEYS.proyectos,  proyectos);
    writeRaw(KEYS.checked,    syncedChecked);
    writeRaw(KEYS.inprogress, syncedInprog);
    writeRaw(KEYS.meta,       meta);

    const saved = { proyectos, checked: syncedChecked, inprogress: syncedInprog, meta };
    emit({
      source,
      forceReplace,
      state: saved,
    });
    return saved;
  }

  function setTaskStatus(taskId, { checked: isChecked, inprogress: isInprog }) {
    const state = getState(true);
    const stamp = nowISO();
    const prev  = state.meta.taskStates[taskId];
    const finalChecked = !!isChecked;
    const finalInprog  = finalChecked ? false : !!isInprog;

    let completedAt = null;
    if (finalChecked) {
      completedAt = (prev?.checked && prev?.completedAt && prev.completedAt !== EPOCH)
        ? prev.completedAt
        : stamp;
    }

    state.meta.taskStates[taskId] = {
      checked: finalChecked,
      inprogress: finalInprog,
      completedAt,
      updatedAt: stamp,
    };
    return saveState(state, { source: 'local' });
  }

  function toggleTaskChecked(taskId) {
    const state = getState(true);
    const currentlyDone = !!state.checked[taskId];
    return setTaskStatus(taskId, { checked: !currentlyDone, inprogress: false });
  }

  function getActivo() {
    return readRaw(KEYS.activo, null);
  }
  function setActivo(id) {
    writeRaw(KEYS.activo, id);
  }

  function getOpenPhases() {
    return readRaw(KEYS.open, {}) || {};
  }
  function setOpenPhases(openMap) {
    writeRaw(KEYS.open, openMap || {});
  }

  /* =====================================================
     MERGE INTELIGENTE POR updatedAt + TOMBSTONES + ORDER
     ===================================================== */
  function mergeDeletedMaps(a = {}, b = {}) {
    const out = { ...a };
    Object.entries(b).forEach(([id, iso]) => {
      out[id] = out[id] ? maxISO(out[id], iso) : iso;
    });
    return out;
  }

  function mergeTasksInPhase(localFase, remoteFase, deletedTasks) {
    const localMap  = new Map();
    const remoteMap = new Map();
    const order     = [];

    const collect = (fase, map) => {
      (fase.sections || []).forEach(sec => {
        (sec.tasks || []).forEach(task => {
          if (!task || !task.id) return;
          map.set(task.id, { task, secLabel: sec.label || 'General' });
          if (!order.includes(task.id)) order.push(task.id);
        });
      });
    };
    collect(localFase, localMap);
    collect(remoteFase, remoteMap);

    const sectionOrder = [];
    const sectionBuckets = new Map();
    const addSection = (label) => {
      const key = label.toLowerCase();
      if (!sectionBuckets.has(key)) {
        sectionBuckets.set(key, { label, tasks: [] });
        sectionOrder.push(key);
      }
      return sectionBuckets.get(key);
    };

    (localFase.sections || []).forEach(s => addSection(s.label || 'General'));
    (remoteFase.sections || []).forEach(s => addSection(s.label || 'General'));

    order.forEach(tid => {
      const l = localMap.get(tid);
      const r = remoteMap.get(tid);
      const chosen = (l && r)
        ? (ts(l.task.updatedAt) >= ts(r.task.updatedAt) ? l : r)
        : (l || r);
      if (!chosen) return;
      const delAt = deletedTasks[tid];
      if (delAt && ts(delAt) >= ts(chosen.task.updatedAt)) return;

      addSection(chosen.secLabel).tasks.push(chosen.task);
    });

    return sectionOrder
      .map(k => {
        const bucket = sectionBuckets.get(k);
        bucket.tasks.sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999));
        return bucket;
      })
      .filter(s => s.tasks.length > 0);
  }

  function mergePhases(localProy, remoteProy, deletedFases, deletedTasks) {
    const localMap  = new Map((localProy.fases || []).map(f => [f.id, f]));
    const remoteMap = new Map((remoteProy.fases || []).map(f => [f.id, f]));
    const order = [];
    (localProy.fases || []).forEach(f => { if (f?.id && !order.includes(f.id)) order.push(f.id); });
    (remoteProy.fases || []).forEach(f => { if (f?.id && !order.includes(f.id)) order.push(f.id); });

    const out = [];
    order.forEach(fid => {
      const l = localMap.get(fid);
      const r = remoteMap.get(fid);
      let winner;
      if (l && r) {
        const metaWinner = ts(l.updatedAt) >= ts(r.updatedAt) ? l : r;
        winner = {
          ...metaWinner,
          updatedAt: maxISO(l.updatedAt, r.updatedAt),
          sections: mergeTasksInPhase(l, r, deletedTasks),
        };
      } else {
        const single = l || r;
        winner = {
          ...single,
          sections: mergeTasksInPhase(single, { sections: [] }, deletedTasks),
        };
      }
      const delAt = deletedFases[fid];
      if (delAt && ts(delAt) >= ts(winner.updatedAt)) return;
      out.push(winner);
    });

    out.sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999));
    return out;
  }

  function mergeStates(localRaw, remoteRaw) {
    const local = {
      proyectos:  stampProjects(localRaw?.proyectos || []),
      checked:    localRaw?.checked || {},
      inprogress: localRaw?.inprogress || {},
      meta:       normalizeMeta(localRaw?.meta, localRaw?.checked, localRaw?.inprogress),
    };
    const remote = {
      proyectos:  stampProjects(remoteRaw?.proyectos || []),
      checked:    remoteRaw?.checked || {},
      inprogress: remoteRaw?.inprogress || {},
      meta:       normalizeMeta(remoteRaw?.meta, remoteRaw?.checked, remoteRaw?.inprogress),
    };

    const deleted = {
      proyectos: mergeDeletedMaps(local.meta.deleted.proyectos, remote.meta.deleted.proyectos),
      fases:     mergeDeletedMaps(local.meta.deleted.fases,     remote.meta.deleted.fases),
      tasks:     mergeDeletedMaps(local.meta.deleted.tasks,     remote.meta.deleted.tasks),
    };

    const localMap  = new Map(local.proyectos.map(p => [p.id, p]));
    const remoteMap = new Map(remote.proyectos.map(p => [p.id, p]));
    const order = [];
    local.proyectos.forEach(p => { if (p?.id && !order.includes(p.id)) order.push(p.id); });
    remote.proyectos.forEach(p => { if (p?.id && !order.includes(p.id)) order.push(p.id); });

    const proyectos = [];
    order.forEach(pid => {
      const l = localMap.get(pid);
      const r = remoteMap.get(pid);
      let merged;
      if (l && r) {
        const metaWinner = ts(l.updatedAt) >= ts(r.updatedAt) ? l : r;
        merged = {
          ...metaWinner,
          archived: !!metaWinner.archived,
          updatedAt: maxISO(l.updatedAt, r.updatedAt),
          fases: mergePhases(l, r, deleted.fases, deleted.tasks),
        };
      } else {
        const single = l || r;
        merged = {
          ...single,
          archived: !!single.archived,
          fases: mergePhases(single, { fases: [] }, deleted.fases, deleted.tasks),
        };
      }
      const delAt = deleted.proyectos[pid];
      if (delAt && ts(delAt) >= ts(merged.updatedAt)) return;
      proyectos.push(merged);
    });

    const taskStates = {};
    const allTaskIds = new Set([
      ...Object.keys(local.meta.taskStates),
      ...Object.keys(remote.meta.taskStates),
    ]);
    allTaskIds.forEach(tid => {
      const l = local.meta.taskStates[tid];
      const r = remote.meta.taskStates[tid];
      if (l && r) {
        taskStates[tid] = ts(l.updatedAt) >= ts(r.updatedAt) ? l : r;
      } else {
        taskStates[tid] = l || r;
      }
    });

    const checked = {};
    const inprogress = {};
    Object.entries(taskStates).forEach(([tid, st]) => {
      if (st.checked) checked[tid] = true;
      else if (st.inprogress) inprogress[tid] = true;
    });

    return {
      proyectos,
      checked,
      inprogress,
      meta: { taskStates, deleted },
    };
  }

  function statesEqual(a, b) {
    return JSON.stringify({
      p: a?.proyectos || [],
      c: a?.checked || {},
      i: a?.inprogress || {},
    }) === JSON.stringify({
      p: b?.proyectos || [],
      c: b?.checked || {},
      i: b?.inprogress || {},
    });
  }

  window.addEventListener('storage', (ev) => {
    if ([KEYS.proyectos, KEYS.checked, KEYS.inprogress, KEYS.meta].includes(ev.key)) {
      emit({ source: 'tab', state: getState(false) });
    }
  });

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return {
    KEYS,
    EPOCH,
    nowISO,
    getState,
    saveState,
    setTaskStatus,
    toggleTaskChecked,
    getActivo,
    setActivo,
    getOpenPhases,
    setOpenPhases,
    mergeStates,
    statesEqual,
    stampProjects,
    onChange,
  };
})();
