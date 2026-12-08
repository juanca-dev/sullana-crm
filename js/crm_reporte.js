/**
 * js/crm_reporte.js — Generador de Reporte Ejecutivo Imprimible / PDF (Sullana CRM)
 */

(function () {
  const session = CRMAuth.requireAuth();
  if (!session) return;

  let state = CRMStorage.getState(true);
  const params = new URLSearchParams(window.location.search);
  let selectedId = params.get('id') || CRMStorage.getActivo() || state.proyectos[0]?.id || null;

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
    if (!iso) return '—';
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  }

  function populateSelect() {
    const sel = document.getElementById('rep-proj-select');
    if (!state.proyectos.length) {
      sel.innerHTML = '<option value="">Sin proyectos</option>';
      return;
    }
    if (!state.proyectos.some(p => p.id === selectedId)) {
      selectedId = state.proyectos[0].id;
    }
    sel.innerHTML = state.proyectos.map(p =>
      `<option value="${escH(p.id)}" ${p.id === selectedId ? 'selected' : ''}>${escH(p.nombre)}${p.archived ? ' [Archivado]' : ''}</option>`
    ).join('');
  }

  function renderReport() {
    const sheet = document.getElementById('report-sheet');
    const p = state.proyectos.find(x => x.id === selectedId);
    if (!p) {
      sheet.innerHTML = `<p style="text-align:center;color:var(--t2);padding:40px">No hay proyectos para generar el reporte.</p>`;
      return;
    }

    const showNotes = document.getElementById('chk-notes').checked;
    const showDone  = document.getElementById('chk-done').checked;
    const today     = localTodayISO();
    const fechaEmision = new Date().toLocaleDateString('es-PE', {
      day: '2-digit', month: 'long', year: 'numeric',
    });

    document.title = `Reporte — ${p.nombre} | Sullana CRM`;

    let total = 0, done = 0, inprog = 0, overdue = 0;
    (p.fases || []).forEach(f => (f.sections || []).forEach(s => (s.tasks || []).forEach(tk => {
      total++;
      const isDone = !!state.checked[tk.id];
      if (isDone) done++;
      else if (state.inprogress[tk.id]) inprog++;
      if (!isDone && tk.fecha && tk.fecha < today) overdue++;
    })));
    const pending = total - done - inprog;
    const pct = total ? Math.round((done / total) * 100) : 0;
    const barColor = pct === 100 ? '#16a34a' : pct > 60 ? '#0284c7' : pct > 30 ? '#d97706' : '#64748b';

    const fasesHTML = (p.fases || []).map(f => {
      let ft = 0, fd = 0;
      (f.sections || []).forEach(s => (s.tasks || []).forEach(tk => {
        ft++;
        if (state.checked[tk.id]) fd++;
      }));
      const fpct = ft ? Math.round((fd / ft) * 100) : 0;

      const secsHTML = (f.sections || []).map(s => {
        const tasks = (s.tasks || []).filter(tk => showDone || !state.checked[tk.id]);
        if (!tasks.length) return '';
        const rows = tasks.map(tk => {
          const isDone = !!state.checked[tk.id];
          const isProg = !isDone && !!state.inprogress[tk.id];
          const isOver = !isDone && tk.fecha && tk.fecha < today;
          const stPill = isDone
            ? `<span class="st-pill st-done"><i class="ti ti-check"></i> Completado</span>`
            : isProg
              ? `<span class="st-pill st-prog"><i class="ti ti-clock"></i> En progreso</span>`
              : `<span class="st-pill st-pend">Pendiente</span>`;

          return `
            <tr>
              <td style="width:120px">${stPill}</td>
              <td>
                <div style="${isDone ? 'color:var(--t2)' : 'font-weight:500'}">${escH(tk.text)}</div>
                ${showNotes && tk.note ? `<div class="task-note">${escH(tk.note)}</div>` : ''}
              </td>
              <td style="width:95px"><span class="tag-pill" style="background:${escH(tk.tagBg)};color:${escH(tk.tagColor)}">${escH(tk.tag)}</span></td>
              <td class="date-cell${isOver ? ' overdue' : ''}" style="width:92px">${formatFecha(tk.fecha)}</td>
            </tr>
          `;
        }).join('');

        return `
          <div class="sec-head">${escH(s.label)}</div>
          <table class="rep-table"><tbody>${rows}</tbody></table>
        `;
      }).join('');

      return `
        <div class="phase-block">
          <div class="phase-head">
            <div class="phase-dot" style="background:${escH(f.dot)}"></div>
            <div class="phase-title">${escH(f.title)}</div>
            ${f.time ? `<span style="font-size:11.5px;color:var(--t2)">${escH(f.time)}</span>` : ''}
            <span class="phase-badge" style="background:${escH(f.badgeBg)};color:${escH(f.badgeColor)}">${escH(f.badge)}</span>
            <span class="phase-pct">${fd}/${ft} (${fpct}%)</span>
          </div>
          ${secsHTML || `<div style="padding:12px 16px;font-size:12px;color:var(--t3)">Sin tareas para mostrar con los filtros seleccionados.</div>`}
        </div>
      `;
    }).join('') || `<p style="color:var(--t3);font-size:13px">Este proyecto aún no tiene fases registradas.</p>`;

    sheet.innerHTML = `
      <div class="rep-header">
        <div>
          <div class="rep-brand">Sullana CRM · Reporte de Avance</div>
          <div class="rep-title">${escH(p.nombre)}</div>
          <div class="rep-client">${escH(p.cliente || 'Proyecto registrado en Sullana CRM')}</div>
        </div>
        <div class="rep-meta">
          <div>Fecha de emisión: <strong>${escH(fechaEmision)}</strong></div>
          <div>Responsable: <strong>${escH(session.nombre)}</strong></div>
          <div>Estado: <strong>${p.archived ? 'Archivado' : (pct === 100 ? 'Completado' : 'Activo')}</strong></div>
        </div>
      </div>

      <div class="summary-box">
        <div class="prog-head">
          <span>Progreso general del proyecto</span>
          <strong style="color:${barColor}">${pct}%</strong>
        </div>
        <div class="prog-track"><div class="prog-fill" style="width:${pct}%;background:${barColor}"></div></div>
        <div class="metrics">
          <div class="metric"><div class="metric-n" style="color:var(--ink)">${total}</div><div class="metric-l">Total tareas</div></div>
          <div class="metric"><div class="metric-n" style="color:var(--green)">${done}</div><div class="metric-l">Completadas</div></div>
          <div class="metric"><div class="metric-n" style="color:var(--amber)">${inprog}</div><div class="metric-l">En progreso</div></div>
          <div class="metric"><div class="metric-n" style="color:${overdue ? 'var(--red)' : 'var(--t2)'}">${pending}</div><div class="metric-l">Pendientes${overdue ? ` (${overdue} venc.)` : ''}</div></div>
        </div>
      </div>

      ${fasesHTML}

      <div class="rep-footer">
        <span>Generado desde Sullana CRM</span>
        <span>${escH(p.nombre)} · ${escH(fechaEmision)}</span>
      </div>
    `;
  }

  document.getElementById('rep-proj-select').addEventListener('change', (ev) => {
    selectedId = ev.target.value;
    renderReport();
  });
  document.getElementById('chk-notes').addEventListener('change', renderReport);
  document.getElementById('chk-done').addEventListener('change', renderReport);
  document.getElementById('btn-print').addEventListener('click', () => window.print());

  CRMStorage.onChange(({ state: nextState }) => {
    state = nextState;
    populateSelect();
    renderReport();
  });

  populateSelect();
  renderReport();
})();
