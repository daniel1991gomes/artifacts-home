import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createFolder } from '../folder.mjs';
import { startServer } from '../server.mjs';

const HTML = '<!DOCTYPE html><html><head><title>t</title></head><body>hi</body></html>';
let root, server, base;

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'artifacts-'));
  server = await startServer({ root, port: 0 });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true });
});

test('save creates and updates an artifact, and keeps index.json in step', async () => {
  const folder = createFolder(root);
  const first = await folder.save({ id: 'todo', title: 'To do', icon: '✅', html: HTML });
  assert.equal(first.created, true);
  assert.equal(first.manifest.version, 1);

  const second = await folder.save({ id: 'todo', html: HTML.replace('hi', 'hello') });
  assert.equal(second.created, false);
  assert.equal(second.manifest.version, 2);
  assert.equal(second.manifest.title, 'To do', 'title kept when not given');
  assert.equal(second.manifest.created, first.manifest.created);

  const index = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'));
  assert.deepEqual(index.artifacts.map(a => [a.id, a.version]), [['todo', 2]]);
  assert.match((await folder.read('todo')).html, /hello/);
});

test('save rejects bad ids, missing titles and empty html', async () => {
  const folder = createFolder(root);
  await assert.rejects(folder.save({ id: '../evil', title: 'x', html: HTML }), /Invalid artifact id/);
  await assert.rejects(folder.save({ id: 'Upper', title: 'x', html: HTML }), /Invalid artifact id/);
  await assert.rejects(folder.save({ id: 'new-one', html: HTML }), /title is required/);
  await assert.rejects(folder.save({ id: 'todo', html: ' ' }), /html is required/);
});

test('saving code never touches data.json', async () => {
  const folder = createFolder(root);
  await folder.writeData('todo', { value: { ticks: [1] }, device: 'a', baseUpdatedAt: null });
  await folder.save({ id: 'todo', html: HTML });
  assert.deepEqual((await folder.readData('todo')).value, { ticks: [1] });
});

test('a stale write keeps the replaced copy as a conflict file', async () => {
  const folder = createFolder(root);
  await folder.save({ id: 'conflicts', title: 'C', html: HTML });
  const { record: a } = await folder.writeData('conflicts', { value: { n: 1 }, device: 'phone', baseUpdatedAt: null });
  // The desktop writes without having seen the phone's copy.
  const { conflict } = await folder.writeData('conflicts', { value: { n: 2 }, device: 'desktop', baseUpdatedAt: null });
  assert.match(conflict, /^data\.conflict-phone-\d+\.json$/);
  const kept = JSON.parse(await readFile(join(root, 'artifacts', 'conflicts', conflict), 'utf8'));
  assert.deepEqual(kept.value, { n: 1 });
  assert.equal(kept.updatedAt, a.updatedAt);
  // A write based on the latest copy is not a conflict.
  const latest = await folder.readData('conflicts');
  const third = await folder.writeData('conflicts', { value: { n: 3 }, device: 'phone', baseUpdatedAt: latest.updatedAt });
  assert.equal(third.conflict, null);
  assert.ok(third.record.updatedAt > latest.updatedAt);
});

test('list skips folders without a manifest or html', async () => {
  const folder = createFolder(root);
  await writeFile(join(root, 'artifacts', 'todo', '..', 'stray.txt'), 'x');
  const ids = (await folder.list()).map(a => a.id);
  assert.ok(ids.includes('todo') && !ids.includes('stray.txt'));
});

test('server: serves the app and the folder', async () => {
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>Artifacts<\/title>/);

  assert.deepEqual(await (await fetch(`${base}/api/config`)).json(), { kind: 'local' });
  const index = await (await fetch(`${base}/api/files/index.json`)).json();
  assert.ok(index.artifacts.some(a => a.id === 'todo'));
  assert.match(await (await fetch(`${base}/api/files/artifacts/todo/index.html`)).text(), /<html>/);
});

