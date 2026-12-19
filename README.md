# Artifacts home

A home screen for small personal HTML artifacts (checklists, trackers, little tools).
This repo is the public app shell only; the artifacts live in a separate private repo.

## How it works

- On first run you enter the owner, name and branch of your private artifacts repo, plus a
  fine-grained GitHub token with read-only **Contents** access to that repo. The token is kept
  only in the browser's IndexedDB.
- The app reads `index.json` and `artifacts/<id>/index.html` through the GitHub API and caches
  them for offline use.
- Each artifact runs in a sandboxed iframe (`allow-scripts`, no same-origin) with a CSP that
  blocks all network access. Its only way out is `window.store`:

  ```js
  const state = await store.get();   // saved state, or {}
  await store.set(state);            // replaces saved state
  store.onChange(s => render(s));    // another tab changed it
  ```

- Saved state stays in this browser's IndexedDB. It is never written to either repo.

## Files

| File | Job |
| --- | --- |
| `index.html`, `style.css` | Page and layout |
| `app.js` | Routing, home screen, settings |
| `source.js` | Reads the private repo, offline cache |
| `sandbox.js` | Runs artifacts and serves `store` |
| `db.js` | IndexedDB key-value helper |
| `sw.js`, `manifest.webmanifest` | Offline shell and install as an app |

## Run locally

```sh
python3 -m http.server 8000
```

## Deploy

Pushing to `main` deploys with GitHub Actions. In the repo's **Settings → Pages**, set
**Source** to **GitHub Actions** once.
