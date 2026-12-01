import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { memoryDir, memorySection, projectMemory, withoutSections } from './memory';

describe('project memory', () => {
  it("finds Claude Code's memory folder of the main checkout, not of the worktree", () => {
    expect(memoryDir('/Users/dev/Projects/web-app', '/h/.claude')).toBe(
      '/h/.claude/projects/-Users-dev-Projects-web-app/memory'
    );
    expect(memoryDir('/a/b.c_d', '/h/.claude')).toBe('/h/.claude/projects/-a-b-c-d/memory');
  });
  it('reads the index when the folder has one, and nothing otherwise', () => {
    const home = mkdtempSync(join(tmpdir(), 'atb-claude-'));
    expect(projectMemory('/x/app', home)).toBeNull();
    const dir = memoryDir('/x/app', home);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'MEMORY.md'),
      '# Memory Index\n- [Mocks](feedback_mocks.md) — reuse mock.js\n'
    );
    expect(projectMemory('/x/app', home)).toEqual({
      dir,
      index: expect.stringContaining('feedback_mocks.md')
    });
  });
  it('leaves out the sections that the config names, by the start of the heading, in any case', () => {
    const md =
      '# Memory Index\n\n## Active work\n- [A](a.md) — PROJ-2\n\n## Tests\n- [T](t.md) — vitest\n\n## Deferred backlog (own PRs)\n- [D](d.md)\n';
    const out = withoutSections(md, ['active work', 'Deferred backlog']);
    expect(out).toContain('## Tests');
    expect(out).toContain('# Memory Index');
    expect(out).not.toContain('a.md');
    expect(out).not.toContain('d.md');
    expect(withoutSections(md, [])).toBe(md);
    expect(withoutSections(md, [' '])).toBe(md);
  });
  it('filters the index that it reads', () => {
    const home = mkdtempSync(join(tmpdir(), 'atb-claude-'));
    const dir = memoryDir('/x/app', home);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'MEMORY.md'),
      '# Memory Index\n## Writing\n- [W](w.md)\n## Tests\n- [T](t.md)\n'
    );
    expect(projectMemory('/x/app', home, ['Writing'])?.index).toBe(
      '# Memory Index\n## Tests\n- [T](t.md)'
    );
  });
  it('gives the agent the index, where the notes are, and that they come first', () => {
    const s = memorySection({
      dir: '/m',
      index: '# Memory Index\n- [Mocks](feedback_mocks.md) — reuse'
    });
    expect(s).toContain('# What earlier sessions in this repository learned');
    expect(s).toContain('/m/<file>');
    expect(s).toMatch(/Read the notes that apply to your work before you start/);
    expect(s).toMatch(/follow them over your own habits/);
    expect(s).toContain('- [Mocks](feedback_mocks.md) — reuse');
  });
});
