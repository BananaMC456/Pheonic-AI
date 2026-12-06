// language: JavaScript (Node 20+), file: lib/storage.js
// One interface, two backends: Redis (Upstash/KV) + Vercel Blob when the env
// vars exist, plain files on disk otherwise. Serverless has no writable disk.
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const UPLOAD_DIR = process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(ROOT, 'public', 'assets', 'uploads');

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN || '';

const kvEnabled = () => Boolean(KV_URL && KV_TOKEN);
const blobEnabled = () => Boolean(BLOB_TOKEN);

const KEY_SERVERS = 'maceaura:servers';
const KEY_CONFIG = 'maceaura:config';

// ------------------------------------------------------------------ redis ---

async function kvGet(key) {
  const res = await fetch(`${KV_URL}/get/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${KV_TOKEN}` },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`KV read failed: ${res.status}`);
  const body = await res.json();
  return body.result ?? null;
}

async function kvSet(key, value) {
  const res = await fetch(`${KV_URL}/set/${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KV_TOKEN}`, 'Content-Type': 'text/plain' },
    body: value,
  });
  if (!res.ok) throw new Error(`KV write failed: ${res.status}`);
}

// ------------------------------------------------------------------- disk ---

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJsonFile(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2));
  await fsp.rename(tmp, file);
}

// ---------------------------------------------------------------- records ---

async function getRecord(key, file, fallback) {
  if (kvEnabled()) {
    const raw = await kvGet(key);
    if (raw == null) return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }
  return readJsonFile(file, fallback);
}

async function setRecord(key, file, value) {
  if (kvEnabled()) return kvSet(key, JSON.stringify(value));
  return writeJsonFile(file, value);
}

const getServers = (fallback) => getRecord(KEY_SERVERS, path.join(DATA_DIR, 'servers.json'), fallback);
const setServers = (value) => setRecord(KEY_SERVERS, path.join(DATA_DIR, 'servers.json'), value);
const getConfig = (fallback) => getRecord(KEY_CONFIG, path.join(DATA_DIR, 'config.json'), fallback);
const setConfig = (value) => setRecord(KEY_CONFIG, path.join(DATA_DIR, 'config.json'), value);

// ----------------------------------------------------------------- uploads ---

const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

async function saveUpload(buffer, ext) {
  const name = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  if (blobEnabled()) {
    const { put } = require('@vercel/blob');
    const { url } = await put(`uploads/${name}`, buffer, {
      access: 'public',
      contentType: MIME[ext],
      token: BLOB_TOKEN,
      addRandomSuffix: false,
    });
    return url;
  }
  await fsp.mkdir(UPLOAD_DIR, { recursive: true });
  await fsp.writeFile(path.join(UPLOAD_DIR, name), buffer);
  return `/assets/uploads/${name}`;
}

async function deleteUpload(url) {
  if (!url) return;
  if (blobEnabled() && /^https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\//i.test(url)) {
    const { del } = require('@vercel/blob');
    await del(url, { token: BLOB_TOKEN }).catch(() => {});
    return;
  }
  // Only ever unlink files this app wrote.
  if (!url.startsWith('/assets/uploads/')) return;
  await fsp.unlink(path.join(UPLOAD_DIR, path.basename(url))).catch(() => {});
}

module.exports = {
  DATA_DIR,
  UPLOAD_DIR,
  kvEnabled,
  blobEnabled,
  getServers,
  setServers,
  getConfig,
  setConfig,
  saveUpload,
  deleteUpload,
  backend: () => ({
    store: kvEnabled() ? 'redis' : 'disk',
    uploads: blobEnabled() ? 'blob' : 'disk',
  }),
};
