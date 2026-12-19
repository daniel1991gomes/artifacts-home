// Reads and writes the artifacts folder. Shared by the local server and the MCP server.
//
//   <root>/index.json                   list of artifacts, rebuilt from the manifests
//   <root>/artifacts/<id>/index.html    the artifact (written by agents)
//   <root>/artifacts/<id>/manifest.json title, icon, dates, version (written by agents)
//   <root>/artifacts/<id>/data.json     saved state (written only by the home app)
import { readdir, readFile, writeFile, mkdir, rename, access } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const INDEX_FIELDS = ['id', 'title', 'icon', 'created', 'updated', 'version', 'pinned', 'order'];

export class NotFound extends Error {}

export function assertId(id) {
  if (typeof id !== 'string' || !ID.test(id)) {
    throw new Error(`Invalid artifact id "${id}": use lowercase letters, digits and hyphens`);
  }
}

const today = () => new Date().toLocaleDateString('sv'); // local YYYY-MM-DD

async function exists(path) {
  try { await access(path); return true; } catch { return false; }
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// Write to a temp file, then rename, so Syncthing and readers never see half a file.
async function writeAtomic(path, text) {
  const tmp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, path);
}

const writeJson = (path, value) => writeAtomic(path, JSON.stringify(value, null, 2) + '\n');

export function createFolder(root) {
  const dir = id => (assertId(id), join(root, 'artifacts', id));

  async function list() {
    let entries;
    try {
      entries = await readdir(join(root, 'artifacts'), { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const artifacts = [];
    for (const e of entries) {
      if (!e.isDirectory() || !ID.test(e.name)) continue;
      const manifest = await readJson(join(root, 'artifacts', e.name, 'manifest.json')).catch(() => null);
      if (!manifest?.title || !(await exists(join(root, 'artifacts', e.name, 'index.html')))) continue;
      artifacts.push(Object.fromEntries(
        INDEX_FIELDS.filter(k => k in manifest).map(k => [k, manifest[k]]).concat([['id', e.name]]),
      ));
    }
    return artifacts.sort((a, b) => a.id.localeCompare(b.id));
  }

  async function buildIndex() {
    const artifacts = await list();
    await writeJson(join(root, 'index.json'), { artifacts });
    return artifacts;
  }

  async function read(id) {
    const html = await readFile(join(dir(id), 'index.html'), 'utf8').catch(err => {
      throw err.code === 'ENOENT' ? new NotFound(`No artifact "${id}"`) : err;
    });
    return { html, manifest: await readJson(join(dir(id), 'manifest.json')) };
  }

  // Creates or updates an artifact's code and manifest. Never touches data.json.
  async function save({ id, title, icon, html, pinned, order }) {
    if (typeof html !== 'string' || !html.trim()) throw new Error('html is required');
    const folder = dir(id);
    const old = await readJson(join(folder, 'manifest.json'));
    if (!old && !title) throw new Error('title is required for a new artifact');
    const manifest = {
      ...old,
      id,
      title: title ?? old.title,
      icon: icon ?? old?.icon ?? '📄',
      created: old?.created ?? today(),
      updated: today(),
      version: (old?.version ?? 0) + 1,
    };
    if (pinned !== undefined) manifest.pinned = pinned;
    if (order !== undefined) manifest.order = order;
    await mkdir(folder, { recursive: true });
    await writeAtomic(join(folder, 'index.html'), html);
    await writeJson(join(folder, 'manifest.json'), manifest);
    await buildIndex();
    return { manifest, created: !old };
  }

  // Saved state: { value, updatedAt, device } or null.
  const readData = id => readJson(join(dir(id), 'data.json'));

  // Last write wins. If the file changed since the writer last read it (baseUpdatedAt),
  // the copy being replaced is kept as data.conflict-<device>-<time>.json.
  async function writeData(id, { value, device, baseUpdatedAt }) {
    const folder = dir(id);
    if (!(await exists(folder))) throw new NotFound(`No artifact "${id}"`);
    const current = await readData(id);
    let conflict = null;
    if (current && current.updatedAt !== baseUpdatedAt) {
      conflict = `data.conflict-${String(current.device ?? 'unknown').replace(/[^\w-]/g, '')}-${current.updatedAt}.json`;
      await writeJson(join(folder, conflict), current);
    }
    const record = { value, updatedAt: Math.max(Date.now(), (current?.updatedAt ?? 0) + 1), device };
    await writeJson(join(folder, 'data.json'), record);
    return { record, conflict };
  }

  return { root, list, buildIndex, read, save, readData, writeData };
}
