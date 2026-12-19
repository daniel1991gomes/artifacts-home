// Reads artifact files from a private GitHub repo, with an offline cache in IndexedDB.
import * as db from './db.js';

export const getSettings = () => db.get('settings');
export const saveSettings = s => db.set('settings', s);

export class AuthError extends Error {}

const TIMEOUT_MS = 8000; // slow network: fall back to the cache instead of hanging

async function fetchRaw({ owner, repo, branch, token }, path) {
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}` +
    `/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(branch)}`;
  const res = await fetch(url, {
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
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

// Network first, cache as fallback. Returns { text, error }; error is set when the cache was used.
export async function readFile(settings, path) {
  const key = `file:${settings.owner}/${settings.repo}@${settings.branch}:${path}`;
  try {
    const text = await fetchRaw(settings, path);
    await db.set(key, text);
    return { text, error: null };
  } catch (err) {
    const text = await db.get(key);
    if (text == null) throw err;
    return { text, error: err };
  }
}

// Network only, for checking new settings before saving them.
export const check = settings => fetchRaw(settings, 'index.json').then(JSON.parse);

export async function readIndex(settings) {
  const { text, error } = await readFile(settings, 'index.json');
  const { artifacts = [] } = JSON.parse(text);
  artifacts.sort((a, b) =>
    (b.pinned === true) - (a.pinned === true) ||
    (a.order ?? Infinity) - (b.order ?? Infinity) ||
    a.title.localeCompare(b.title));
  return { artifacts, error };
}

export const isValidId = id => /^[a-z0-9][a-z0-9-]*$/.test(id);

export function readArtifact(settings, id) {
  if (!isValidId(id)) return Promise.reject(new Error(`"${id}" is not a valid artifact id`));
  return readFile(settings, `artifacts/${id}/index.html`);
}
