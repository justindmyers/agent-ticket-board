import { describe, expect, it, vi } from 'vitest';
import { writePattern } from '@agent-ticket-board/core';

vi.hoisted(() => {
  // A temporary home, set before core computes its paths: the test never touches real profiles.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync: mk } = require('node:fs') as typeof import('node:fs');
  process.env.ATB_HOME = mk(`${process.env.TMPDIR ?? '/tmp'}/atb-browser-`);
});

import {
  browserConfig,
  evalResult,
  focusScript,
  loginState,
  nativeCommand,
  NETWORK_SCRIPT,
  parseSizes,
  pngSize,
  profileConfig,
  restoreSize,
  routesCode,
  schemeScript,
  shotsLock,
  tooBlank,
  writeDecision
} from './browser';

describe('loginState', () => {
  const app = 'http://localhost:3002';
  it('is in when the page is on the app and not a login page', () => {
    expect(loginState('http://localhost:3002/94/settings', app, 3000)).toBe('in');
    expect(loginState('http://localhost:3002/login?x=1', app, 3000)).toBe('out');
    expect(loginState('https://idp.example.com/authorize', app, 3000)).toBe('out');
  });
  it('is moved when the login sent the browser to the owner port: go to the app', () => {
    expect(loginState('http://localhost:3000/?userState=Authenticated', app, 3000)).toBe('moved');
    expect(loginState('http://localhost:3000/signin', app, 3000)).toBe('out');
  });
});

describe('the Referer fix', () => {
  it('drops the Referer on documents of every localhost port except the owner and the login service', () => {
    const code = routesCode('http://localhost:3002', [3000, 8080], []);
    expect(code).toContain('localhost:(?!3000\\/|8080\\/)\\d+\\/');
    expect(code).toContain("'referrer-policy': 'no-referrer'");
    expect(code.trim().startsWith('async (page) =>')).toBe(true);
  });
});

describe('profileConfig', () => {
  it('labels every page title with the ticket key', () => {
    const c = profileConfig('PROJ-7');
    expect(c).toContain("const P = '[PROJ-7] '");
    expect(c).toContain('DOMContentLoaded');
  });
});

describe('parseSizes and tooBlank', () => {
  it('reads sizes like 1400x900', () => {
    expect(parseSizes(['1400x900', '390x844', 'nonsense'])).toEqual([
      [1400, 900],
      [390, 844]
    ]);
  });
  it('treats a shot under 0.15 bytes per pixel as blank', () => {
    expect(tooBlank(100_000, 1400, 900)).toBe(true);
    expect(tooBlank(400_000, 1400, 900)).toBe(false);
  });
});

describe('TestBrowser.open', () => {
  it('keeps the profile of an earlier browser, so the login survives a closed window', async () => {
    const { mkdirSync, writeFileSync, existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { HOME } = await import('@agent-ticket-board/core');
    const { TestBrowser } = await import('./browser');
    const dir = join(HOME, 'browser-profiles', 'PROJ-50');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'Cookies'), 'login');
    const b = new TestBrowser('PROJ-50', { cwd: '/nonexistent', env: process.env });
    // playwright-cli cannot run from a missing folder: open fails, but must not delete the profile first.
    await b.open('http://localhost:1/', []).catch(() => undefined);
    expect(existsSync(join(dir, 'Cookies'))).toBe(true);
  });
});

describe('browserConfig', () => {
  it('turns off the local-network check: a page served through the Referer fix may still call localhost', () => {
    const c = JSON.parse(browserConfig('/p/PROJ-7.init.js'));
    expect(c.browser.initScript).toEqual(['/p/PROJ-7.init.js']);
    expect(c.browser.launchOptions.args).toContain('--disable-features=LocalNetworkAccessChecks');
  });
});

describe('focusScript', () => {
  it('scrolls to a CSS selector, or else to the smallest element with that text', () => {
    const s = focusScript('Updates');
    expect(s).toContain('"Updates"');
    expect(s).toContain('document.querySelector(q)');
    expect(s).toContain('scrollIntoView');
    expect(s.startsWith('(() =>')).toBe(true);
  });
  it('escapes quotes in the target', () => {
    expect(focusScript('Say "hi"')).toContain(JSON.stringify('Say "hi"'));
  });
  it('runs in a page: finds the heading by text and reports what it found', () => {
    const calls: string[] = [];
    const el = (text: string, h: number) => ({
      textContent: text,
      getBoundingClientRect: () => ({ height: h }),
      scrollIntoView: (o: { block: string }) => calls.push(`${text}:${o.block}`)
    });
    const doc = {
      querySelector: () => {
        throw new Error('not a selector');
      },
      querySelectorAll: () => [el('Details Updates Running', 900), el('Updates', 30)]
    };
    const run = new Function('document', 'innerHeight', `return ${focusScript('Updates')}`);
    expect(run(doc, 844)).toBe('focused: Updates');
    expect(calls).toEqual(['Updates:start']);
  });
});

