// The site search of AI Connect (https://github.com/tensorpass/aiconnect, Apache-2.0), downloaded at a
// pinned commit and imported only if its SHA-256 matches.
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Page } from './data.ts';
import { download } from './download.ts';

export type SiteIndexModule = {
  buildIndex(pages: Page[], builtAt?: string): object;
  searchIndex(index: object, query: string, limit?: number): { url: string }[];
};

const FILE = 'integrations/claude-code/skills/aiconnect-rag-chatbot/templates/siteIndex.mjs';

export const PINS = {
  main: {
    repo: 'tensorpass/aiconnect',
    commit: 'f45c26b18851b5b1c964292af4ea6dba6c3e4baa',
    sha256: '90c67d03757e504d82ef3f6b061f1e341cb368bcc2950353770c90b23a2c2c48',
  },
  // Head of open pull request #1154.
  pr1154: {
    repo: 'Kavya99720/aiconnect',
    commit: 'ab6ab5bdedb3d98b18a1dcff27bd44cb973444eb',
    sha256: '2c84db3dee2d056b005e0bab6b479ae13fe342f4ece4bae518ce79a0d6e4b686',
  },
};

const CACHE = new URL('../../../.cache/aiconnect/', import.meta.url);

export async function importPinned(address: string, sha256: string, file: string): Promise<SiteIndexModule> {
  await download(address, sha256, file);
  return (await import(pathToFileURL(file).href)) as SiteIndexModule;
}

export async function loadSiteIndex(name: keyof typeof PINS): Promise<SiteIndexModule> {
  const { repo, commit, sha256 } = PINS[name];
  const address = `https://raw.githubusercontent.com/${repo}/${commit}/${FILE}`;
  return importPinned(address, sha256, fileURLToPath(new URL(`${name}-${commit}.mjs`, CACHE)));
}
