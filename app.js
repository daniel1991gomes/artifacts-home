import * as source from './source.js';
import * as sandbox from './sandbox.js';

const $ = sel => document.querySelector(sel);
const views = { home: $('#home'), viewer: $('#viewer'), setup: $('#setup') };
const frame = $('#frame');

let artifacts = [];

function showView(name, title = 'Artifacts') {
  for (const [key, el] of Object.entries(views)) el.hidden = key !== name;
  $('#title').textContent = title;
  $('#back').hidden = name === 'home';
  $('#refresh').hidden = name === 'setup';
  if (name !== 'viewer') sandbox.close(frame);
}

function setStatus(text) {
  $('#status').textContent = text;
}

function renderTiles() {
  const list = $('#tiles');
  list.replaceChildren(...artifacts.map(a => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.className = 'tile';
    btn.innerHTML = '<span class="icon"></span><span class="name"></span>';
    btn.querySelector('.icon').textContent = a.icon || '📄';
    btn.querySelector('.name').textContent = a.title;
    btn.onclick = () => { location.hash = `#/a/${encodeURIComponent(a.id)}`; };
    li.append(btn);
    return li;
  }));
  if (!artifacts.length) setStatus('No artifacts yet.');
}

async function loadHome(settings) {
  showView('home');
  setStatus('Loading…');
  try {
    const { artifacts: list, offline } = await source.readIndex(settings);
    artifacts = list;
    setStatus(offline ? 'Offline: showing the last copy.' : '');
    renderTiles();
  } catch (err) {
    setStatus(err instanceof source.AuthError
      ? `${err.message}. Check the token in settings.`
      : `Could not load artifacts: ${err.message}`);
  }
}

async function openArtifact(settings, id) {
  const meta = artifacts.find(a => a.id === id);
  showView('viewer', meta?.title ?? id);
  try {
    const { text } = await source.readArtifact(settings, id);
    sandbox.show(frame, id, text);
  } catch (err) {
    showView('home');
    setStatus(`Could not open ${id}: ${err.message}`);
  }
}

async function openSetup() {
  const s = await source.getSettings();
  const form = $('#setup-form');
  if (s) for (const key of ['owner', 'repo', 'branch', 'token']) form.elements[key].value = s[key];
  $('#setup-cancel').hidden = !s;
  showView('setup', 'Settings');
}

async function route() {
  const settings = await source.getSettings();
  if (!settings) return openSetup();
  const hash = location.hash;
  if (hash === '#/settings') return openSetup();
  const m = hash.match(/^#\/a\/(.+)$/);
  if (m) {
    if (!artifacts.length) await loadHome(settings);
    return openArtifact(settings, decodeURIComponent(m[1]));
  }
  return loadHome(settings);
}

$('#setup-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target.elements;
  await source.saveSettings({
    owner: f.owner.value.trim(),
    repo: f.repo.value.trim(),
    branch: f.branch.value.trim() || 'main',
    token: f.token.value.trim(),
  });
  artifacts = [];
  location.hash === '' ? route() : (location.hash = '');
});

$('#setup-cancel').onclick = () => { location.hash = ''; };
$('#settings').onclick = () => { location.hash = '#/settings'; };
$('#back').onclick = () => { location.hash = ''; };
$('#refresh').onclick = () => { artifacts = []; route(); };
window.addEventListener('hashchange', route);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
route();
