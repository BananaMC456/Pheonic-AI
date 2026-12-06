// language: JavaScript (Node 20+), file: server.js
// Serves the portfolio, exposes the servers API, hosts the admin panel at /admin.
// Runs as a normal Node process locally and as a serverless function on Vercel.
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');

const storage = require('./lib/storage');
const auth = require('./lib/auth');

const ROOT = __dirname;

// The bundler can place this file one level below the project root, so resolve
// asset and view folders by probing the likely roots instead of trusting __dirname.
function findDir(relative) {
  const roots = [__dirname, path.join(__dirname, '..'), process.cwd(), path.join(process.cwd(), '..')];
  return roots.map((root) => path.join(root, relative)).find((candidate) => fs.existsSync(candidate)) || path.join(__dirname, relative);
}

const ASSET_DIR = findDir(path.join('public', 'assets'));
const VIEW_DIR = findDir('views');
const PORT = Number(process.env.PORT) || 12000;
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@localhost').toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_TRIES = 8;
const MAX_SERVERS = 60;

const SEED_SERVERS = [
  { id: 'swiftsmp', name: 'SwiftSMP', tag: 'MINECRAFT SERVER PROJECT', description: 'SMP community project with custom gameplay systems and a polished player experience.', logo: '/assets/shulkermc-logo.png', monogram: 'S', featured: true, ip: '' },
  { id: 'candlemc-featured', name: 'CandleMC', tag: 'MINECRAFT SERVER PROJECT', description: 'Custom server brand explored through logo direction, resource-pack presentation and website design.', logo: '/assets/candlemc-logo.png', monogram: 'C', featured: true, ip: '' },
  { id: 'minecrest-featured', name: 'MineCrest', tag: 'MINECRAFT SERVER PROJECT', description: 'A server project with a distinctive visual identity, player-facing presentation and gameplay-focused setup.', logo: '/assets/minecrest-logo.png', monogram: 'M', featured: true, ip: '' },
  { id: 'shulkermc', name: 'ShulkerMC', tag: 'MINECRAFT SERVER', description: 'Server brand focused on a polished multiplayer experience, custom features and a memorable community identity.', logo: '', monogram: 'S', featured: false, ip: '' },
  { id: 'minecrest', name: 'MineCrest', tag: 'MINECRAFT SERVER', description: 'A server project with a distinctive visual identity, player-facing presentation and gameplay-focused setup.', logo: '', monogram: 'M', featured: false, ip: '' },
  { id: 'candlemc', name: 'CandleMC', tag: 'MINECRAFT SERVER', description: 'A custom server brand explored through logo direction, resource-pack presentation and website design.', logo: '', monogram: 'C', featured: false, ip: '' },
  { id: 'shogunmc', name: 'ShogunMC', tag: 'MINECRAFT SERVER', description: 'A server identity concept built around a strong name, recognizable branding and a cohesive player experience.', logo: '', monogram: 'S', featured: false, ip: '' },
  { id: 'cherrycraft', name: 'CherryCraft', tag: 'MINECRAFT SERVER', description: 'A community server brand with room for custom visuals, server systems and a clean, consistent presentation.', logo: '', monogram: 'C', featured: false, ip: '' },
  { id: 'feralsmp', name: 'FeralSMP', tag: 'MINECRAFT SERVER', description: 'An SMP project with bold branding direction and a focus on a distinctive, modern Minecraft identity.', logo: '', monogram: 'F', featured: false, ip: '' },
  { id: 'minegreat', name: 'Minegreat', tag: 'MINECRAFT SERVER', description: 'A server project included in my portfolio of Minecraft community and development work.', logo: '', monogram: 'M', featured: false, ip: '' },
];

// --------------------------------------------------------------- helpers ----

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

function normaliseMonogram(value, name) {
  const raw = clean(value, 2);
  if (raw) return raw;
  const first = clean(name, 80).replace(/[^A-Za-z0-9]/g, '')[0];
  return (first || '?').toUpperCase();
}

