import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakedChangeOf, STAGE_SPECS } from './stages';

describe('the development stage', () => {
  it('keeps the built steps of a plan revised for a change: the build makes only the new ones', () => {
    const f = STAGE_SPECS.development.begin({
      stage: 'planning',
      changes: [{ text: 'Stricter', at: 'now', planned: true }],
      steps: [
        { n: 1, text: 'Built', covers: ['R1'], state: 'done' },
        { n: 2, text: 'New', covers: ['R1'], state: 'todo' },
        { n: 3, text: 'Was current', covers: ['R1'], state: 'current' }
      ]
    });
    expect(f.steps?.map((s) => s.state)).toEqual(['done', 'todo', 'todo']);
  });
});

describe('the code review stage', () => {
  const spec = STAGE_SPECS['code-review'];

  it('refuses a ticket that the developer has not approved', () => {
    expect(spec.refuse({ stage: 'testing', worktree: '/wt' })).toMatch(/approve/);
    expect(spec.refuse({ stage: 'testing', worktree: '/wt', approved: 'now' })).toBeNull();
  });

  it('moves the record to Code review and clears the need', () => {
    const f = spec.begin({
      stage: 'testing',
      approved: 'now',
      need: { kind: 'decision', ask: 'Approved.', actions: [] }
    });
    expect(f.stage).toBe('code-review');
    expect(f.need).toBeUndefined();
    expect(f.approved).toBe('now');
  });

  it('gives the run the board reviewers and the subagent tool, and no commit or push command', () => {
    expect(Object.keys(spec.agents ?? {})).toEqual([
      'correctness',
      'code-style',
      'history',
      'drift',
      'verifier'
    ]);
    expect(spec.tools).toContain('Agent');
    expect(spec.allowed.some((a) => /git (commit|push|merge)/.test(a))).toBe(false);
  });

  it('lets the reviewers read and never write', () => {
    for (const a of Object.values(spec.agents ?? {})) {
      expect(a.tools.some((t) => /^(Edit|Write)$/.test(t))).toBe(false);
    }
  });
});

describe('fakedChangeOf', () => {
  it('finds the fake routes that answer a request that the branch adds, and ignores tests and old code', () => {
    const dir = mkdtempSync(join(tmpdir(), 'atb-fake-'));
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.email=a@example.com', '-c', 'user.name=A', ...a], {
        cwd: dir
      });
    git('init', '-q');
    writeFileSync(join(dir, 'old.ts'), 'export const OLD = "SitesList";\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(join(dir, 'zones.ts'), 'export const Q = "query ZonesByIds";\n');
    writeFileSync(join(dir, 'zones.test.ts'), 'const M = "CamerasByIds";\n');
    mkdirSync(join(dir, '.playwright-cli'));
    expect(fakedChangeOf(dir)).toEqual([]);
    writeFileSync(
      join(dir, '.playwright-cli', 'mock.js'),
      "async page => { await page.route('**/gql', r => { const b = r.request().postData() || ''; if (b.includes('ZonesByIds') || b.includes('SitesList') || b.includes('CamerasByIds')) { return r.fulfill({ body: '{}' }); } return r.continue(); }); }"
    );
    expect(fakedChangeOf(dir)).toEqual(['ZonesByIds']);
  });

  it('also reads the route code that the run ran inline, when no fake API file exists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'atb-fake-'));
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.email=a@example.com', '-c', 'user.name=A', ...a], {
        cwd: dir
      });
    git('init', '-q');
    writeFileSync(join(dir, 'a.ts'), 'export {};\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(join(dir, 'zones.ts'), 'export const Q = "query ZonesByIds";\n');
    const messages = join(dir, 'messages.jsonl');
    const call = (command: string) =>
      JSON.stringify({
        message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] }
      });
    writeFileSync(
      messages,
      [
        call('pnpm exec playwright-cli -s=x snapshot'),
        'not json',
        call(
          `pnpm exec playwright-cli -s=x run-code "async page => { await page.route('**/gql', r => (r.request().postData() || '').includes('ZonesByIds') ? r.fulfill({ body: '{}' }) : r.continue()); }"`
        )
      ].join('\n')
    );
    expect(fakedChangeOf(dir)).toEqual([]);
    expect(fakedChangeOf(dir, messages)).toEqual(['ZonesByIds']);
  });
});
