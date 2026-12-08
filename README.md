# Sullana CRM

CRM liviano para controlar **proyectos → fases → secciones → tareas**, con progreso automático, tablero Kanban, Panel de Hoy, Dashboard de métricas, reportes ejecutivos imprimibles (PDF), trabajo en equipo con roles (`admin`/`staff`) y sincronización multidispositivo inteligente con **MongoDB Atlas**.

## Requisitos

- Node.js 18 o superior
- Una cuenta gratuita de [MongoDB Atlas](https://www.mongodb.com/atlas) (cluster M0)

## Instalación

```bash
git clone https://github.com/juanca-dev/sullana-crm.git
cd sullana-crm
npm install
```

Crea tu archivo `.env` a partir de la plantilla:

```powershell
Copy-Item .env.example .env
```

Edita `.env` con tu cadena de conexión de Atlas:

```env
MONGODB_URI=mongodb+srv://<USUARIO>:<PASSWORD>@<TU-CLUSTER>.mongodb.net/crm_db?retryWrites=true&w=majority
PORT=3000
DNS_SERVERS=8.8.8.8,1.1.1.1
```

En MongoDB Atlas → **Network Access**, permite la IP desde donde corre el servidor (o `0.0.0.0/0` para desarrollo).

## Ejecutar

```bash
npm start
```

Abre `http://localhost:3000`.

## Páginas

| Ruta | Descripción |
|---|---|
| `/pages/crm_login.html` | Inicio de sesión y registro (con código opcional de Workspace) |
| `/pages/crm_index.html` | CRM principal (Drag & Drop, Archivar), Panel de Hoy, Dashboard y Equipo |
| `/pages/crm_kanban.html` | Tablero Kanban con drag & drop y filtros por fecha/fase |
| `/pages/crm_importar.html` | Importador de backups JSON en 4 pasos |
| `/pages/crm_reporte.html` | Reporte ejecutivo imprimible / guardar en PDF por proyecto |
| `/pages/crm_mongodb.html` | Estado del servidor y control manual de sincronización |
| `/api/health` | Estado del servidor y ping en vivo a MongoDB Atlas |

## Estructura

```text
js/        lógica por página, capa de almacenamiento con merge por updatedAt y auth
pages/     páginas HTML de cada vista
server.js  servidor Express + MongoDB Atlas (auth Bearer, scrypt, roles y workspaces)
```

## Seguridad

- Nunca subas el archivo `.env` a GitHub. Usa `.env.example` como plantilla.
- Las contraseñas se almacenan con `scrypt` + sal aleatoria por usuario y las sesiones usan tokens Bearer con expiración automática.
- Si una contraseña de base de datos llega a exponerse, rótala de inmediato en Atlas (**Database Access**).
