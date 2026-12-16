/**
 * server.js — CRM Sullana
 * Express + MongoDB Atlas
 * - Autenticación Bearer token multidispositivo + scrypt
 * - Workspaces compartidos (admin / staff) con permisos reales en el servidor
 * - Sync inteligente con merge por updatedAt + orden de fases/tareas + archivados
 */

require('dotenv').config();
const dns     = require('dns');
const path    = require('path');
const crypto  = require('crypto');
const express = require('express');
const { MongoClient } = require('mongodb');

/* =====================================================
   FIX DNS PARA REGISTROS SRV DE MONGODB ATLAS
   Solo aplica si DNS_SERVERS está definido, o por defecto en Windows local
   ===================================================== */
const defaultDns = process.platform === 'win32' ? '8.8.8.8,1.1.1.1' : '';
const dnsList = (process.env.DNS_SERVERS ?? defaultDns)
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

if (dnsList.length > 0) {
  try {
    dns.setServers(dnsList);
    console.log(`🌐 DNS configurado para SRV: ${dnsList.join(', ')}`);
  } catch (e) {
    console.warn('⚠️ No se pudo aplicar DNS personalizado:', e.message);
  }
}

const app            = express();
app.set('trust proxy', 1);
const PORT           = Number(process.env.PORT) || 3000;
const HOST           = process.env.HOST || '0.0.0.0';
const URI            = process.env.MONGODB_URI;
const DB_NAME        = process.env.MONGODB_DB || 'crm_db';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 días
const EPOCH          = '1970-01-01T00:00:00.000Z';

if (!URI || URI.includes('<TU_PASSWORD>') || URI.includes('<db_password>')) {
  console.error('❌ Falta configurar MONGODB_URI real en el archivo .env');
  process.exit(1);
}

/* =====================================================
   CONEXIÓN MONGODB
   ===================================================== */
let db;
const client = new MongoClient(URI, {
  serverSelectionTimeoutMS: 10000,
});

async function ensureIndex(collectionName, keySpec, options) {
  try {
    await db.collection(collectionName).createIndex(keySpec, options);
  } catch (e) {
    if (e.code === 85 || e.code === 86) {
      console.warn(`⚠️ Índice en "${collectionName}" ya existe con otras opciones (${e.message}). Continuando…`);
      // Si el índice estaba oculto (hidden: true), intentar volverlo visible
      const match = /name:\s*"([^"]+)"/.exec(e.message || '');
      if (match && /hidden:\s*true/.test(e.message || '')) {
        await db.command({
          collMod: collectionName,
          index: { name: match[1], hidden: false },
        }).catch(() => {});
      }
      return;
    }
    throw e;
  }
}

async function conectarDB() {
  try {
    await client.connect();
    db = client.db(DB_NAME);
    await db.command({ ping: 1 });
    console.log(`✅ MongoDB Atlas conectado — base de datos: ${DB_NAME}`);

    await ensureIndex('proyectos', { ownerId: 1 },   { unique: true });
    await ensureIndex('usuarios',  { email: 1 },     { unique: true });
    await ensureIndex('sesiones',  { token: 1 },     { unique: true });
    await ensureIndex('sesiones',  { expiresAt: 1 }, { expireAfterSeconds: 0 });
  } catch (e) {
    console.error('❌ Error conectando a MongoDB:', e.message);
    process.exit(1);
  }
}

/* =====================================================
   MIDDLEWARE
   ===================================================== */
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

// Headers básicos de seguridad HTTP
app.use((req, res, next) => {
  res.header('X-Content-Type-Options', 'nosniff');
  res.header('X-Frame-Options', 'SAMEORIGIN');
  res.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const extraOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

function isAllowedOrigin(origin, req) {
  if (!origin) return true;
  if (extraOrigins.includes(origin)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  // Permitir siempre el mismo dominio desde el que se sirve la app (HTTP o HTTPS detrás de proxy)
  const host = req.headers.host;
  if (host && (origin === `https://${host}` || origin === `http://${host}`)) return true;
  return false;
}

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin, req)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
  }
  res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-device-id');
  if (req.method === 'OPTIONS') {
    return isAllowedOrigin(origin, req) ? res.sendStatus(204) : res.sendStatus(403);
  }
  next();
});

app.get('/favicon.ico', (req, res) => res.sendStatus(204));

app.use((req, res, next) => {
  console.log(`[${new Date().toLocaleTimeString('es')}] ${req.method} ${req.path}`);
  next();
});

