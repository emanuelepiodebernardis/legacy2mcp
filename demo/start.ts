// The demo: the old bookshop on one port, its MCP server on another, and AI Connect's chat on every page of the shop.
//   node demo/start.ts
// The visitor signs in with OpenRouter or uses AI Wallet. SITE_KEY=tpk_... adds TensorPass's free answers: the key is public
// and free, from npx @tensorpass/aiconnect site-key <domain>, and works on 127.0.0.1 at any port.

import { readFile } from 'node:fs/promises';
import { createSiteServer, siteSchema } from '@legacy2mcp/runtime';
import { createLegacyApp } from '../examples/legacy-app/server.ts';

const MCP_PORT = 8787;
const site = siteSchema.parse(JSON.parse(await readFile(new URL('./site.json', import.meta.url), 'utf8')));
const mcpUrl = `http://127.0.0.1:${MCP_PORT}`;
const siteKey = process.env.SITE_KEY ?? '';
if (siteKey && !/^tpk_\w+$/.test(siteKey)) throw new Error('SITE_KEY does not look like a site key');
const extra = `<link rel="mcp" href="${mcpUrl}/mcp/server-card">
<script src="https://cdn.jsdelivr.net/npm/@tensorpass/aiconnect-elements@0.1.27/dist/aiconnect-elements.js"${siteKey && ` data-site-key="${siteKey}"`} defer></script>
<aiconnect-chat variant="popup" mcp="${mcpUrl}/mcp" credit
  system="You answer visitors of Old Harbour Books. Use the tools for facts about the shop. Answer in the language of the visitor's question."
  suggestions='["How much is The Salt Road?", "Is Winter Bread in stock?"]'></aiconnect-chat>`;

createLegacyApp({ extra, poison: process.env.POISON }).listen(Number(new URL(site.origin).port), '127.0.0.1');
createSiteServer(site, { publicUrl: mcpUrl }).listen(MCP_PORT, '127.0.0.1');
console.log(`Shop ${site.origin}  MCP ${mcpUrl}/mcp${siteKey ? '' : '  (no SITE_KEY: the chat asks for a sign in)'}`);