describe('evalResult', () => {
  it('reads the result of a playwright-cli eval, not the code that it echoes', () => {
    const out =
      '### Result\n"focused: Updates"\n### Ran Playwright code\n```js\nreturn \'not found: \' + q\n```';
    expect(evalResult(out)).toBe('focused: Updates');
    expect(evalResult('### Result\n"not found: X"\n')).toBe('not found: X');
    expect(evalResult('something else')).toBe('');
  });
});

describe('the write guard of the test browser', () => {
  const rules = [{ method: 'PUT', re: writePattern('/api/edges/:id/update-settings') }];
  it('lets reads through, and only the approved writes', () => {
    expect(writeDecision('GET', 'http://localhost:3002/api/edges', rules)).toBe('read');
    expect(
      writeDecision('PUT', 'http://localhost:3002/proxy/api/edges/e1/update-settings', rules)
    ).toBe('allow');
    expect(writeDecision('POST', 'http://localhost:3002/api/edges/e1/update-settings', rules)).toBe(
      'block'
    );
    expect(writeDecision('DELETE', 'http://localhost:3002/api/edges/e1', rules)).toBe('block');
  });

  describe('GraphQL, which is a POST', () => {
    const url = 'http://localhost:3002/api/graphql';
    const q = (query: string) => JSON.stringify({ query });

    it('lets a query through as a read, also a batch of queries', () => {
      expect(writeDecision('POST', url, rules, q('query Total { events { total } }'))).toBe('read');
      expect(writeDecision('POST', url, rules, q('{ activityChronicleSummary { total } }'))).toBe(
        'read'
      );
      expect(
        writeDecision('POST', url, rules, JSON.stringify([{ query: '{ a }' }, { query: '{ b }' }]))
      ).toBe('read');
    });

    it('blocks a mutation, a subscription, a batch with one mutation, and a body that is not a query', () => {
      expect(
        writeDecision('POST', url, rules, q('mutation Del { deleteEdge(id: 1) { ok } }'))
      ).toBe('block');
      expect(writeDecision('POST', url, rules, q('subscription S { events { id } }'))).toBe(
        'block'
      );
      expect(
        writeDecision(
          'POST',
          url,
          rules,
          JSON.stringify([{ query: '{ a }' }, { query: 'mutation M { x }' }])
        )
      ).toBe('block');
      expect(writeDecision('POST', url, rules, 'not json')).toBe('block');
      expect(
        writeDecision('POST', url, rules, JSON.stringify({ extensions: { persistedQuery: {} } }))
      ).toBe('block');
      expect(writeDecision('POST', url, rules, null)).toBe('block');
      expect(writeDecision('POST', url, rules, '[]')).toBe('block');
    });

    it('does not let another path pass as GraphQL', () => {
      expect(
        writeDecision('POST', 'http://localhost:3002/api/graphql-export', rules, q('{ a }'))
      ).toBe('block');
      expect(
        writeDecision(
          'POST',
          'http://localhost:3002/api/edges/e1/x?next=/graphql',
          rules,
          q('{ a }')
        )
      ).toBe('block');
    });

    it('runs from its source text inside the sandbox: no imports, the same answer', () => {
      const inBrowser = new Function(
        `return (${writeDecision.toString()})`
      )() as typeof writeDecision;
      expect(inBrowser('POST', url, rules, q('{ a }'))).toBe('read');
      expect(inBrowser('POST', url, rules, q('mutation M { x }'))).toBe('block');
    });
  });
  it('is installed for the app origin only, after the Referer fix, with the same decision code', () => {
    const code = routesCode(
      'http://localhost:3002',
      [3000, 8080],
      [{ method: 'PUT', path: '/api/edges/:id/update-settings', why: 'R1' }]
    );
    expect(code).toContain('unrouteAll');
    // A fake that an earlier run put on a page of a reused browser must not answer in this run.
    expect(code).toMatch(/for \(const p of ctx\.pages\(\)\) \{\s*await p\.unrouteAll/);
    expect(code).toContain('^http:\\/\\/localhost:3002\\/');
    expect(() => new Function(`return ${code}`)).not.toThrow();
    expect(code).toContain(writeDecision.toString());
    expect(code).toContain('status: 403');
    expect(code.indexOf('referrer-policy')).toBeLessThan(code.indexOf('status: 403'));
  });
});

describe('restoreSize', () => {
  it("restores the window's own size, not a fixed size: the viewport is the outer height minus the browser bar", () => {
    expect(restoreSize('### Result\n"1512,945"\n### Ran Playwright code')).toEqual([
      'resize',
      '1512',
      '858'
    ]);
    expect(restoreSize('no result')).toBeNull();
  });
});

describe('nativeCommand', () => {
  it('runs the browser natively on Apple silicon: a translated Chrome loads the CPU', () => {
    expect(nativeCommand('pnpm', ['exec', 'x'], true)).toEqual([
      'arch',
      ['-arm64', 'pnpm', 'exec', 'x']
    ]);
    expect(nativeCommand('pnpm', ['exec', 'x'], false)).toEqual(['pnpm', ['exec', 'x']]);
  });
});

describe('TestBrowser.shots', () => {
  type Page = { w: number; h: number; href: string; net: number; lostResizes: number };
  /** A fake playwright-cli: a page with a size, an address and a network counter. */
  const fake = async (page: Page, onScreenshot?: (p: Page) => [number, number]) => {
    const { writeFileSync } = await import('node:fs');
    const { TestBrowser } = await import('./browser');
    const calls: string[][] = [];
    const b = new TestBrowser('PROJ-60', {
      cwd: '/nonexistent',
      env: process.env,
      pause: async () => undefined
    });
    const result = (v: string) => ({ code: 0, out: `### Result\n${JSON.stringify(v)}\n` });
    vi.spyOn(b, 'pw').mockImplementation(async (args: string[]) => {
      calls.push(args);
      const [cmd, arg] = args;
      if (cmd === 'resize') {
        if (page.lostResizes > 0) {
          page.lostResizes--;
        } else {
          page.w = Number(args[1]);
          page.h = Number(args[2]);
        }
      }
      if (cmd === 'screenshot') {
        const [w, h] = onScreenshot ? onScreenshot(page) : [page.w, page.h];
        const png = Buffer.alloc(Math.ceil(w * h * 0.3) + 24);
        png.write('IHDR', 12, 'ascii');
        png.writeUInt32BE(w, 16);
        png.writeUInt32BE(h, 20);
        writeFileSync(arg!.replace('--filename=', ''), png);
      }
      if (cmd === 'eval') {
        if (arg === 'location.href') {
          return result(page.href);
        }
        if (arg === '[innerWidth, innerHeight].join()') {
          return result(`${page.w},${page.h}`);
        }
        if (arg === '[outerWidth, outerHeight].join()') {
          return result(`${page.w},${page.h + 87}`);
        }
        if (arg === NETWORK_SCRIPT) {
          return result(`complete,${page.net}`);
        }
      }
      return { code: 0, out: '' };
    });
    return { b, calls };
  };

  it('shows the page as the steps left it: no reload, no navigation, the scheme changed in place', async () => {
    const page = { w: 1400, h: 900, href: 'http://app/build', net: 5, lostResizes: 0 };
    const { b, calls } = await fake(page);
    const r = await b.shots(
      'R1-back',
      [
        [40, 30],
        [60, 20]
      ],
      'theme_key'
    );
    expect(calls.some(([c]) => c === 'reload' || c === 'goto' || c === 'go-back')).toBe(false);
    expect(
      calls.filter(([c, a]) => c === 'eval' && a === schemeScript('dark', 'theme_key'))
    ).toHaveLength(1);
    expect(r.files.map((f) => f.split('/').pop())).toEqual([
      'R1-back-light-40x30.png',
      'R1-back-light-60x20.png',
      'R1-back-dark-40x30.png',
      'R1-back-dark-60x20.png'
    ]);
    expect(r.problems).toEqual([]);
    // The window goes back to its own size.
    expect(calls.at(-2)).toEqual(['resize', '1400', '900']);
  });

  it('resizes again when a resize is lost, and reports a size that never took', async () => {
    const page = { w: 1400, h: 900, href: 'http://app/x', net: 0, lostResizes: 1 };
    const { b } = await fake(page);
    expect((await b.shots('R1-a', [[40, 30]], null)).problems).toEqual([]);

    const stuck = { w: 1400, h: 900, href: 'http://app/x', net: 0, lostResizes: 99 };
    const { b: b2 } = await fake(stuck);
    const r = await b2.shots('R1-b', [[40, 30]], null);
    expect(r.problems.join('\n')).toMatch(/light 40x30: the page did not take that size/);
    expect(r.problems.join('\n')).toMatch(/the shot is 1400x900, not 40x30/);
  });

  it('with here, shoots only the current size and never resizes', async () => {
    const page = { w: 50, h: 40, href: 'http://app/x', net: 0, lostResizes: 0 };
    const { b, calls } = await fake(page);
    const r = await b.shots(
      'R1-wide',
      [
        [40, 30],
        [60, 20]
      ],
      null,
      null,
      true
    );
    expect(calls.some(([c]) => c === 'resize')).toBe(false);
    expect(r.files.map((f) => f.split('/').pop())).toEqual([
      'R1-wide-light-50x40.png',
      'R1-wide-dark-50x40.png'
    ]);
  });

  it('reports a page that moved while the shots were taken', async () => {
    const page = { w: 40, h: 30, href: 'http://app/a', net: 0, lostResizes: 0 };
    const { b } = await fake(page, (p) => {
      p.href = 'http://app/b';
      return [p.w, p.h];
    });
    const r = await b.shots('R1-c', [[40, 30]], null);
    expect(r.problems).toContain(
      'The page moved from http://app/a to http://app/b while the shots were taken.'
    );
  });
});

describe('TestBrowser.shots --here at a size that is not in the set', () => {
  it('reports it, so the tester resizes and does the steps again', async () => {
    const { TestBrowser } = await import('./browser');
    const b = new TestBrowser('PROJ-61', {
      cwd: '/x',
      env: process.env,
      pause: async () => undefined
    });
    vi.spyOn(b, 'pw').mockImplementation(async (args: string[]) =>
      args[0] === 'eval' && args[1] === '[innerWidth, innerHeight].join()'
        ? { code: 0, out: '### Result\n"1200,759"\n' }
        : { code: 0, out: '' }
    );
    const r = await b.shots('R1-x', [[1400, 900]], null, null, true);
    expect(r.problems[0]).toMatch(
      /The page is 1200x759, which is not a size of the set \(1400x900\)/
    );
  });
});

describe('the page scripts of the shots', () => {
  it('counts fetched resources with an observer, past the 250 entries of the timing buffer', () => {
    expect(NETWORK_SCRIPT).toContain('PerformanceObserver');
    expect(NETWORK_SCRIPT).toContain("type: 'resource'");
  });
  it('changes the scheme with the saved value, its storage event and the class, with no reload', () => {
    const s = schemeScript('dark', 'theme_key');
    expect(s).toContain('localStorage.setItem(key, value)');
    expect(s).toContain("new StorageEvent('storage'");
    expect(s).toContain("r.classList.add('dark')");
    expect(s).not.toMatch(/reload/);
    expect(schemeScript('light', null)).toContain('const key = null');
  });
  it('reads the size of a PNG from its header', async () => {
    const { writeFileSync, mkdtempSync } = await import('node:fs');
    const { join } = await import('node:path');
    const f = join(mkdtempSync(join(process.env.ATB_HOME!, 'png-')), 'a.png');
    const png = Buffer.alloc(24);
    png.write('IHDR', 12, 'ascii');
    png.writeUInt32BE(390, 16);
    png.writeUInt32BE(844, 20);
    writeFileSync(f, png);
    expect(pngSize(f)).toEqual([390, 844]);
    expect(pngSize(join(f, 'missing'))).toBeNull();
  });
});

describe('shotsLock', () => {
  it('lets one set run at a time, and takes over the lock of a process that ended', () => {
    const release = shotsLock('PROJ-70');
    expect(release).not.toBeNull();
    expect(shotsLock('PROJ-70')).toBeNull();
    release!();
    const again = shotsLock('PROJ-70');
    expect(again).not.toBeNull();
    again!();
    // A lock left by a process that is gone: pid 2^30 does not exist.
    shotsLock('PROJ-71', 2 ** 30);
    const taken = shotsLock('PROJ-71');
    expect(taken).not.toBeNull();
    taken!();
  });
});

describe('a small file', () => {
  it('is a warning to look at, not a problem: a pale map compresses like a blank page', async () => {
    const { TestBrowser } = await import('./browser');
    const { writeFileSync } = await import('node:fs');
    const b = new TestBrowser('PROJ-72', {
      cwd: '/x',
      env: process.env,
      pause: async () => undefined
    });
    vi.spyOn(b, 'pw').mockImplementation(async (args: string[]) => {
      if (args[0] === 'screenshot') {
        const png = Buffer.alloc(24);
        png.write('IHDR', 12, 'ascii');
        png.writeUInt32BE(40, 16);
        png.writeUInt32BE(30, 20);
        writeFileSync(args[1]!.replace('--filename=', ''), png);
      }
      if (args[0] === 'eval' && args[1] === '[innerWidth, innerHeight].join()') {
        return { code: 0, out: '### Result\n"40,30"\n' };
      }
      return { code: 0, out: '' };
    });
    const r = await b.shots('R1-pale', [[40, 30]], null, null, true);
    expect(r.problems).toEqual([]);
    expect(r.warnings).toHaveLength(2);
    // One retry for each scheme, not four: the set must finish in the time of a Bash call.
    const shots = vi.mocked(b.pw).mock.calls.filter(([a]) => a[0] === 'screenshot');
    expect(shots).toHaveLength(4);
  });
});
