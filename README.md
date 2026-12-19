# Artifacts home

A home screen for small personal HTML artifacts (checklists, trackers, little tools).
This repo holds the app only; the artifacts live elsewhere. It runs two ways:

- **GitHub Pages:** reads a private GitHub repo with a read-only token; saved state stays in the browser.
- **Local (desktop):** a small server reads an artifacts folder on disk, which Syncthing keeps in step
  with the NAS and the phone. Saved state goes in each artifact's `data.json`, so it syncs too.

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

- On Pages, saved state stays in this browser's IndexedDB and is never written to either repo.

## Files

| File | Job |
| --- | --- |
| `index.html`, `style.css` | Page and layout |
| `app.js` | Routing, home screen, settings |
| `source.js` | Reads the private repo, offline cache |
| `sandbox.js` | Runs artifacts and serves `store` |
| `storage.js` | Saved state: browser (Pages) or `data.json` (local) |
| `local/` | Local server, MCP server and their tests |
| `db.js` | IndexedDB key-value helper |
| `sw.js`, `manifest.webmanifest` | Offline shell and install as an app |

## Local mode

Needs Node 20 or later.

```sh
cd local && npm install
node server.mjs ~/Artifacts        # then open http://localhost:8790
```

The server listens on 127.0.0.1 only. It serves the app, reads the folder, writes `data.json`
and pushes changes (from Syncthing or Claude) to open pages, which update live. If two devices
write the same artifact out of order, the replaced copy is kept as `data.conflict-<device>-<time>.json`.

### Let Claude save artifacts (MCP)

`local/mcp.mjs` is an MCP server with `list_artifacts`, `read_artifact` and `save_artifact`.
It writes `index.html` and `manifest.json` and never touches `data.json`.

Claude Code:

```sh
claude mcp add --scope user artifacts -- node /path/to/artifacts-home/local/mcp.mjs ~/Artifacts
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "artifacts": {
      "command": "node",
      "args": ["/path/to/artifacts-home/local/mcp.mjs", "/Users/you/Artifacts"]
    }
  }
}
```

### Tests

```sh
cd local
npm test                                         # folder, server and MCP
cp -r ~/Artifacts /tmp/artifacts-copy && npm run test:browser -- /tmp/artifacts-copy
```

## Deploy

Pushing to `main` deploys with GitHub Actions. In the repo's **Settings → Pages**, set
**Source** to **GitHub Actions** once.
