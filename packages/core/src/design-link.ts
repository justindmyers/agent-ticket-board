import { join } from 'node:path';
import { readJson, writeJson } from './files';
import { TICKETS_DIR } from './paths';

// The published Claude Design artifact of a ticket. Claude Design publishes only in the developer's
// own Claude Code chat, so the chat (or the developer) hands the URL back with `atb design-link`.

export type DesignLink = { url: string; at: string };

const file = (key: string) => join(TICKETS_DIR, key, 'design', 'artifact.json');

export const readDesignLink = (key: string) => readJson<DesignLink | null>(file(key), null);

/** Saves the artifact URL. Only a web link counts: anything else is refused. */
export async function saveDesignLink(key: string, url: string): Promise<DesignLink> {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new Error(`"${url}" is not a link. Give the full https:// address of the design.`);
  }
  if (u.protocol !== 'https:') {
    throw new Error('The design link must start with https://.');
  }
  const link = { url: u.href, at: new Date().toISOString() };
  await writeJson(file(key), link);
  return link;
}
