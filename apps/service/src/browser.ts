import { execFile, execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { HOME, writePattern, type Write } from '@agent-ticket-board/core';

// The ticket's test browser: one headed playwright-cli session for each ticket, run from the
// worktree with the target repository's own `pnpm exec playwright-cli`. It waits for the developer's
// login and takes the screenshot set. The window and its profile stay between test runs of the same
// ticket, so the developer logs in once; Approve closes the window and deletes the profile.

export const sessionOf = (key: string) => `atb-${key}`;

/** The developer's login, saved from a test browser and loaded into the next ticket's browser. */
const LOGIN_STATE = join(HOME, 'browser-login.json');

const profileDir = (key: string) => join(HOME, 'browser-profiles', key);
export const shotsDir = (key: string) => join(HOME, 'tickets', key, 'shots');

/** Where the page is in the login: on the app (in), on a login page (out), or logged in on the owner port (moved). */
export function loginState(
  href: string,
  appOrigin: string,
  ownerPort: number
): 'in' | 'out' | 'moved' {
  const login = /login|signin|authorize/i.test(href.replace(/^https?:\/\/[^/]+/, ''));
  if (href.startsWith(appOrigin)) {
    return login ? 'out' : 'in';
  }
  // A dev login can send the browser back to the developer's own port: the app is then logged in.
  if (href.startsWith(`http://localhost:${ownerPort}`) && !login) {
    return 'moved';
  }
  return 'out';
}

/**
 * Whether the test browser lets a request through: reads always; writes only when the developer
 * approved them in the plan. A GraphQL query is a POST but reads data: it counts as a read. Any
 * body that is not plainly a query counts as a write. It runs inside the browser sandbox as well,
 * so it uses no imports.
 */
export function writeDecision(
  method: string,
  url: string,
  rules: { method: string; re: string }[],
  body?: string | null
) {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return 'read';
  }
  const path = url.replace(/^[a-z]+:\/\/[^/]+/i, '');
  if (method === 'POST' && /\/graphql\/?$/.test(path.split(/[?#]/)[0]!)) {
    let queries: boolean;
    try {
      const parsed = JSON.parse(body || 'null');
      const list = Array.isArray(parsed) ? parsed : [parsed];
      queries =
        list.length > 0 &&
        list.every(
          (x) => x && typeof x.query === 'string' && !/\b(mutation|subscription)\b/i.test(x.query)
        );
    } catch {
      queries = false;
    }
    if (queries) {
      return 'read';
    }
  }
  return rules.some((r) => r.method === method && new RegExp(r.re).test(path)) ? 'allow' : 'block';
}

/**
 * The routes of the test browser, as one playwright-cli run-code snippet. It replaces earlier routes,
 * so a later test run gets the writes approved now.
 * - Documents on any localhost port except `keep` get `Referrer-Policy: no-referrer`: dev logins often
 *   refuse a Referer from a port other than the developer's own.
 * - Writes from the app: only the approved ones reach the backend. Others get 403.
 * A route handler always resolves: an uncaught error leaves the request open and hangs the session.
 */
export function routesCode(appOrigin: string, keep: number[], writes: Write[]) {
  const ports = keep.map((p) => `${p}\\/`).join('|');
  const origin = appOrigin.replace(/\/$/, '').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const rules = JSON.stringify(writes.map((w) => ({ method: w.method, re: writePattern(w.path) })));
  return `async (page) => {
  const writeDecision = ${writeDecision.toString()};
  const rules = ${rules};
  const ctx = page.context();
  await ctx.unrouteAll({ behavior: 'ignoreErrors' });
  for (const p of ctx.pages()) {
    await p.unrouteAll({ behavior: 'ignoreErrors' });
  }
  await ctx.route(/^http:\\/\\/localhost:(?!${ports})\\d+\\//, async (route) => {
    try {
      if (route.request().resourceType() !== 'document') {
        await route.continue();
        return;
      }
      const resp = await route.fetch();
      await route.fulfill({ response: resp, headers: { ...resp.headers(), 'referrer-policy': 'no-referrer' } });
    } catch (e) {
      try { await route.continue(); } catch (e2) {}
    }
  });
  await ctx.route(/^${origin}\\//, async (route) => {
    try {
      const d = writeDecision(route.request().method(), route.request().url(), rules, route.request().postData());
      if (d === 'read') {
        await route.fallback();
      } else if (d === 'allow') {
        await route.continue();
      } else {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'not approved: this write is not in the plan of the ticket' })
        });
      }
    } catch (e) {
      try { await route.fallback(); } catch (e2) {}
    }
  });
  return 'routes installed';
}
`;
}

/** An init script that prefixes every page title with the ticket key, so the window is easy to find. */
export function profileConfig(key: string) {
  return `(() => {
  const P = '[${key}] ';
  const fix = () => { try { if (document.title && !document.title.startsWith(P)) document.title = P + document.title; } catch (e) {} };
  setInterval(fix, 250);
  document.addEventListener('DOMContentLoaded', fix);
})();
`;
}

/**
 * The playwright-cli config of the test browser. The Referer fix serves each page through Playwright,
 * so Chrome does not know that the page came from localhost and treats it as a public site: its calls
 * to the local login service are blocked. This browser only opens the developer's local app, so the
 * local-network check is off.
 */
export function browserConfig(initScript: string) {
  return JSON.stringify({
    browser: {
      initScript: [initScript],
      launchOptions: { args: ['--disable-features=LocalNetworkAccessChecks'] }
    }
  });
}

/**
 * A page script that scrolls the part of the page that a shot is about to the top of the viewport.
 * The target is a CSS selector, or else text: the smallest element whose text is or starts with it,
 * usually a heading. A margin keeps it clear of a sticky app header. Returns what it did.
 */
export function focusScript(target: string) {
  return `(() => {
  const q = ${JSON.stringify(target)};
  let el = null;
  try { el = document.querySelector(q); } catch (e) {}
  if (!el) {
    const all = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,legend,[role=heading],label,th,button,a,p,span,div')];
    const text = (e) => (e.textContent || '').trim();
    const hits = all.filter((e) => text(e) === q);
    const near = hits.length ? hits : all.filter((e) => text(e).startsWith(q));
    el = near.sort((a, b) => text(a).length - text(b).length)[0] || null;
  }
  if (!el) return 'not found: ' + q;
  if (el.style) el.style.scrollMarginTop = '80px';
  el.scrollIntoView({ block: 'start' });
  return 'focused: ' + q;
})()`;
}

/** The value of a playwright-cli eval: its output also echoes the code that ran. */
export function evalResult(out: string) {
  const m = /### Result\s*\n("(?:[^"\\]|\\.)*")/.exec(out);
  try {
    return m ? String(JSON.parse(m[1]!)) : '';
  } catch {
    return '';
  }
}

/** The resize that restores the window from `[outerWidth, outerHeight]`, or null. */
export function restoreSize(evalOut: string) {
  const m = /^(\d+),(\d+)$/.exec(evalResult(evalOut));
  return m ? ['resize', m[1]!, String(Number(m[2]) - 87)] : null;
}

/** Apple silicon: the hardware, also when this process runs translated. */
const APPLE_SILICON = (() => {
  if (process.platform !== 'darwin') {
    return false;
  }
  try {
    return execFileSync('sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8' }).trim() === '1';
  } catch {
    return false;
  }
})();

/** A command that runs natively on Apple silicon: a Chrome under Rosetta loads the CPU. */
export function nativeCommand(
  cmd: string,
  args: string[],
  arm64 = APPLE_SILICON
): [string, string[]] {
  return arm64 ? ['arch', ['-arm64', cmd, ...args]] : [cmd, args];
}

export function parseSizes(list: string[]): [number, number][] {
  return list
    .map((s) => /^(\d+)\s*x\s*(\d+)$/i.exec(s.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => [Number(m[1]), Number(m[2])]);
}

/**
 * A page script that counts the resources that the page has fetched, with a PerformanceObserver: the
 * resource timing buffer stops at 250 entries, which a map passes in seconds. Ready state and count.
 */
export const NETWORK_SCRIPT = `(() => {
  const w = window;
  if (!w.__atbNet) {
    w.__atbNet = { n: performance.getEntriesByType('resource').length };
    new PerformanceObserver((l) => { w.__atbNet.n += l.getEntries().length; }).observe({ type: 'resource' });
  }
  return document.readyState + ',' + w.__atbNet.n;
})()`;

/**
 * A page script that changes the colour scheme in place, with no reload: the saved value and its
 * storage event (an app that follows another tab picks it up), then the class on <html>.
 */
export function schemeScript(scheme: 'light' | 'dark', themeKey: string | null) {
  return `(() => {
  const key = ${JSON.stringify(themeKey)};
  if (key) {
    const value = JSON.stringify('${scheme}');
    localStorage.setItem(key, value);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value, storageArea: localStorage }));
  }
  const r = document.documentElement;
  r.classList.remove('light', 'dark');
  r.classList.add('${scheme}');
  return r.className;
})()`;
}

/**
 * Takes the screenshot lock of a ticket: a file with the process id. A lock of a process that ended is
 * taken over. Returns the release, or null while another live process holds it.
 */
export function shotsLock(key: string, pid = process.pid) {
  const dir = shotsDir(key);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, '.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, String(pid), { flag: 'wx' });
      let held = true;
      return () => {
        if (held) {
          held = false;
          rmSync(file, { force: true });
        }
      };
    } catch {
      const owner = Number(readFileSync(file, 'utf8').trim());
      if (owner && isAlive(owner)) {
        return null;
      }
      rmSync(file, { force: true });
    }
  }
  return null;
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The width and height of a PNG file, from its header, or null. */
export function pngSize(file: string): [number, number] | null {
  try {
    const b = readFileSync(file);
    if (b.length < 24 || b.toString('ascii', 12, 16) !== 'IHDR') {
      return null;
    }
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  } catch {
    return null;
  }
}

/** A loading or empty page compresses to almost nothing; a real page is 0.25 to 0.4 bytes per pixel. */
export const tooBlank = (bytes: number, w: number, h: number) => bytes / (w * h) < 0.15;

function fileSize(file: string) {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type BrowserOptions = {
  /** The worktree: playwright-cli runs from it, and its sessions belong to it. */
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Headed for the developer's login; tests run headless. */
  headed?: boolean;
  /** The wait between page checks. Tests make it instant. */
  pause?: (ms: number) => Promise<void>;
};

export class TestBrowser {
  constructor(
    private key: string,
    private o: BrowserOptions
  ) {}

  private get session() {
    return sessionOf(this.key);
  }

  /**
   * The playwright-cli command: the worktree's own binary when it has one. `pnpm exec` costs about a
   * second for each call, and a screenshot set makes about a hundred calls.
   */
  private cli(args: string[]): [string, string[]] {
    const bin = join(this.o.cwd, 'node_modules', '.bin', 'playwright-cli');
    return existsSync(bin) ? [bin, args] : ['pnpm', ['exec', 'playwright-cli', ...args]];
  }

  private pause(ms: number) {
    return (this.o.pause ?? sleep)(ms);
  }

  /** One playwright-cli command in the ticket's session. Resolves with its output, never rejects. */
  pw(args: string[], timeoutMs = 60_000) {
    return new Promise<{ code: number; out: string }>((resolve) =>
      execFile(
        ...nativeCommand(...this.cli([`-s=${this.session}`, ...args])),
        { cwd: this.o.cwd, env: this.o.env, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
        (e, out, err) =>
          resolve({
            code: e ? ((e as { code?: number }).code ?? 1) : 0,
            out: `${String(out)}${String(err)}`
          })
      )
    );
  }

  async isOpen() {
    const r = await new Promise<string>((resolve) =>
      execFile(
        'pnpm',
        ['exec', 'playwright-cli', 'list'],
        { cwd: this.o.cwd, env: this.o.env },
        (_e, out) => resolve(String(out))
      )
    );
    const lines = r.split('\n');
    const at = lines.findIndex((l) => l.trim() === `- ${this.session}:`);
    return at >= 0 && /status: open/.test(lines[at + 1] ?? '');
  }

  /**
   * Opens the ticket's browser, installs its routes, loads the login of an earlier ticket, and goes to
   * the app. The profile of an earlier browser stays: the login survives a closed window.
   */
  async open(url: string, keepPorts: number[], writes: Write[] = []) {
    const dir = profileDir(this.key);
    mkdirSync(dir, { recursive: true });
    const init = join(dir, '..', `${this.key}.init.js`);
    const config = join(dir, '..', `${this.key}.config.json`);
    writeFileSync(init, profileConfig(this.key));
    writeFileSync(config, browserConfig(init));
    const opened = await this.pw([
      'open',
      'about:blank',
      ...(this.o.headed === false ? [] : ['--headed']),
      '--profile',
      dir,
      '--config',
      config,
      '--idle-timeout',
      '7200000'
    ]);
    if (opened.code !== 0) {
      throw new Error(
        `The test browser did not open: ${opened.out.trim().split('\n').at(-1) ?? ''}`
      );
    }
    await this.routes(url, keepPorts, writes);
    if (existsSync(LOGIN_STATE)) {
      // Cookies on localhost are shared by every port: the login of another ticket's browser works here.
      await this.pw(['state-load', LOGIN_STATE]);
    }
    await this.pw(['goto', url]);
  }

  /** Installs the routes of the test browser: the Referer fix and the guard for approved writes. */
  async routes(url: string, keepPorts: number[], writes: Write[]) {
    const file = join(profileDir(this.key), '..', `${this.key}.routes.js`);
    writeFileSync(file, routesCode(new URL(url).origin, keepPorts, writes));
    await this.pw(['run-code', '--filename', file]);
  }

  /** Saves the login of this browser for the next ticket's browser. Only the developer can read it. */
  async saveLogin() {
    await this.pw(['state-save', LOGIN_STATE]);
    if (existsSync(LOGIN_STATE)) {
      chmodSync(LOGIN_STATE, 0o600);
    }
  }

  /** Runs a playwright-cli script file in the page, like the fake API of the ticket. */
  runCode(file: string) {
    return this.pw(['run-code', '--filename', file]).then(() => undefined);
  }

  goto(url: string) {
    return this.pw(['goto', url]).then(() => undefined);
  }

  /** Waits until the page is on the app and not on a login page. False after `seconds`. */
  async waitLogin(url: string, ownerPort: number, seconds: number) {
    const origin = url.replace(/\/$/, '');
    const end = Date.now() + seconds * 1000;
    do {
      const r = await this.pw(['eval', 'location.href'], 15_000);
      const href = /"?(https?:\/\/[^"\s]+)/.exec(r.out)?.[1] ?? '';
      const state = loginState(href, origin, ownerPort);
      if (state === 'in') {
        return true;
      }
      if (state === 'moved') {
        await this.goto(url);
        return true;
      }
      if (Date.now() < end) {
        await sleep(3000);
      }
    } while (Date.now() < end);
    return false;
  }

  /**
   * The screenshot set of the page as it is: each colour scheme at each size. It never reloads or
   * navigates: the shots must show the state that the agent's steps made (a selection, a map camera,
   * a page reached with Back). The scheme changes in place, through the media emulation, the
   * `themeKey` value with its storage event, and the class on <html>. Each shot waits for the network
   * to go quiet, is checked for its size, and is taken again when it looks blank.
   * With `here`, it shoots only the current size and does not resize: for state that the app computes
   * once, at the size of the moment (a map fit), the agent resizes first and does the steps at that size.
   * `problems` lists what makes a set wrong as evidence; the CLI exits with 2 when there are any.
   */
  async shots(
    name: string,
    sizes: [number, number][],
    themeKey: string | null,
    focus: string | null = null,
    here = false
  ) {
    const misses: string[] = [];
    const problems: string[] = [];
    const warnings: string[] = [];
    const href = async () => evalResult((await this.pw(['eval', 'location.href'])).out);
    const startHref = await href();
    const before = here
      ? null
      : restoreSize((await this.pw(['eval', '[outerWidth, outerHeight].join()'])).out);
    const plan = here ? [await this.viewport()].filter((s): s is [number, number] => !!s) : sizes;
    if (!plan.length) {
      problems.push('The size of the page could not be read.');
    }
    for (const [w, h] of here ? plan : []) {
      if (!sizes.some(([sw, sh]) => sw === w && sh === h)) {
        problems.push(
          `The page is ${w}x${h}, which is not a size of the set (${sizes.map((s) => s.join('x')).join(', ')}). Resize to one of them, do the steps again, then take the set.`
        );
      }
    }
    const out = shotsDir(this.key);
    mkdirSync(out, { recursive: true });
    const files: string[] = [];
    const safe = name.replace(/[^\w.-]+/g, '-');
    for (const scheme of ['light', 'dark'] as const) {
      await this.pw(['set-color-scheme', scheme]);
      await this.pw(['eval', schemeScript(scheme, themeKey)]);
      for (const [w, h] of plan) {
        if (!here && !(await this.resizeTo(w, h))) {
          problems.push(`${scheme} ${w}x${h}: the page did not take that size.`);
        }
        await this.settle();
        if (focus) {
          // The layout changes with the size: scroll to the part of the page again for each one.
          const r = await this.pw(['eval', focusScript(focus)]);
          if (evalResult(r.out).startsWith('not found')) {
            misses.push(`${w}x${h}`);
          }
          await this.pause(500);
        }
        const file = join(out, `${safe}-${scheme}-${w}x${h}.png`);
        let size: [number, number] | null = null;
        let blank = true;
        for (let attempt = 0; attempt < 4; attempt++) {
          await this.pw(['screenshot', `--filename=${file}`]);
          size = pngSize(file);
          blank = tooBlank(fileSize(file), w, h);
          const rightSize = size?.[0] === w && size[1] === h;
          // A small file gets one more try (a tile may still have been loading); a pale map stays small.
          if (rightSize && (!blank || attempt >= 1)) {
            break;
          }
          if (!here && size && (size[0] !== w || size[1] !== h)) {
            await this.resizeTo(w, h);
          }
          await this.settle();
        }
        if (!size || size[0] !== w || size[1] !== h) {
          problems.push(
            `${file}: the shot is ${size ? size.join('x') : 'missing'}, not ${w}x${h}.`
          );
        } else if (blank) {
          // A pale map compresses as well as an empty page: the agent looks at it and decides.
          warnings.push(
            `${file}: the file is small for its size. View it: it can be blank or still loading.`
          );
        }
        files.push(file);
      }
    }
    await this.pw(['set-color-scheme', 'no-preference']);
    // Back to the window's own size: a fixed size crops the page when the window is smaller.
    if (before) {
      await this.pw(before);
    }
    const endHref = await href();
    if (startHref && endHref && startHref !== endHref) {
      problems.push(`The page moved from ${startHref} to ${endHref} while the shots were taken.`);
    }
    return { files, misses, problems, warnings };
  }

  /** The size of the viewport, or null. */
  private async viewport(): Promise<[number, number] | null> {
    const m = /^(\d+),(\d+)$/.exec(
      evalResult((await this.pw(['eval', '[innerWidth, innerHeight].join()'])).out)
    );
    return m ? [Number(m[1]), Number(m[2])] : null;
  }

  /** Resizes the viewport and checks it. A resize can be lost while the window is busy: try again. */
  private async resizeTo(w: number, h: number) {
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.pw(['resize', String(w), String(h)]);
      await this.pause(500);
      const v = await this.viewport();
      if (v?.[0] === w && v[1] === h) {
        return true;
      }
      await this.pause(1000);
    }
    return false;
  }

  /**
   * Waits until the page has fetched nothing new for two seconds (map tiles, images, API answers),
   * at most 10 seconds. A text check is not enough: a map has its panel text long before its tiles.
   */
  private async settle() {
    let last = '';
    let quiet = 0;
    for (let i = 0; i < 10 && quiet < 2; i++) {
      await this.pause(1000);
      const now = evalResult((await this.pw(['eval', NETWORK_SCRIPT])).out);
      quiet = now && now === last ? quiet + 1 : 0;
      last = now;
    }
    await this.pause(500);
  }

  /** Closes the browser and deletes its profile. */
  async close() {
    await this.pw(['close']);
    await this.pw(['delete-data']);
    rmSync(profileDir(this.key), { recursive: true, force: true });
    for (const f of ['init.js', 'config.json', 'routes.js']) {
      rmSync(join(profileDir(this.key), '..', `${this.key}.${f}`), { force: true });
    }
  }
}
