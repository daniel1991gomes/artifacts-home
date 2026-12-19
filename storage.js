// Where artifacts' saved state lives.
//   browserStorage: IndexedDB on this device (GitHub Pages version).
//   folderStorage:  data.json in the synced folder, through the local server.
// Both: get(id) → value, set(id, value), onEvent(fn) with { type: 'data', id, value } | { type: 'artifacts' }.
import * as db from './db.js';

async function deviceId() {
  let id = await db.get('deviceId');
  if (!id) await db.set('deviceId', (id = crypto.randomUUID().slice(0, 8)));
  return id;
}

export function browserStorage() {
  const channel = new BroadcastChannel('artifacts-home');
  const listeners = [];
  channel.onmessage = ({ data }) => listeners.forEach(fn => fn({ type: 'data', id: data.id, value: data.value }));
  return {
    async get(id) {
      return (await db.get(`data:${id}`))?.value ?? {};
    },
    async set(id, value) {
      await db.set(`data:${id}`, { value, updatedAt: Date.now(), device: await deviceId() });
      channel.postMessage({ id, value });
    },
    onEvent: fn => listeners.push(fn),
  };
}

export function folderStorage() {
  const seen = new Map(); // id → updatedAt of the copy this page last read or wrote
  const listeners = [];
  const emit = event => listeners.forEach(fn => fn(event));

  const events = new EventSource('api/events');
  events.onmessage = ({ data }) => {
    const event = JSON.parse(data);
    if (event.type === 'artifacts') return emit(event);
    if (event.type !== 'data' || seen.get(event.id) === event.record.updatedAt) return; // our own write
    seen.set(event.id, event.record.updatedAt);
    emit({ type: 'data', id: event.id, value: event.record.value });
  };

  async function request(url, init) {
    const res = await fetch(url, { cache: 'no-store', ...init });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? `Server returned ${res.status}`);
    return body;
  }

  return {
    async get(id) {
      const record = await request(`api/data/${encodeURIComponent(id)}`);
      seen.set(id, record.updatedAt);
      return record.value ?? {};
    },
    async set(id, value) {
      const { record } = await request(`api/data/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value, device: await deviceId(), baseUpdatedAt: seen.get(id) ?? null }),
      });
      seen.set(id, record.updatedAt);
    },
    onEvent: fn => listeners.push(fn),
  };
}