const BLOB_URL = /^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\/[^\s"'<>]+$/i;

function safeLogo(value) {
  const url = clean(value, 400);
  if (!url) return '';
  if (url.startsWith('/assets/') && !url.includes('..') && !url.includes('\\')) return url;
  if (BLOB_URL.test(url)) return url;
  return '';
}

function buildServer(input, existing = {}) {
  const name = clean(input.name, 80);
  if (!name) throw new HttpError(400, 'Server name is required.');
  return {
    id: existing.id || crypto.randomUUID(),
    name,
    tag: clean(input.tag, 60) || 'MINECRAFT SERVER',
    description: clean(input.description, 400),
    ip: clean(input.ip, 60),
    logo: safeLogo(input.logo),
    monogram: normaliseMonogram(input.monogram, name),
    featured: Boolean(input.featured),
  };
}

async function readServers() {
  const list = await storage.getServers(null);
  if (Array.isArray(list)) return list;
  await storage.setServers(SEED_SERVERS);
  return SEED_SERVERS;
}

// ------------------------------------------------------------------- auth ---

const attempts = new Map();

function throttle(ip) {
  const entry = attempts.get(ip);
  if (!entry || Date.now() > entry.resetAt) return;
  if (entry.count >= LOGIN_MAX_TRIES) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
}

function recordFailure(ip) {
  const entry = attempts.get(ip);
  if (!entry || Date.now() > entry.resetAt) attempts.set(ip, { count: 1, resetAt: Date.now() + LOGIN_WINDOW_MS });
  else entry.count += 1;
}

// Env password wins; a stored bcrypt hash is the fallback for a panel-managed login.
async function credentials() {
  if (ADMIN_PASSWORD) return { email: ADMIN_EMAIL, check: (given) => given === ADMIN_PASSWORD };
  const config = await storage.getConfig(null);
  if (config?.email && config?.passwordHash) {
    return { email: config.email, check: (given) => bcrypt.compare(given, config.passwordHash) };
  }
  return null;
}

// -------------------------------------------------------------- app setup ---

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  const nonce = crypto.randomBytes(18).toString('base64');
  res.locals.nonce = nonce;
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: https://*.public.blob.vercel-storage.com",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    req.secure ? 'upgrade-insecure-requests' : '',
  ].filter(Boolean).join('; ');

  res.set({
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'X-Robots-Tag': 'noai, noimageai',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

app.use((req, res, next) => {
  if (req.method !== 'GET') {
    res.on('finish', () => console.log(`${new Date().toISOString()} ${req.method} ${req.originalUrl} -> ${res.statusCode} from ${req.ip}`));
  }
  next();
});

app.use(express.json({ limit: '128kb', type: 'application/json' }));

app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store, max-age=0');
  next();
});

// Blocks cross-site form posts; browsers always send Origin on cross-origin writes.
app.use((req, res, next) => {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  try {
    if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Cross-origin request blocked.' });
  } catch {
    return res.status(403).json({ error: 'Bad origin.' });
  }
  next();
});

// Assets answer only to this site: no hotlinking, no directory listings.
app.use('/assets', (req, res, next) => {
  const ref = req.get('referer');
  if (ref) {
    try {
      if (new URL(ref).host !== req.get('host')) return res.status(403).end();
    } catch {
      return res.status(403).end();
    }
  }
  next();
}, express.static(ASSET_DIR, { maxAge: '7d', index: false, dotfiles: 'deny' }));

const requireAdmin = (req, res, next) => {
  if (auth.sessionOf(req)) return next();
  res.status(401).json({ error: 'Not signed in.' });
};

// ------------------------------------------------------------------- auth ---

const DUMMY_HASH = '$2a$12$C6UzMDM.H6dfI/f/IKcEe.7pGGbYx3xyR8Zm5UnxZ1EYBqCLsLPzO';

app.post('/api/login', async (req, res, next) => {
  try {
    throttle(req.ip);
    const email = clean(req.body?.email, 120).toLowerCase();
    const password = String(req.body?.password ?? '');
    const cfg = await credentials();

    // Always run one comparison so timing does not reveal which field was wrong.
    const emailOk = Boolean(cfg) && email === cfg.email;
    const passOk = cfg ? await cfg.check(password) : await bcrypt.compare(password, DUMMY_HASH);
    if (!emailOk || !passOk) {
      recordFailure(req.ip);
      throw new HttpError(401, 'Wrong email or password.');
    }

    attempts.delete(req.ip);
    auth.issue(req, res, cfg.email);
    res.json({ ok: true, email: cfg.email });
  } catch (err) {
    next(err);
  }
});

app.post('/api/logout', (req, res) => {
  auth.clear(res);
  res.json({ ok: true });
});

app.get('/api/session', (req, res) => {
  const session = auth.sessionOf(req);
  res.json({ authenticated: Boolean(session), email: session?.email || null });
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, ...storage.backend(), credentials: ADMIN_PASSWORD ? 'env' : 'stored' });
});

// ---------------------------------------------------------------- servers ---

app.get('/api/servers', async (req, res, next) => {
  try {
    res.json(await readServers());
  } catch (err) {
    next(err);
  }
});

