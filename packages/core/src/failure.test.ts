import { describe, expect, it } from 'vitest';
import { describeFailure } from './failure';

const hook =
  'out=$(echo \'{}\' | node .claude/hooks/check-new-component-tests.mjs); test -z "$out" || { echo "$out"; exit 1; }';
const block = JSON.stringify({
  decision: 'block',
  reason: 'New component file(s) with no test:\n- apps/nq/src/A/B.tsx\nAdd B.test.tsx.'
});

describe('describeFailure', () => {
  it('names a script command by the script and shows a blocking hook as its reason', () => {
    expect(describeFailure(hook, `${block}\n`)).toEqual({
      ask: 'check-new-component-tests failed.',
      detail: 'New component file(s) with no test:\n- apps/nq/src/A/B.tsx\nAdd B.test.tsx.'
    });
  });

  it('shows the end of plain output', () => {
    const out = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n');
    const r = describeFailure('pnpm lint', out);
    expect(r.ask).toBe('pnpm lint failed.');
    expect(r.detail.split('\n')).toHaveLength(12);
    expect(r.detail.endsWith('line 29')).toBe(true);
  });

  it('cuts a long first line and skips comments', () => {
    const r = describeFailure(`# generate\n${'x '.repeat(60)}`, 'boom');
    expect(r.ask.endsWith('… failed.')).toBe(true);
    expect(r.ask).not.toContain('generate');
  });

  it('keeps JSON without a reason as it is', () => {
    expect(describeFailure('pnpm t', '{"a":1}').detail).toBe('{"a":1}');
  });
});
