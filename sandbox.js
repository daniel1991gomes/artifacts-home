// Runs an artifact in a sandboxed iframe and serves its `store` calls.
import * as db from './db.js';

// Blocks all network access from inside the artifact.
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data: blob:; font-src data:; media-src data: blob:";

// Injected into every artifact as `window.store`.
const SHIM = `(() => {
  let seq = 0;
  const pending = new Map();
  const listeners = [];
  addEventListener('message', e => {
    if (e.source !== parent) return;
    const m = e.data || {};
    if (m.type === 'store:reply') {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      m.error ? p.reject(new Error(m.error)) : p.resolve(m.value);
    } else if (m.type === 'store:change') {
      listeners.forEach(fn => fn(m.value));
    }
  });
  const call = (op, value) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    parent.postMessage({ type: 'store', op, id, value }, '*');
  });
  window.store = Object.freeze({
    get: () => call('get'),
    set: value => call('set', value),
    onChange: fn => { listeners.push(fn); },
  });
})();`;

function inject(html) {
  const head = `<meta http-equiv="Content-Security-Policy" content="${CSP}"><script>${SHIM}</script>`;
  const m = html.match(/<head[^>]*>/i);
  return m ? html.replace(m[0], m[0] + head) : head + html;
}

async function deviceId() {
  let id = await db.get('deviceId');
  if (!id) await db.set('deviceId', (id = crypto.randomUUID().slice(0, 8)));
  return id;
}

const dataKey = id => `data:${id}`;
const channel = new BroadcastChannel('artifacts-home');

let current = null; // { id, frame }

window.addEventListener('message', async e => {
  if (!current || e.source !== current.frame.contentWindow) return;
  const { type, op, id, value } = e.data || {};
  if (type !== 'store') return;
  const artifactId = current.id;
  const reply = msg => e.source.postMessage({ type: 'store:reply', id, ...msg }, '*');
  try {
    if (op === 'get') {
      const rec = await db.get(dataKey(artifactId));
      reply({ value: rec?.value ?? {} });
    } else if (op === 'set') {
      const clean = JSON.parse(JSON.stringify(value ?? {}));
      await db.set(dataKey(artifactId), { value: clean, updatedAt: Date.now(), device: await deviceId() });
      channel.postMessage({ artifactId, value: clean });
      reply({ value: true });
    } else {
      reply({ error: `Unknown store op: ${op}` });
    }
  } catch (err) {
    reply({ error: String(err.message || err) });
  }
});

// Another tab changed this artifact's data.
channel.onmessage = ({ data }) => {
  if (current?.id === data.artifactId) {
    current.frame.contentWindow?.postMessage({ type: 'store:change', value: data.value }, '*');
  }
};

// A fresh iframe per artifact, so loading one never adds a browser history entry.
export function show(container, id, html) {
  close(container);
  const frame = document.createElement('iframe');
  frame.title = id;
  frame.sandbox = 'allow-scripts allow-modals allow-forms';
  frame.srcdoc = inject(html);
  current = { id, frame };
  container.append(frame);
}

export function close(container) {
  current = null;
  container.replaceChildren();
}
