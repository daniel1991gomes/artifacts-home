// Reads artifact files from a private GitHub repo, with an offline cache in IndexedDB.
import * as db from './db.js';

export const getSettings = () => db.get('settings');
export const saveSettings = s => db.set('settings', s);

export class AuthError extends Error {}

async function fetchRaw({ owner, repo, branch, token }, path) {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}` +
    `/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(branch)}`;
  const res = await fetch(url, {
    cache: 'no-store',
    headers: {
      Accept: 'application/vnd.github.raw+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (res.status === 401 || res.status === 403) throw new AuthError(`GitHub refused the token (${res.status})`);
  if (!res.ok) throw new Error(`GitHub returned ${res.status} for ${path}`);
  return res.text();
}

// Network first, cache as fallback. Returns { text, offline }.
export async function readFile(settings, path) {
  const key = `file:${path}`;
  try {
    const text = await fetchRaw(settings, path);
    await db.set(key, text);
    return { text, offline: false };
  } catch (err) {
    if (err instanceof AuthError) throw err;
    const text = await db.get(key);
    if (text == null) throw err;
    return { text, offline: true };
  }
}

export async function readIndex(settings) {
  const { text, offline } = await readFile(settings, 'index.json');
  const { artifacts = [] } = JSON.parse(text);
  artifacts.sort((a, b) =>
    (b.pinned === true) - (a.pinned === true) ||
    (a.order ?? Infinity) - (b.order ?? Infinity) ||
    a.title.localeCompare(b.title));
  return { artifacts, offline };
}

export const readArtifact = (settings, id) => readFile(settings, `artifacts/${id}/index.html`);