// Redirecciones de compatibilidad
app.get('/',                      (req, res) => res.redirect('/pages/crm_login.html'));
app.get('/crm',                   (req, res) => res.redirect('/pages/crm_index.html'));
app.get('/crm_proyectos_v2.html', (req, res) => res.redirect('/pages/crm_index.html'));
app.get('/crm_index.html',        (req, res) => res.redirect('/pages/crm_index.html'));
app.get('/crm_kanban.html',       (req, res) => res.redirect('/pages/crm_kanban.html'));
app.get('/crm_importar.html',     (req, res) => res.redirect('/pages/crm_importar.html'));
app.get('/crm_mongodb.html',      (req, res) => res.redirect('/pages/crm_mongodb.html'));
app.get('/crm_login.html',        (req, res) => res.redirect('/pages/crm_login.html'));

app.use('/pages', express.static(path.join(__dirname, 'pages')));
app.use('/js',    express.static(path.join(__dirname, 'js')));
app.use('/css',   express.static(path.join(__dirname, 'css')));

/* =====================================================
   HELPERS DE SEGURIDAD Y MERGE POR updatedAt
   ===================================================== */
function ok(res, data, status = 200) {
  return res.status(status).json({ ok: true, ...data });
}

function err(res, msg, status = 400) {
  return res.status(status).json({ ok: false, error: msg });
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function hashPwd(pwd) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pwd), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPwd(pwd, stored) {
  if (!stored || typeof stored !== 'string' || !stored.startsWith('scrypt$')) return false;
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  const [, salt, hashHex] = parts;
  const derivedBuf = crypto.scryptSync(String(pwd), salt, 64);
  const storedBuf  = Buffer.from(hashHex, 'hex');
  if (derivedBuf.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derivedBuf, storedBuf);
}

function extractBearerToken(req) {
  const auth = req.headers['authorization'] || '';
  if (!auth.startsWith('Bearer ')) return '';
  return auth.slice(7).trim();
}

function ts(iso) {
  if (!iso) return 0;
  const n = Date.parse(iso);
  return Number.isNaN(n) ? 0 : n;
}

function maxISO(a, b) {
  return ts(a) >= ts(b) ? (a || EPOCH) : (b || EPOCH);
}

