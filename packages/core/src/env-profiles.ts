import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG } from './config';

// An env profile is one block of an env file (lines between blank lines) that sets the profile key,
// active or commented out. Its label is the first comment of the block that is not an assignment.

export type EnvProfile = { label: string; vars: Record<string, string> };

const ASSIGN = /^#?\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

const unquote = (v: string) => {
  const t = v.trim();
  return /^(["']).*\1$/.test(t) ? t.slice(1, -1) : t;
};

export function parseEnvProfiles(text: string, key: string): EnvProfile[] {
  const blocks = text.split(/\r?\n\s*\r?\n/).map((b) =>
    b
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
  );
  const out: EnvProfile[] = [];
  for (const lines of blocks) {
    const vars: Record<string, string> = {};
    let label: string | null = null;
    for (const line of lines) {
      const m = ASSIGN.exec(line);
      if (m) {
        vars[m[1]!] = unquote(m[2]!);
      } else if (line.startsWith('#') && label === null) {
        label = line.replace(/^#+\s*/, '').trim() || null;
      }
    }
    if (label && key in vars) {
      out.push({ label, vars });
    }
  }
  return out;
}

/** The env profiles of a worktree, from the configured file. None when the setting is empty. */
export function envProfilesOf(worktree: string): EnvProfile[] {
  const { envProfileFile, envProfileKey } = CONFIG.app;
  if (!envProfileFile || !envProfileKey) {
    return [];
  }
  try {
    return parseEnvProfiles(readFileSync(join(worktree, envProfileFile), 'utf8'), envProfileKey);
  } catch {
    return [];
  }
}

/** The one profile whose label contains the text, case ignored. Throws on no match or on more than one. */
export function pickEnvProfile(profiles: EnvProfile[], text: string): EnvProfile {
  const want = text.trim().toLowerCase();
  const exact = profiles.filter((p) => p.label.toLowerCase() === want);
  const hits = exact.length ? exact : profiles.filter((p) => p.label.toLowerCase().includes(want));
  if (hits.length === 1) {
    return hits[0]!;
  }
  const names = profiles.map((p) => `"${p.label}"`).join(', ') || 'none';
  throw new Error(
    hits.length
      ? `"${text}" matches more than one env profile. Give more of the label. Profiles: ${names}.`
      : `No env profile matches "${text}". Profiles: ${names}.`
  );
}
