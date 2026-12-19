import * as source from './source.js';
import * as sandbox from './sandbox.js';

const $ = sel => document.querySelector(sel);
const views = { home: $('#home'), viewer: $('#viewer'), setup: $('#setup') };
const viewer = $('#viewer');

let artifacts = [];

function showView(name, title = 'Artifacts') {
  for (const [key, el] of Object.entries(views)) el.hidden = key !== name;
  $('#title').textContent = title;
  $('#back').hidden = name === 'home';
  $('#refresh').hidden = name === 'setup';
  $('#settings').hidden = name === 'setup';
  if (name !== 'viewer') sandbox.close(viewer);
}

function setStatus(text) {
  $('#status').textContent = text;
}

function describe(err) {
  if (err instanceof source.AuthError) return `${err.message}. Check the token in settings.`;
  if (err.name === 'TimeoutError') return 'GitHub took too long to answer.';
  if (err instanceof TypeError) return 'No connection.';
  return err.message;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const formatDate = iso => (iso ? dateFmt.format(new Date(`${iso}T00:00`)) : '');

function renderTiles() {
  const list = $('#tiles');
  list.replaceChildren(...artifacts.map(a => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.className = 'tile';
    btn.innerHTML = '<span class="icon"></span><span class="name"></span><span class="sub"></span>';
    btn.querySelector('.icon').textContent = a.icon || '📄';
    btn.querySelector('.name').textContent = a.title;
    btn.querySelector('.sub').textContent = a.updated ? `Updated ${formatDate(a.updated)}` : '';
    btn.onclick = () => go(`#/a/${encodeURIComponent(a.id)}`);
    li.append(btn);
    return li;
  }));
  if (!artifacts.length) setStatus('No artifacts yet.');
}

async function loadHome(settings) {
  showView('home');
  setStatus('Loading…');
  try {
    const { artifacts: list, error } = await source.readIndex(settings);
    artifacts = list;
    setStatus(error ? `Showing the last saved copy. ${describe(error)}` : '');
    renderTiles();
  } catch (err) {
    setStatus(`Could not load artifacts. ${describe(err)}`);
  }
}

async function openArtifact(settings, id) {
  const meta = artifacts.find(a => a.id === id);
  showView('viewer', meta?.title ?? id);
  try {
    const { text } = await source.readArtifact(settings, id);
    sandbox.show(viewer, id, text);
  } catch (err) {
    showView('home');
    setStatus(`Could not open ${id}. ${describe(err)}`);
  }
}

async function openSetup() {
  const s = await source.getSettings();
  const form = $('#setup-form');
  if (s) {
    for (const key of ['owner', 'repo', 'branch', 'token']) form.elements[key].value = s[key];
  } else if (location.hostname.endsWith('.github.io')) {
    // Guess: the artifacts repo belongs to whoever hosts this site.
    form.elements.owner.value = location.hostname.split('.')[0];
    form.elements.repo.value = 'my-artifacts';
  }
  $('#setup-cancel').hidden = !s;
  $('#setup-error').textContent = '';
  showView('setup', 'Settings');
  $('#back').hidden = !s; // first run: nowhere to go back to
}

// In-app navigation is marked, so Back can pop it instead of stacking new entries.
// That keeps Android's back button in step: from the home screen it leaves the app.
function go(hash) {
  history.pushState({ inApp: true }, '', hash);
  route();
}

function goHome() {
  if (history.state?.inApp) return history.back();
  history.replaceState(null, '', location.pathname + location.search);
  route();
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
  const settings = {
    owner: f.owner.value.trim(),
    repo: f.repo.value.trim(),
    branch: f.branch.value.trim() || 'main',
    token: f.token.value.trim(),
  };
  const error = $('#setup-error');
  error.textContent = '';
  f.save.disabled = true;
  try {
    await source.check(settings);
  } catch (err) {
    error.textContent = err.message.includes('404')
      ? 'No index.json found. Check the owner, repo and branch, and that the token can see that repo.'
      : `Could not connect. ${describe(err)}`;
    return;
  } finally {
    f.save.disabled = false;
  }
  await source.saveSettings(settings);
  artifacts = [];
  goHome();
});

$('#setup-cancel').onclick = goHome;
$('#settings').onclick = () => go('#/settings');
$('#back').onclick = goHome;
$('#refresh').onclick = () => { artifacts = []; route(); };
window.addEventListener('popstate', route);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
route();