function normalizeMeta(meta, checked = {}, inprogress = {}) {
  const base = {
    taskStates: {},
    deleted: { proyectos: {}, fases: {}, tasks: {} },
  };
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

function stampProjects(proyectos) {
  const list = Array.isArray(proyectos) ? proyectos : [];
  return list.map(p => ({
    ...p,
    archived: !!p.archived,
    updatedAt: p.updatedAt || EPOCH,
    fases: (Array.isArray(p.fases) ? p.fases : []).map((f, fIdx) => ({
      ...f,
      order: typeof f.order === 'number' ? f.order : fIdx,
      updatedAt: f.updatedAt || p.updatedAt || EPOCH,
      sections: (Array.isArray(f.sections) ? f.sections : []).map(s => ({
        label: s.label || 'General',
        tasks: (Array.isArray(s.tasks) ? s.tasks : []).map((t, tIdx) => ({
          ...t,
          order: typeof t.order === 'number' ? t.order : tIdx,
          updatedAt: t.updatedAt || f.updatedAt || p.updatedAt || EPOCH,
        })),
      })),
    })),
  }));
}

function mergeDeletedMaps(a = {}, b = {}) {
  const out = { ...a };
  Object.entries(b).forEach(([id, iso]) => {
    out[id] = out[id] ? maxISO(out[id], iso) : iso;
  });
  return out;
}

function mergeTasksInPhase(baseFase, incFase, deletedTasks) {
  const baseMap = new Map();
  const incMap  = new Map();
  const order   = [];

  const collect = (fase, map) => {
    (fase.sections || []).forEach(sec => {
      (sec.tasks || []).forEach(task => {
        if (!task || !task.id) return;
        map.set(task.id, { task, secLabel: sec.label || 'General' });
        if (!order.includes(task.id)) order.push(task.id);
      });
    });
  };
  collect(baseFase, baseMap);
  collect(incFase, incMap);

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
  (baseFase.sections || []).forEach(s => addSection(s.label || 'General'));
  (incFase.sections  || []).forEach(s => addSection(s.label || 'General'));

  order.forEach(tid => {
    const b = baseMap.get(tid);
    const i = incMap.get(tid);
    const chosen = (b && i)
      ? (ts(i.task.updatedAt) >= ts(b.task.updatedAt) ? i : b)
      : (i || b);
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

function mergePhases(baseProy, incProy, deletedFases, deletedTasks) {
  const baseMap = new Map((baseProy.fases || []).map(f => [f.id, f]));
  const incMap  = new Map((incProy.fases  || []).map(f => [f.id, f]));
  const order = [];
  (baseProy.fases || []).forEach(f => { if (f?.id && !order.includes(f.id)) order.push(f.id); });
  (incProy.fases  || []).forEach(f => { if (f?.id && !order.includes(f.id)) order.push(f.id); });

  const out = [];
  order.forEach(fid => {
    const b = baseMap.get(fid);
    const i = incMap.get(fid);
    let winner;
    if (b && i) {
      const metaWinner = ts(i.updatedAt) >= ts(b.updatedAt) ? i : b;
      winner = {
        ...metaWinner,
        updatedAt: maxISO(b.updatedAt, i.updatedAt),
        sections: mergeTasksInPhase(b, i, deletedTasks),
      };
    } else {
      const single = i || b;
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

function mergeStates(existingDoc, incoming, allowProjectDeletes = true) {
  const base = {
    proyectos:  stampProjects(existingDoc?.proyectos || []),
    checked:    existingDoc?.checked || {},
    inprogress: existingDoc?.inprogress || {},
    meta:       normalizeMeta(existingDoc?.meta, existingDoc?.checked, existingDoc?.inprogress),
  };
  const inc = {
    proyectos:  stampProjects(incoming?.proyectos || []),
    checked:    incoming?.checked || {},
    inprogress: incoming?.inprogress || {},
    meta:       normalizeMeta(incoming?.meta, incoming?.checked, incoming?.inprogress),
  };

  // Si el usuario es staff, ignoramos tombstones nuevos de eliminación de proyectos
  const incDeletedProjs = allowProjectDeletes ? inc.meta.deleted.proyectos : {};

  const deleted = {
    proyectos: mergeDeletedMaps(base.meta.deleted.proyectos, incDeletedProjs),
    fases:     mergeDeletedMaps(base.meta.deleted.fases,     inc.meta.deleted.fases),
    tasks:     mergeDeletedMaps(base.meta.deleted.tasks,     inc.meta.deleted.tasks),
  };

  const baseMap = new Map(base.proyectos.map(p => [p.id, p]));
  const incMap  = new Map(inc.proyectos.map(p => [p.id, p]));
  const order = [];
  base.proyectos.forEach(p => { if (p?.id && !order.includes(p.id)) order.push(p.id); });
  inc.proyectos.forEach(p  => { if (p?.id && !order.includes(p.id)) order.push(p.id); });

  const proyectos = [];
  order.forEach(pid => {
    const b = baseMap.get(pid);
    const i = incMap.get(pid);
    let merged;
    if (b && i) {
      const metaWinner = ts(i.updatedAt) >= ts(b.updatedAt) ? i : b;
      merged = {
        ...metaWinner,
        archived: !!metaWinner.archived,
        updatedAt: maxISO(b.updatedAt, i.updatedAt),
        fases: mergePhases(b, i, deleted.fases, deleted.tasks),
      };
    } else {
      const single = i || b;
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
  const allIds = new Set([
    ...Object.keys(base.meta.taskStates),
    ...Object.keys(inc.meta.taskStates),
  ]);
  allIds.forEach(tid => {
    const b = base.meta.taskStates[tid];
    const i = inc.meta.taskStates[tid];
    if (b && i) {
      taskStates[tid] = ts(i.updatedAt) >= ts(b.updatedAt) ? i : b;
    } else {
      taskStates[tid] = i || b;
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

/* =====================================================
   AUTH & ROLE MIDDLEWARES
   ===================================================== */
async function authMiddleware(req, res, next) {
  try {
    if (!db) return err(res, 'Base de datos no disponible.', 503);

    const token = extractBearerToken(req);
    if (!token) return err(res, 'No autorizado: falta token Bearer.', 401);

    const sesion = await db.collection('sesiones').findOne({ token });
    if (!sesion) return err(res, 'Sesión inválida o expirada.', 401);

    if (sesion.expiresAt && new Date(sesion.expiresAt).getTime() < Date.now()) {
      await db.collection('sesiones').deleteOne({ token });
      return err(res, 'Sesión expirada. Inicia sesión nuevamente.', 401);
    }

    const usuario = await db.collection('usuarios').findOne(
      { email: sesion.ownerId },
      { projection: { password: 0 } }
    );
    if (!usuario) return err(res, 'Usuario no encontrado.', 401);

    req.userEmail   = usuario.email;
    req.rol         = usuario.rol || 'staff';
    req.workspaceId = usuario.workspaceId || usuario.ownerId || usuario.email;
    req.ownerId     = req.workspaceId; // clave del documento de proyectos compartido
    req.usuario     = usuario;
    req.token       = token;
    next();
  } catch (e) {
    err(res, e.message, 500);
  }
}

function adminOnly(req, res, next) {
  if (req.rol !== 'admin') {
    return err(res, 'Acción restringida: se requiere rol Administrador (admin).', 403);
  }
  next();
}

/* =====================================================
   RUTAS — HEALTH
   ===================================================== */
app.get('/api/health', async (req, res) => {
  try {
    if (!db) {
      return ok(res, { status: 'degraded', db: 'desconectado', timestamp: new Date().toISOString() }, 503);
    }
    await db.command({ ping: 1 });
    ok(res, {
      status:    'online',
      db:        'conectado',
      database:  DB_NAME,
      timestamp: new Date().toISOString(),
    });
  } catch (e) {
    err(res, `MongoDB sin respuesta: ${e.message}`, 503);
  }
});

/* =====================================================
   RUTAS — PROYECTOS (Workspace compartido + roles)
   ===================================================== */
app.get('/api/proyectos/pull', authMiddleware, async (req, res) => {
  try {
    const doc = await db.collection('proyectos').findOne({ ownerId: req.workspaceId });
    if (!doc) return ok(res, { data: null, mensaje: 'Sin datos en la nube aún.' });
    ok(res, { data: doc });
  } catch (e) {
    err(res, e.message, 500);
  }
});

app.post('/api/proyectos/sync', authMiddleware, async (req, res) => {
  try {
    const { proyectos, checked, inprogress, meta, forceReplace } = req.body || {};
    if (!Array.isArray(proyectos)) {
      return err(res, 'El campo "proyectos" debe ser un array.');
    }

    if (forceReplace && req.rol !== 'admin') {
      return err(res, 'Solo un administrador puede sobrescribir completamente la nube.', 403);
    }

    const incoming = {
      proyectos:  stampProjects(proyectos),
      checked:    checked    && typeof checked    === 'object' ? checked    : {},
      inprogress: inprogress && typeof inprogress === 'object' ? inprogress : {},
      meta:       normalizeMeta(meta, checked, inprogress),
    };

    const existing = forceReplace
      ? null
      : await db.collection('proyectos').findOne({ ownerId: req.workspaceId });

    const finalState = existing
      ? mergeStates(existing, incoming, req.rol === 'admin')
      : incoming;

    const payload = {
      ownerId:    req.workspaceId,
      proyectos:  finalState.proyectos,
      checked:    finalState.checked,
      inprogress: finalState.inprogress,
      meta:       finalState.meta,
      updatedAt:  new Date().toISOString(),
      updatedBy:  req.userEmail,
      deviceId:   String(req.headers['x-device-id'] || 'web').slice(0, 64),
    };

    const result = await db.collection('proyectos').updateOne(
      { ownerId: req.workspaceId },
      { $set: payload },
      { upsert: true }
    );

    ok(res, {
      mensaje:   'Sincronizado correctamente.',
      upserted:  result.upsertedCount > 0,
      modified:  result.modifiedCount > 0,
      updatedAt: payload.updatedAt,
      data:      payload,
    });
  } catch (e) {
    err(res, e.message, 500);
  }
});

app.delete('/api/proyectos', authMiddleware, adminOnly, async (req, res) => {
  try {
    await db.collection('proyectos').deleteOne({ ownerId: req.workspaceId });
    ok(res, { mensaje: 'Datos eliminados de la nube.' });
  } catch (e) {
    err(res, e.message, 500);
  }
});

/* =====================================================
   RUTAS — EQUIPO / WORKSPACE COMPARTIDO (solo admin)
   ===================================================== */
app.get('/api/team/users', authMiddleware, adminOnly, async (req, res) => {
  try {
    const members = await db.collection('usuarios')
      .find(
        { $or: [{ workspaceId: req.workspaceId }, { ownerId: req.workspaceId }] },
        { projection: { password: 0 } }
      )
      .sort({ creadoEn: 1 })
      .toArray();
    ok(res, { workspaceId: req.workspaceId, members });
  } catch (e) {
    err(res, e.message, 500);
  }
});

app.post('/api/team/users', authMiddleware, adminOnly, async (req, res) => {
  try {
    const email    = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');
    const nombre   = String(req.body?.nombre || '').trim();
    const rol      = req.body?.rol === 'admin' ? 'admin' : 'staff';

    if (!email || !password || !nombre) {
      return err(res, 'Completa nombre, correo y contraseña.');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return err(res, 'Correo electrónico inválido.');
    }
    if (password.length < 6) {
      return err(res, 'La contraseña debe tener al menos 6 caracteres.');
    }

    const existe = await db.collection('usuarios').findOne({ email });
    if (existe) return err(res, 'Ya existe un usuario con ese correo.', 409);

    const nuevo = {
      email,
      nombre,
      rol,
      password:    hashPwd(password),
      creadoEn:    new Date().toISOString(),
      creadoPor:   req.userEmail,
      ownerId:     req.workspaceId,
      workspaceId: req.workspaceId,
    };

    await db.collection('usuarios').insertOne(nuevo);
    const { password: _, ...seguro } = nuevo;
    ok(res, { member: seguro }, 201);
  } catch (e) {
    err(res, e.message, 500);
  }
});

app.post('/api/team/users/link', authMiddleware, adminOnly, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const rolReq = req.body?.rol;
    if (!email) return err(res, 'Escribe el correo del usuario a vincular.');

    const target = await db.collection('usuarios').findOne({ email });
    if (!target) return err(res, 'No existe ninguna cuenta registrada con ese correo.', 404);

    if (target.workspaceId === req.workspaceId) {
      return err(res, 'Ese usuario ya pertenece a tu equipo.', 409);
    }

    const nuevoRol = rolReq === 'admin' ? 'admin' : (rolReq === 'staff' ? 'staff' : (target.rol || 'staff'));
    await db.collection('usuarios').updateOne(
      { email },
      { $set: { workspaceId: req.workspaceId, ownerId: req.workspaceId, rol: nuevoRol } }
    );

    const updated = await db.collection('usuarios').findOne({ email }, { projection: { password: 0 } });
    ok(res, { mensaje: 'Usuario vinculado al equipo.', member: updated });
  } catch (e) {
    err(res, e.message, 500);
  }
});

app.patch('/api/team/users/:email/rol', authMiddleware, adminOnly, async (req, res) => {
  try {
    const targetEmail = normalizeEmail(req.params.email);
    const rol = req.body?.rol === 'admin' ? 'admin' : 'staff';
    if (targetEmail === req.userEmail && rol !== 'admin') {
      return err(res, 'No puedes quitarte el rol de administrador a ti mismo.');
    }
    const r = await db.collection('usuarios').updateOne(
      { email: targetEmail, $or: [{ workspaceId: req.workspaceId }, { ownerId: req.workspaceId }] },
      { $set: { rol, workspaceId: req.workspaceId } }
    );
    if (!r.matchedCount) return err(res, 'Miembro no encontrado en tu equipo.', 404);
    ok(res, { mensaje: 'Rol actualizado.', email: targetEmail, rol });
  } catch (e) {
    err(res, e.message, 500);
  }
});

app.delete('/api/team/users/:email', authMiddleware, adminOnly, async (req, res) => {
  try {
    const targetEmail = normalizeEmail(req.params.email);
    if (targetEmail === req.userEmail) {
      return err(res, 'No puedes eliminar tu propia cuenta activa.');
    }
    const r = await db.collection('usuarios').deleteOne({
      email: targetEmail,
      $or: [{ workspaceId: req.workspaceId }, { ownerId: req.workspaceId }],
    });
    if (!r.deletedCount) return err(res, 'Miembro no encontrado en tu equipo.', 404);
    await db.collection('sesiones').deleteMany({ ownerId: targetEmail });
    ok(res, { mensaje: 'Miembro eliminado del equipo.' });
  } catch (e) {
    err(res, e.message, 500);
  }
});

/* =====================================================
   RUTAS — AUTH (Registro, Login, Me, Logout)
   ===================================================== */
app.post('/api/auth/register', async (req, res) => {
  try {
    const email         = normalizeEmail(req.body?.email);
    const password      = String(req.body?.password || '');
    const nombre        = String(req.body?.nombre || '').trim();
    const workspaceCode = normalizeEmail(req.body?.workspaceCode || '');
    let   rol           = req.body?.rol === 'admin' ? 'admin' : 'staff';

    if (!email || !password || !nombre) {
      return err(res, 'Faltan campos obligatorios: email, password y nombre.');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return err(res, 'El correo electrónico no tiene un formato válido.');
    }
    if (password.length < 6) {
      return err(res, 'La contraseña debe tener al menos 6 caracteres.');
    }

    const existe = await db.collection('usuarios').findOne({ email });
    if (existe) return err(res, 'Ya existe un usuario registrado con ese email.', 409);

    let workspaceId = email;
    if (workspaceCode) {
      const ownerAdmin = await db.collection('usuarios').findOne({
        rol: 'admin',
        $or: [{ workspaceId: workspaceCode }, { email: workspaceCode }],
      });
      if (!ownerAdmin) {
        return err(res, 'El código de Workspace no existe. Verifica con tu administrador.', 404);
      }
      workspaceId = ownerAdmin.workspaceId || ownerAdmin.email;
      // Al unirse por código a otro workspace, siempre entra como staff por seguridad
      rol = 'staff';
    }

    const usuario = {
      email,
      nombre,
      rol,
      password:    hashPwd(password),
      creadoEn:    new Date().toISOString(),
      ownerId:     workspaceId,
      workspaceId,
    };

    await db.collection('usuarios').insertOne(usuario);

    const token = crypto.randomBytes(32).toString('hex');
    const now = new Date();
    await db.collection('sesiones').insertOne({
      ownerId:   email,
      token,
      deviceId:  String(req.headers['x-device-id'] || 'web').slice(0, 64),
      creadoEn:  now.toISOString(),
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    });

    const { password: _, ...usuarioSeguro } = usuario;
    ok(res, { usuario: usuarioSeguro, token, ownerId: usuario.workspaceId, workspaceId: usuario.workspaceId }, 201);
  } catch (e) {
    if (e.code === 11000) return err(res, 'Ya existe un usuario con ese email.', 409);
    err(res, e.message, 500);
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const email    = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');
    if (!email || !password) return err(res, 'Se requiere email y contraseña.');

    const usuario = await db.collection('usuarios').findOne({ email });
    if (!usuario || !verifyPwd(password, usuario.password)) {
      return err(res, 'Credenciales inválidas.', 401);
    }

    const workspaceId = usuario.workspaceId || usuario.ownerId || usuario.email;
    if (!usuario.workspaceId) {
      await db.collection('usuarios').updateOne({ email }, { $set: { workspaceId } });
      usuario.workspaceId = workspaceId;
    }

    const token = crypto.randomBytes(32).toString('hex');
    const now = new Date();
    await db.collection('sesiones').insertOne({
      ownerId:   email,
      token,
      deviceId:  String(req.headers['x-device-id'] || 'web').slice(0, 64),
      creadoEn:  now.toISOString(),
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    });

    const { password: _, ...usuarioSeguro } = usuario;
    ok(res, { usuario: usuarioSeguro, token, ownerId: workspaceId, workspaceId });
  } catch (e) {
    err(res, e.message, 500);
  }
});

app.get('/api/auth/me', authMiddleware, async (req, res) => {
  ok(res, { usuario: req.usuario, workspaceId: req.workspaceId });
});

app.post('/api/auth/logout', async (req, res) => {
  try {
    const token = extractBearerToken(req);
    if (token) await db.collection('sesiones').deleteOne({ token });
    ok(res, { mensaje: 'Sesión cerrada.' });
  } catch (e) {
    err(res, e.message, 500);
  }
});

// 404
app.use((req, res) => {
  res.status(404).json({ ok: false, error: `Ruta no encontrada: ${req.path}` });
});

/* =====================================================
   ARRANCAR SERVIDOR
   ===================================================== */
conectarDB().then(() => {
  app.listen(PORT, HOST, () => {
    console.log('');
    console.log(`🚀 CRM Sullana corriendo en http://${HOST}:${PORT}`);
    console.log(`   Login:   /pages/crm_login.html`);
    console.log(`   CRM:     /pages/crm_index.html`);
    console.log(`   Health:  /api/health`);
    console.log('');
  });
});

async function shutdown() {
  await client.close().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
