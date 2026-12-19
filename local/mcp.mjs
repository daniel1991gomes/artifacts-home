// MCP server (stdio) that lets Claude list, read and save artifacts in the local folder.
//
//   node local/mcp.mjs <artifacts-folder>     (or ARTIFACTS_DIR=…)
import { resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createFolder } from './folder.mjs';

const GUIDE = `Artifacts are small personal apps shown as tiles in the artifacts home app.
Rules for html:
- One self-contained HTML file with inline CSS and JS. No external scripts, styles, fonts or images,
  and no fetch: all network access is blocked. Use inline SVG or data: URLs for images.
- Works on a phone (viewport meta tag, touch targets at least 44px), in dark mode
  (prefers-color-scheme), and stays readable on wide screens (e.g. body { max-width: 40rem; margin: 0 auto }).
- Save state only through the injected global \`store\`, never localStorage:
    const state = await store.get();   // saved object, or {} the first time
    await store.set(state);            // replaces the whole saved object
    store.onChange(s => render(s));    // another device or tab changed it
- When updating an artifact, keep the saved-state shape backward compatible: old data must still load.`;

const text = value => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });

export function createMcpServer(root) {
  const folder = createFolder(resolve(root));
  const server = new McpServer({ name: 'artifacts-home', version: '1.0.0' }, { instructions: GUIDE });

  server.registerTool('list_artifacts', {
    title: 'List artifacts',
    description: 'List the personal artifacts: id, title, icon, dates and version.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => text(await folder.list()));

  server.registerTool('read_artifact', {
    title: 'Read artifact',
    description: 'Read an artifact\'s HTML and manifest, to change it. Optionally include its saved state.',
    inputSchema: {
      id: z.string().describe('Artifact id, e.g. "grocery-list"'),
      include_data: z.boolean().optional().describe('Also return the saved state (data.json)'),
    },
    annotations: { readOnlyHint: true },
  }, async ({ id, include_data }) => {
    const { html, manifest } = await folder.read(id);
    const result = { manifest, html };
    if (include_data) result.data = (await folder.readData(id))?.value ?? null;
    return text(result);
  });

  server.registerTool('save_artifact', {
    title: 'Save artifact',
    description: `Create or update an artifact. The id is its folder name. Saved state is never touched.\n\n${GUIDE}`,
    inputSchema: {
      id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).describe('Lowercase words joined by hyphens, e.g. "grocery-list"'),
      html: z.string().min(1).describe('The complete, self-contained HTML document'),
      title: z.string().optional().describe('Tile title. Required for a new artifact'),
      icon: z.string().optional().describe('An emoji for the tile'),
      pinned: z.boolean().optional().describe('Show first on the home screen'),
      order: z.number().optional().describe('Sort order among tiles'),
    },
    annotations: { destructiveHint: false, idempotentHint: false },
  }, async args => {
    const { manifest, created } = await folder.save(args);
    return text(`${created ? 'Created' : 'Updated'} "${manifest.title}" (${manifest.id}), version ${manifest.version}.`);
  });

  return server;
}

const root = process.argv[2] ?? process.env.ARTIFACTS_DIR;
if (!root) {
  console.error('Usage: node local/mcp.mjs <artifacts-folder>   (or set ARTIFACTS_DIR)');
  process.exit(1);
}
await createMcpServer(root).connect(new StdioServerTransport());
