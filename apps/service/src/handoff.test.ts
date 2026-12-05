import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Flow, Ticket } from '@agent-ticket-board/core';
import { handback, writeDesignBrief, writeHandoff } from './handoff';

const ticket = {
  key: 'PROJ-9',
  summary: 'Version field',
  status: 'In Progress',
  type: 'Story',
  priority: 'Low',
  labels: [],
  points: 1,
  updated: null
} as Ticket;
const flow: Flow = {
  stage: 'testing',
  worktree: '/w/proj-9',
  run: { id: 'r1', state: 'done', stage: 'testing', started: 'x', model: 'm' }
};

describe('writeHandoff', () => {
  it('writes the handoff file and returns the prompt and the worktree', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'atb-handoff-')), 'PROJ-9');
    const r = await writeHandoff({ ticket, flow, comments: ['Stricter'], dir, atb: 'atb' });
    expect(r.file).toBe(join(dir, 'handoff.md'));
    expect(r.folder).toBe('/w/proj-9');
    expect(r.prompt).toContain(r.file);
    const text = readFileSync(r.file, 'utf8');
    expect(text).toContain('- Stricter');
    expect(text).toContain(join(dir, 'runs', 'r1', 'messages.jsonl'));
  });
});

describe('handback', () => {
  it('applies the summary and the re-plan flag from the body', () => {
    const f = handback(flow, { summary: 'Fixed it', replan: false }, 'now');
    expect(f.chat?.summary).toBe('Fixed it');
    expect(f.need?.actions[0]?.id).toBe('startTesting');
  });
  it('needs an agent record', () => {
    expect(() => handback(null, { summary: 'x' }, 'now')).toThrow(/no agent record/);
  });
});

describe('writeDesignBrief', () => {
  const described = {
    ...ticket,
    description: {
      type: 'doc',
      version: 1,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Lanes on one axis.' }] }]
    }
  } as Ticket;

  it('writes the brief with the references and the code so far, and a /design prompt', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'atb-design-')), 'PROJ-9');
    const ref = join(dir, 'design', 'reference');
    mkdirSync(join(ref, 'vendor'), { recursive: true });
    writeFileSync(join(ref, 'Main.dc.html'), '<html/>');
    writeFileSync(join(ref, 'README.md'), 'notes');
    writeFileSync(join(ref, 'support.js'), '');
    writeFileSync(join(ref, 'vendor', 'react.js'), '');
    const r = await writeDesignBrief({
      ticket: described,
      flow: { ...flow, requirements: [{ id: 'R1', text: 'Lanes collapse', check: 'Click' }] },
      comments: ['Use the dark theme'],
      dir,
      changed: ['apps/web/src/Lanes.tsx'],
      repo: '/code/app',
      designSystem: 'Acme UI',
      link: 'https://example.com/artifact/abc',
      board: 'node /x/atb.cjs'
    });
    expect(r.file).toBe(join(dir, 'design-brief.md'));
    expect(r.folder).toBe('/w/proj-9');
    expect(r.prompt).toBe(
      `/design PROJ-9: Version field. Read the brief in ${r.file} first, and follow its references.`
    );
    const text = readFileSync(r.file, 'utf8');
    expect(text).toContain('Lanes on one axis.');
    expect(text).toContain('- R1: Lanes collapse');
    expect(text).toContain('- Main.dc.html');
    expect(text).toContain('- README.md');
    expect(text).not.toContain('support.js');
    expect(text).not.toContain('react.js');
    expect(text).toContain('- apps/web/src/Lanes.tsx');
    expect(text).toContain('- Use the dark theme');
    expect(text).toContain('Use the design system "Acme UI".');
    expect(text).toContain('is published at https://example.com/artifact/abc');
    expect(text).toContain('`node /x/atb.cjs design-link PROJ-9 <url>`');
  });

  it('works before the board has a record: the chat opens in the repository', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'atb-design-')), 'PROJ-9');
    const r = await writeDesignBrief({
      ticket,
      flow: null,
      comments: [],
      dir,
      changed: [],
      repo: '/code/app',
      designSystem: null,
      link: null,
      board: 'node /x/atb.cjs'
    });
    expect(r.folder).toBe('/code/app');
    const text = readFileSync(r.file, 'utf8');
    expect(text).toContain('Board stage: not started.');
    expect(text).not.toContain('## References to follow');
    expect(text).not.toContain('design system "');
    expect(text).not.toContain('is published at');
    expect(text).toContain('design-link PROJ-9 <url>');
  });
});