test('server: data round trip and errors', async () => {
  const put = (id, body, type = 'application/json') =>
    fetch(`${base}/api/data/${id}`, { method: 'PUT', headers: { 'Content-Type': type }, body: JSON.stringify(body) });

  const empty = await (await fetch(`${base}/api/data/conflicts-none`)).json();
  assert.deepEqual(empty.value, {});

  const before = await (await fetch(`${base}/api/data/todo`)).json();
  const res = await put('todo', { value: { ok: true }, device: 'test', baseUpdatedAt: before.updatedAt });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).conflict, null);
  assert.deepEqual((await (await fetch(`${base}/api/data/todo`)).json()).value, { ok: true });

  assert.equal((await put('missing', { value: {} })).status, 404);
  assert.equal((await put('..%2Fx', { value: {} })).status, 400);
  assert.equal((await put('todo', { value: {} }, 'text/plain')).status, 415);
  assert.equal((await fetch(`${base}/api/files/artifacts/nope/index.html`)).status, 404);
  assert.equal((await fetch(`${base}/local/server.mjs`)).status, 404, 'only app files are served');
  assert.equal((await fetch(`${base}/..%2F..%2Fetc/passwd`)).status, 404);
});

test('server: refuses other host names (DNS rebinding)', async () => {
  const { request } = await import('node:http');
  const status = await new Promise((ok, fail) => {
    request(`${base}/api/config`, { headers: { Host: 'evil.example:80' } }, res => ok(res.statusCode)).on('error', fail).end();
  });
  assert.equal(status, 403);
});

test('server: pushes changes made outside the app', async () => {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/events`, { signal: controller.signal });
  const reader = res.body.getReader();
  const events = [];
  const reading = (async () => {
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ done: true }));
      if (done) return;
      buf += new TextDecoder().decode(value);
      for (const m of buf.matchAll(/^data: (.+)$/gm)) events.push(JSON.parse(m[1]));
      buf = buf.slice(buf.lastIndexOf('\n') + 1);
    }
  })();
  await new Promise(r => setTimeout(r, 100));

  // As if Syncthing brought a newer copy from the phone.
  const record = { value: { from: 'phone' }, updatedAt: Date.now() + 1000, device: 'phone' };
  await writeFile(join(root, 'artifacts', 'todo', 'data.json'), JSON.stringify(record));
  await createFolder(root).save({ id: 'brand-new', title: 'New', html: HTML });

  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && !(events.some(e => e.type === 'data') && events.some(e => e.type === 'artifacts'))) {
    await new Promise(r => setTimeout(r, 50));
  }
  controller.abort();
  await reading;
  const data = events.find(e => e.type === 'data' && e.id === 'todo');
  assert.deepEqual(data?.record.value, { from: 'phone' });
  assert.ok(events.some(e => e.type === 'artifacts'));
});

test('mcp: list, save and read artifacts over stdio', async () => {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../mcp.mjs', import.meta.url)), root],
  }));
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), ['list_artifacts', 'read_artifact', 'save_artifact']);
    assert.match(client.getInstructions() ?? '', /store\.get/);

    const saved = await client.callTool({ name: 'save_artifact', arguments: { id: 'from-mcp', title: 'From MCP', icon: '🤖', html: HTML } });
    assert.match(saved.content[0].text, /Created "From MCP" \(from-mcp\), version 1/);

    const list = JSON.parse((await client.callTool({ name: 'list_artifacts', arguments: {} })).content[0].text);
    assert.ok(list.some(a => a.id === 'from-mcp' && a.icon === '🤖'));

    const read = JSON.parse((await client.callTool({ name: 'read_artifact', arguments: { id: 'todo', include_data: true } })).content[0].text);
    assert.equal(read.manifest.id, 'todo');
    assert.ok('data' in read);

    const bad = await client.callTool({ name: 'save_artifact', arguments: { id: '../x', title: 'x', html: HTML } });
    assert.equal(bad.isError, true);
    const missing = await client.callTool({ name: 'read_artifact', arguments: { id: 'nope' } });
    assert.equal(missing.isError, true);
    assert.ok(!(await readdir(join(root, 'artifacts'))).includes('x'));
  } finally {
    await client.close();
  }
});
