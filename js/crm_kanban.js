/**
 * js/crm_kanban.js — Tablero Kanban conectado a CRMStorage + MongoSync en tiempo real
 */

(function () {
  if (!CRMAuth.requireAuth()) return;

  let state       = CRMStorage.getState(true);
  let activoId    = CRMStorage.getActivo() || state.proyectos[0]?.id || null;
  let filterDate  = 'all';
  let filterPhase = 'all';
  let dragTaskId  = null;

  function escH(s) {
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

  function formatFecha(iso) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  }

  function poblarSelect() {
    const sel = document.getElementById('proj-select');
    if (!state.proyectos.length) {
      sel.innerHTML = '<option value="">Sin proyectos</option>';
      activoId = null;
      return;
    }
    const ordered = [
      ...state.proyectos.filter(p => !p.archived),
      ...state.proyectos.filter(p => p.archived),
    ];
    if (!ordered.some(p => p.id === activoId)) {
      activoId = ordered[0].id;
    }
    sel.innerHTML = ordered.map(p =>
      `<option value="${escH(p.id)}" ${p.id === activoId ? 'selected' : ''}>${escH(p.nombre)}${p.archived ? ' [Archivado]' : ''}</option>`
    ).join('');
  }

  function renderPhaseFilters() {
    const proy = state.proyectos.find(p => p.id === activoId);
    const wrap = document.getElementById('phase-filters');
    if (!proy) { wrap.innerHTML = ''; return; }
    wrap.innerHTML = `<button class="filter-chip${filterPhase === 'all' ? ' active' : ''}" data-p="all" type="button">Todas</button>` +
      (proy.fases || []).map(f =>
        `<button class="filter-chip${filterPhase === f.id ? ' active' : ''}" data-p="${escH(f.id)}" type="button" style="border-left:3px solid ${escH(f.dot)}">${escH(f.title.replace(/^Fase \d+ — /, ''))}</button>`
      ).join('');
  }

  function renderBoard() {
    const wrap = document.getElementById('board-wrap');
    const proy = state.proyectos.find(p => p.id === activoId);

    if (!proy) {
      wrap.innerHTML = `
        <div class="no-project">
          <i class="ti ti-database-off"></i>
          <p>No se encontraron proyectos. Crea uno desde el CRM principal.</p>
          <a class="btn-nav" href="crm_index.html"><i class="ti ti-arrow-left"></i> Ir al CRM</a>
        </div>
      `;
      return;
    }

    const q     = (document.getElementById('search-q')?.value || '').toLowerCase();
    const today = localTodayISO();

    let allTasks = [];
    (proy.fases || []).forEach(f => {
      if (filterPhase !== 'all' && f.id !== filterPhase) return;
      (f.sections || []).forEach(s => {
        (s.tasks || []).forEach(t => {
          allTasks.push({ ...t, _faseId: f.id, _faseTitle: f.title, _faseDot: f.dot, _sec: s.label });
        });
      });
    });

    allTasks = allTasks.filter(t => {
      if (q && !t.text.toLowerCase().includes(q) && !(t.note || '').toLowerCase().includes(q)) return false;
      if (filterDate === 'today')   return t.fecha === today;
      if (filterDate === 'overdue') return t.fecha && t.fecha < today && !state.checked[t.id];
      if (filterDate === 'no-date') return !t.fecha;
      return true;
    });

    const pending  = allTasks.filter(t => !state.checked[t.id] && !state.inprogress[t.id]);
    const progress = allTasks.filter(t => !state.checked[t.id] &&  state.inprogress[t.id]);
    const done     = allTasks.filter(t =>  state.checked[t.id]);

    document.getElementById('stat-total').style.display = 'flex';
    document.getElementById('stat-done').style.display  = 'flex';
    document.getElementById('stat-n').textContent = allTasks.length;
    document.getElementById('stat-d').textContent = done.length;

    function cardHTML(t) {
      const isDone    = !!state.checked[t.id];
      const isOverdue = t.fecha && t.fecha < today && !isDone;
      const faseLabel = t._faseTitle.replace(/^Fase \d+ — /, '');
      return `
        <div class="card${isDone ? ' done-card' : ''}" draggable="true" data-tid="${escH(t.id)}">
          <div class="card-check${isDone ? ' done' : ''}" data-action="toggle-check" data-tid="${escH(t.id)}" title="${isDone ? 'Marcar pendiente' : 'Completar'}">
            ${isDone ? '<i class="ti ti-check"></i>' : ''}
          </div>
          <div class="card-phase-tag">
            <div class="card-phase-dot" style="background:${escH(t._faseDot)}"></div>
            ${escH(faseLabel)} · ${escH(t._sec)}
          </div>
          <div class="card-text${isDone ? ' done-text' : ''}">${escH(t.text)}</div>
          ${t.note ? `<div class="card-note">${escH(t.note)}</div>` : ''}
          <div class="card-footer">
            <span class="card-tag" style="background:${escH(t.tagBg)};color:${escH(t.tagColor)}">${escH(t.tag)}</span>
            ${t.fecha ? `<span class="card-date${isOverdue ? ' overdue' : ''}"><i class="ti ti-calendar" style="font-size:10px"></i>${formatFecha(t.fecha)}</span>` : ''}
          </div>
        </div>
      `;
    }

    function colHTML(colId, label, tasks, progressColor) {
      const pct = allTasks.length ? Math.round((tasks.length / allTasks.length) * 100) : 0;
      return `
        <div class="col" data-col="${colId}">
          <div class="col-header">
            <div class="col-dot"></div>
            <span class="col-name">${label}</span>
            <span class="col-count">${tasks.length}</span>
          </div>
          <div class="col-progress"><div class="col-progress-fill" style="background:${progressColor};width:${pct}%"></div></div>
          <div class="col-cards" data-drop-col="${colId}">
            ${tasks.length
              ? tasks.map(cardHTML).join('')
              : `<div class="col-empty"><i class="ti ti-inbox"></i>Sin tareas</div>`}
          </div>
        </div>
      `;
    }

    wrap.innerHTML =
      colHTML('pending',  'Pendiente',   pending,  'var(--text3)') +
      colHTML('progress', 'En progreso', progress, 'var(--amber)') +
      colHTML('done',     'Completado',  done,     'var(--green)');
  }

  function renderAll() {
    poblarSelect();
    renderPhaseFilters();
    renderBoard();
  }

  // Eventos de UI
  document.getElementById('proj-select').addEventListener('change', (ev) => {
    activoId = ev.target.value;
    CRMStorage.setActivo(activoId);
    filterPhase = 'all';
    renderPhaseFilters();
    renderBoard();
  });

  document.querySelectorAll('.filter-chip[data-f]').forEach(btn => {
    btn.addEventListener('click', () => {
      filterDate = btn.dataset.f;
      document.querySelectorAll('.filter-chip[data-f]').forEach(el => el.classList.toggle('active', el === btn));
      renderBoard();
    });
  });

  document.getElementById('phase-filters').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-p]');
    if (!btn) return;
    filterPhase = btn.dataset.p;
    renderPhaseFilters();
    renderBoard();
  });

  document.getElementById('search-q').addEventListener('input', renderBoard);

  // Delegación de eventos en el board (click + drag & drop)
  const boardWrap = document.getElementById('board-wrap');

  boardWrap.addEventListener('click', (ev) => {
    const chk = ev.target.closest('[data-action="toggle-check"]');
    if (!chk) return;
    ev.stopPropagation();
    state = CRMStorage.toggleTaskChecked(chk.dataset.tid);
    renderBoard();
  });

  boardWrap.addEventListener('dragstart', (ev) => {
    const card = ev.target.closest('.card');
    if (!card) return;
    dragTaskId = card.dataset.tid;
    ev.dataTransfer.effectAllowed = 'move';
    setTimeout(() => card.classList.add('dragging'), 0);
  });

  boardWrap.addEventListener('dragend', (ev) => {
    const card = ev.target.closest('.card');
    if (card) card.classList.remove('dragging');
    dragTaskId = null;
  });

  boardWrap.addEventListener('dragover', (ev) => {
    const col = ev.target.closest('.col-cards');
    if (!col) return;
    ev.preventDefault();
    col.classList.add('drag-over');
  });

  boardWrap.addEventListener('dragleave', (ev) => {
    const col = ev.target.closest('.col-cards');
    if (col) col.classList.remove('drag-over');
  });

  boardWrap.addEventListener('drop', (ev) => {
    const col = ev.target.closest('.col-cards');
    if (!col || !dragTaskId) return;
    ev.preventDefault();
    col.classList.remove('drag-over');

    const targetCol = col.dataset.dropCol;
    if (targetCol === 'done') {
      state = CRMStorage.setTaskStatus(dragTaskId, { checked: true, inprogress: false });
    } else if (targetCol === 'progress') {
      state = CRMStorage.setTaskStatus(dragTaskId, { checked: false, inprogress: true });
    } else {
      state = CRMStorage.setTaskStatus(dragTaskId, { checked: false, inprogress: false });
    }
    dragTaskId = null;
    renderBoard();
  });

  // Actualización en vivo cuando llegan cambios de MongoDB Atlas u otra pestaña
  CRMStorage.onChange(({ source, state: nextState }) => {
    if (source === 'local') return;
    state = nextState;
    renderAll();
  });

  renderAll();
})();