app.post('/api/servers', requireAdmin, async (req, res, next) => {
  try {
    const list = await readServers();
    if (list.length >= MAX_SERVERS) throw new HttpError(400, 'Server limit reached. Remove one first.');
    list.push(buildServer(req.body));
    await storage.setServers(list);
    res.status(201).json(list);
  } catch (err) {
    next(err);
  }
});

app.put('/api/servers/:id', requireAdmin, async (req, res, next) => {
  try {
    const list = await readServers();
    const index = list.findIndex((s) => s.id === req.params.id);
    if (index === -1) throw new HttpError(404, 'Server not found.');
    const previous = list[index];
    list[index] = buildServer(req.body, previous);
    await storage.setServers(list);
    if (previous.logo !== list[index].logo) await storage.deleteUpload(previous.logo);
    res.json(list);
  } catch (err) {
    next(err);
  }
});

app.delete('/api/servers/:id', requireAdmin, async (req, res, next) => {
  try {
    const list = await readServers();
    const index = list.findIndex((s) => s.id === req.params.id);
    if (index === -1) throw new HttpError(404, 'Server not found.');
    const [removed] = list.splice(index, 1);
    await storage.setServers(list);
    await storage.deleteUpload(removed.logo);
    res.json(list);
  } catch (err) {
    next(err);
  }
});

app.post('/api/servers/reorder', requireAdmin, async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    const list = await readServers();
    const byId = new Map(list.map((s) => [s.id, s]));
    const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
    for (const server of list) if (!ordered.includes(server)) ordered.push(server);
    await storage.setServers(ordered);
    res.json(ordered);
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------- upload ---

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    const ok = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.mimetype);
    cb(ok ? null : new HttpError(400, 'Use a PNG, JPG, WEBP or GIF image.'), ok);
  },
});

// Trusting the extension is not enough; check the actual file signature.
function sniffImage(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf.toString('ascii', 0, 4) === 'GIF8') return 'gif';
  return null;
}

app.post('/api/upload', requireAdmin, upload.single('image'), async (req, res, next) => {
  try {
    if (!req.file) throw new HttpError(400, 'No image received.');
    const ext = sniffImage(req.file.buffer);
    if (!ext) throw new HttpError(400, 'That file is not a real image.');
    res.status(201).json({ url: await storage.saveUpload(req.file.buffer, ext) });
  } catch (err) {
    next(err);
  }
});

// ------------------------------------------------------------------ pages ---

function sendPage(res, file) {
  let html = fs.readFileSync(path.join(VIEW_DIR, file), 'utf8');
  html = html.replace(/<script(?![^>]*\bsrc=)/g, `<script nonce="${res.locals.nonce}"`);
  res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.send(html);
}

app.get(['/', '/index.html'], (req, res) => sendPage(res, 'index.html'));
app.get(['/admin', '/admin.html'], (req, res) => sendPage(res, 'admin.html'));

const NOT_FOUND_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>404 — MaceAura_</title>
<style>html,body{height:100%;margin:0;display:grid;place-items:center;background:#fffbed;color:#080808;font:600 16px/1.5 Manrope,system-ui,sans-serif}
.card{border:2px solid #111;border-radius:16px;background:#fff;box-shadow:8px 9px 0 #111;padding:34px 38px;text-align:center;max-width:420px}
h1{margin:0 0 6px;font-size:44px;letter-spacing:-.05em}p{margin:0 0 18px;color:#6a655c;font-weight:400;font-size:14px}
a{display:inline-block;background:#ffd400;border:2px solid #111;border-radius:10px;box-shadow:4px 5px 0 #111;color:#080808;text-decoration:none;padding:10px 18px;font-size:13px}</style>
</head><body><div class="card"><h1>404</h1><p>That page does not exist.</p><a href="/">Back to the portfolio</a></div></body></html>`;

app.use((req, res) => {
  if (req.path.startsWith('/api/') || req.method !== 'GET') return res.status(404).json({ error: 'Not found.' });
  res.status(404).set('Content-Type', 'text/html; charset=utf-8').send(NOT_FOUND_HTML);
});

app.use((err, req, res, _next) => {
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  const message = status === 500 ? 'Server error.' : err.message;
  if (status === 500) console.error(err);
  res.status(status).json({ error: message });
});

module.exports = app;

if (require.main === module) {
  app.listen(PORT, () => {
    const back = storage.backend();
    console.log(`MaceAura_ portfolio on http://localhost:${PORT} · admin at /admin`);
    console.log(`  store: ${back.store} · uploads: ${back.uploads} · login: ${ADMIN_PASSWORD ? 'env' : 'stored hash'}`);
  });
}
