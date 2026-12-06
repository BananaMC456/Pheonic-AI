// language: JavaScript (Node 20+), file: lib/auth.js
// Stateless admin session: HMAC-signed cookie, no server-side store, so it
// survives serverless cold starts and multiple instances.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const COOKIE = 'maceaura.auth';
const TTL_MS = 12 * 60 * 60 * 1000;

function localSecret() {
  const file = path.join(process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..', 'data'), 'secret.key');
  try {
    const value = fs.readFileSync(file, 'utf8').trim();
    if (value) return value;
  } catch { /* first boot */ }
  const value = crypto.randomBytes(48).toString('hex');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value, { mode: 0o600 });
  } catch {
    console.warn('  No writable DATA_DIR and no AUTH_SECRET set: sessions will not survive a restart.');
  }
  return value;
}

let cachedSecret = null;
function secret() {
  if (cachedSecret) return cachedSecret;
  cachedSecret = process.env.AUTH_SECRET || process.env.ADMIN_PASSWORD || localSecret();
  return cachedSecret;
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

function sign(payload) {
  const body = b64url(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function verify(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const expected = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload?.email || !payload?.exp || Date.now() > payload.exp) return null;
  return payload;
}

function readCookie(req, name) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

const sessionOf = (req) => verify(readCookie(req, COOKIE));

function issue(req, res, email) {
  res.cookie(COOKIE, sign({ email, exp: Date.now() + TTL_MS }), {
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure,
    path: '/',
    maxAge: TTL_MS,
  });
}

function clear(res) {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'strict', path: '/' });
}

module.exports = { COOKIE, sessionOf, issue, clear };
