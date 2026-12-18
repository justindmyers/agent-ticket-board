import { describe, expect, it } from 'vitest';
import { acceptBuild, applyBuild } from './development';
import { shotGroups, shotSet } from './look';
import { testDataSection } from './planning';
import {
  fakeMatchers,
  fakesOfChange,
  rejectFakedChange,
  applyRetake,
  applyTest,
  retakePrompt,
  expandShots,
  markStaleShots,
  approveTestingFlow,
  canTest,
  retakesShots,
  parseTest,
  TEST_SCHEMA,
  testPrompt,
  type TestResult
} from './testing';
import type { Flow, Ticket } from './types';

const ticket: Ticket = {
  key: 'PROJ-7',
  summary: 'Sort cameras by zone count',
  status: 'In Progress',
  type: 'Story',
  priority: 'Medium',
  labels: [],
  points: 3,
  updated: null
};

const built: Flow = {
  stage: 'testing',
  worktree: '/code/example-app-wt',
  requirements: [
    { id: 'R1', text: 'A Zones sort option', check: 'Unit test' },
    { id: 'R2', text: 'Descending by default', check: 'Click path: open the list, sort by zones' }
  ],
  steps: [
    { n: 1, text: 'Add the sort key', covers: ['R1'], state: 'done' },
    {
      n: 2,
      text: 'Check it in the browser',
      covers: ['R2'],
      state: 'todo',
      note: 'Needs a dev server.'
    }
  ]
};

const pass: TestResult = {
  requirements: [
    {
      id: 'R1',
      ok: true,
      test: 'pnpm vitest sort',
      shots: [],
      seen: '',
      record: '',
      unchecked: [],
      data: 'none',
      expected: '',
      found: '',
      note: ''
    },
    {
      id: 'R2',
      ok: true,
      test: '',
      shots: ['/shots/PROJ-7/R2-light-1400x900.png'],
      seen: 'The list sorted by zones, highest first.',
      record: 'Record 1: it has the data.',
      unchecked: [],
      data: 'real',
      expected: '',
      found: '',
      note: ''
    }
  ],
  writes: [],
  fixes: [],
  summary: 'Both pass.'
};

const env = {
  url: 'http://localhost:3002/',
  session: 'kb-PROJ-7',
  shots: '/bin/node /bin/atb.cjs shots PROJ-7',
  commands: ['pnpm exec playwright-cli', '/bin/node /bin/atb.cjs shots PROJ-7']
};

describe('the way into Testing', () => {
  it('offers Start testing after a clean build', () => {
    const ok = { ok: true, note: '' };
    const f = applyBuild(
      { ...built, stage: 'development', steps: [{ ...built.steps![0]! }] },
      {
        steps: [{ n: 1, done: true, check: 'vitest', ok: true, note: '' }],
        gate: { typecheck: ok, lint: ok, tests: ok },
        summary: '',
        followups: []
      }
    );
    expect(f.need?.actions[0]).toEqual({ id: 'startTesting', label: 'Start testing' });
  });

  it('offers Start testing after Move to Testing', () => {
    const f = acceptBuild({
      ...built,
      stage: 'development',
      checks: [{ name: 'Tests', ok: true }]
    });
    expect(f.need?.actions[0]).toEqual({ id: 'startTesting', label: 'Start testing' });
  });

  it('needs a worktree and requirements', () => {
    expect(canTest(built)).toBeNull();
    expect(canTest({ ...built, worktree: undefined })).toMatch(/worktree/);
    expect(canTest({ ...built, stage: 'planning' })).toMatch(/Testing/);
    // A ticket in Ship that was tested takes its screenshots again, and stays in Ship.
    const shipped = {
      ...built,
      stage: 'ship' as const,
      evidence: { R1: { ok: true, data: 'real' as const } }
    };
    expect(canTest(shipped)).toBeNull();
    expect(retakesShots(shipped)).toBe(true);
    // Not one that was never tested, and not one without a worktree or requirements.
    expect(canTest({ ...shipped, evidence: {} })).toMatch(/Testing starts after/);
    expect(canTest({ ...shipped, worktree: undefined })).toMatch(/Testing starts after/);
    expect(retakesShots({ ...built, evidence: shipped.evidence })).toBe(false);
  });
});

describe('testPrompt', () => {
  it('never lets a fake answer stand in for the code under test, also in a fake API from earlier runs', () => {
    const p = testPrompt(ticket, built, [], { ...env, mocked: true });
    expect(p).toContain('Never fake a request that the changed code makes');
    expect(p).toContain('Never fake an answer to make a requirement pass.');
    expect(p).toContain('Read the file before');
    expect(p).toContain('has data fake, never real');
    expect(p).not.toContain('Use it.');
    const r = retakePrompt(ticket, built, { ...env, mocked: true });
    expect(r).toContain('Never fake a request that the changed code makes');
  });

  it('gives the env profiles and says that a profile that does not match is setup, not a defect', () => {
    const p = testPrompt(ticket, built, [], {
      ...env,
      profiles: ['Main org', 'Test org'],
      profileCommand: '/bin/node /bin/atb.cjs app-profile PROJ-7'
    });
    expect(p).toContain('`/bin/node /bin/atb.cjs app-profile PROJ-7 "<label>"`');
    expect(p).toContain('Profiles: "Main org", "Test org".');
    expect(p).toMatch(/That is setup, not a defect/);
    expect(p).toMatch(/not-done in `unchecked`, and say which profile is missing/);
    expect(testPrompt(ticket, built, [], env)).not.toMatch(/env profile/);
  });

  it('gives the live app, the browser session, the shots command and the open steps', () => {
    const p = testPrompt(ticket, built, [], env);
    expect(p).toContain('http://localhost:3002/');
    expect(p).toContain('pnpm exec playwright-cli -s=kb-PROJ-7');
    expect(p).toContain('/bin/node /bin/atb.cjs shots PROJ-7 <name>');
    expect(p).toContain(
      'R2: Descending by default. Check: Click path: open the list, sort by zones'
    );
    expect(p).toContain(
      'Step 2 (Check it in the browser) was left for Testing: Needs a dev server.'
    );
    expect(p).toMatch(/View every screenshot/);
    expect(p).toMatch(
      /run-code files run in a sandbox: no require, import, URL, setTimeout or globalThis/
    );
    expect(p).toContain('--focus="<heading text or CSS selector>"');
    expect(p).toMatch(/check that each size shows that part/);
    expect(p).toMatch(/502 or a connection error.*reload and try again/s);
    expect(p).toContain('run-code --filename .playwright-cli/');
    expect(p).toMatch(/Do not commit/);
  });
});

describe('the test answer', () => {
  it('requires evidence fields for each requirement', () => {
    const item = TEST_SCHEMA.properties.requirements.items;
    expect(item?.required).toEqual([
      'id',
      'ok',
      'test',
      'shots',
      'seen',
      'record',
      'unchecked',
      'data',
      'expected',
      'found',
      'note'
    ]);
    expect(() => parseTest({ requirements: [{ id: 'R1' }] })).toThrow(/unexpected shape/);
  });

  it('keeps the evidence, and asks for approval when every requirement passes', () => {
    const f = applyTest(built, parseTest(pass));
    expect(f.evidence?.R2).toEqual({
      ok: true,
      data: 'real',
      shots: ['/shots/PROJ-7/R2-light-1400x900.png'],
      seen: 'The list sorted by zones, highest first.',
      record: 'Record 1: it has the data.'
    });
    expect(f.evidence?.R1).toEqual({ ok: true, data: 'none', test: 'pnpm vitest sort' });
    expect(f.need).toEqual({
      kind: 'decision',
      ask: 'Tested: 2 of 2 requirements pass, with evidence.',
      actions: [
        { id: 'approveTesting', label: 'Approve for code review' },
        { id: 'openWorktree', label: 'Open worktree' }
      ]
    });
  });

  it('names the requirements that fail, with the reasons in the detail', () => {
    const r = {
      ...pass,
      requirements: [
        pass.requirements[0]!,
        { ...pass.requirements[1]!, ok: false, note: 'Sorted ascending' }
      ]
    };
    const f = applyTest(built, r);
    expect(f.need).toMatchObject({
      kind: 'problem',
      ask: 'R2 does not pass.',
      detail: 'R2: Sorted ascending.',
      actions: [
        { id: 'startDevelopment', label: 'Fix and build again' },
        { id: 'openWorktree', label: 'Open worktree' }
      ]
    });
  });

  it('records the approval', () => {
    const f = approveTestingFlow(applyTest(built, parseTest(pass)), '2026-01-05T10:00:00Z');
    expect(f.approved).toBe('2026-01-05T10:00:00Z');
    expect(f.need?.ask).toBe('Approved for code review.');
  });
});

describe('screenshot sets', () => {
  const dir = '/home/t/PROJ-7/shots';
  const files = ['R2-list', 'R3-details'].flatMap((n) =>
    ['light', 'dark'].flatMap((s) =>
      ['390x844', '1400x900', '3440x1440'].map((z) => `${dir}/${n}-${s}-${z}.png`)
    )
  );
  const sizes = ['1400x900', '3440x1440', '390x844'];

  it('reads the set name from a name or from any of its files', () => {
    expect(shotSet('R2-list')).toBe('R2-list');
    expect(shotSet('/x/R2-list-dark-390x844.png')).toBe('R2-list');
  });
  it('attaches every file of each set that the agent names: sizes in the config order, light then dark', () => {
    expect(expandShots(['R2-list'], files, sizes).map((p) => p.split('/').pop())).toEqual([
      'R2-list-light-1400x900.png',
      'R2-list-dark-1400x900.png',
      'R2-list-light-3440x1440.png',
      'R2-list-dark-3440x1440.png',
      'R2-list-light-390x844.png',
      'R2-list-dark-390x844.png'
    ]);
  });
  it('takes a set once, also when the agent gives two of its files, and keeps a path it cannot match', () => {
    const got = expandShots(
      ['/a/R2-list-light-1400x900.png', 'R2-list-dark-390x844.png', '/b/other.png'],
      files,
      sizes
    );
    expect(got).toHaveLength(7);
    expect(got.at(-1)).toBe('/b/other.png');
  });
  it('groups the shots of a requirement by set, for the clients', () => {
    expect(
      shotGroups(expandShots(['R2-list', 'R3-details'], files, sizes)).map((g) => [
        g.set,
        g.shots.length
      ])
    ).toEqual([
      ['R2-list', 6],
      ['R3-details', 6]
    ]);
  });
  it('applies the sets of each requirement', () => {
    const f = applyTest(
      { stage: 'testing', requirements: [{ id: 'R2', text: 'x', check: 'y' }] },
      {
        requirements: [
          {
            id: 'R2',
            ok: true,
            test: '',
            shots: ['R2-list'],
            seen: 'ok',
            record: 'Record 1: it has the data.',
            unchecked: [],
            data: 'real',
            expected: '',
            found: '',
            note: ''
          }
        ],
        writes: [],
        fixes: [],
        summary: 's'
      },
      { files, sizes }
    );
    expect(f.evidence?.R2?.shots).toHaveLength(6);
  });
});

describe('markStaleShots', () => {
  const f = {
    stage: 'testing' as const,
    requirements: [
      { id: 'R1', text: 'x', check: 'y' },
      { id: 'R2', text: 'x', check: 'y' }
    ],
    evidence: {
      R1: { ok: true, shots: ['/s/R1-a-light-1400x900.png'], seen: 'ok' },
      R2: { ok: true, shots: ['/s/R2-b-light-1400x900.png'], seen: 'ok' }
    }
  };
  const passing = {
    ...f,
    need: {
      kind: 'decision' as const,
      ask: 'Tested: 2 of 2 requirements pass, with evidence.',
      actions: [
        { id: 'approveTesting', label: 'Approve for code review' },
        { id: 'openWorktree', label: 'Open worktree' }
      ]
    }
  };
  it('keeps every pass, says which shots are older and what changed, and still offers Approve first', () => {
    const out = markStaleShots(
      passing,
      { '/s/R1-a-light-1400x900.png': 100, '/s/R2-b-light-1400x900.png': 300 },
      { file: 'EdgeUpgradeButton.tsx', at: 200 }
    );
    expect(out.evidence).toBe(passing.evidence);
    expect(out.need?.kind).toBe('decision');
    expect(out.need?.detail).toBe(
      'The screenshots of R1 are older than the last change, in EdgeUpgradeButton.tsx. If that change can affect them, test again. Otherwise approve.'
    );
    expect(out.need?.actions.map((a) => a.id)).toEqual([
      'approveTesting',
      'startTesting',
      'openWorktree'
    ]);
  });
  it('leaves a ticket that has failing requirements alone: it already offers Test again', () => {
    const failing = { ...passing, need: { ...passing.need, kind: 'problem' as const } };
    expect(
      markStaleShots(failing, { '/s/R1-a-light-1400x900.png': 1 }, { file: 'x.ts', at: 9 })
    ).toBe(failing);
  });
  it('changes nothing when every shot is newer', () => {
    const out = markStaleShots(
      passing,
      { '/s/R1-a-light-1400x900.png': 300, '/s/R2-b-light-1400x900.png': 300 },
      { file: 'x.ts', at: 200 }
    );
    expect(out).toBe(passing);
  });
});

describe('what to do about a failing requirement', () => {
  const miss = { ...pass, requirements: [pass.requirements[0]!] };

  it('sends a requirement that was tested and failed back to the code, with no test run that changes nothing', () => {
    const f = applyTest(built, {
      ...pass,
      requirements: [
        pass.requirements[0]!,
        { ...pass.requirements[1]!, ok: false, note: 'Upgrade is enabled for a Failed edge.' }
      ]
    });
    expect(f.need?.actions.map((a) => a.label)).toEqual(['Fix and build again', 'Open worktree']);
  });

  it('offers only a test run when a requirement has no evidence at all', () => {
    const f = applyTest(built, miss);
    expect(f.need?.actions.map((a) => a.label)).toEqual(['Test again', 'Open worktree']);
  });
});

describe('a failing requirement says what, in plain words', () => {
  const failing = {
    ...pass,
    requirements: [
      pass.requirements[0]!,
      {
        ...pass.requirements[1]!,
        ok: false,
        expected: 'Upgrade is enabled only when the edge state is Ready.',
        found: 'Edge E (state Update Failed) has an enabled Upgrade button.',
        note: 'The helper allows a retry.'
      }
    ]
  };

  it('keeps expected and found in the evidence, only for a failing requirement', () => {
    const f = applyTest(built, failing);
    expect(f.evidence?.R2).toMatchObject({
      expected: 'Upgrade is enabled only when the edge state is Ready.',
      found: 'Edge E (state Update Failed) has an enabled Upgrade button.'
    });
    expect(f.evidence?.R1).not.toHaveProperty('expected');
  });

  it('puts expected and found in the banner, not the code note', () => {
    const f = applyTest(built, failing);
    expect(f.need?.detail).toBe(
      'R2: Expected: Upgrade is enabled only when the edge state is Ready. Found: Edge E (state Update Failed) has an enabled Upgrade button.'
    );
  });

  it('asks the agent for plain words, with no function names', () => {
    const p = testPrompt(ticket, built, [], {
      url: 'http://localhost:3001',
      session: 's',
      shots: 'atb shots',
      mocked: false,
      commands: ['pnpm']
    });
    expect(p).toContain('`expected`');
    expect(p).toContain('`found`');
    expect(p).toContain('no function or file names');
  });
});

describe('where the evidence came from', () => {
  const withWrites: Flow = {
    ...built,
    writes: [
      { method: 'PUT', path: '/api/edges/:id/update-settings', why: 'R2' },
      { method: 'POST', path: '/api/edges/:id/upgrade-request', why: 'R2' }
    ]
  };
  const result = (data: 'real' | 'fake' | 'none', writes: TestResult['writes']): TestResult => ({
    ...pass,
    requirements: [
      { ...pass.requirements[0]!, data: 'none' },
      { ...pass.requirements[1]!, data }
    ],
    writes
  });

  it('keeps the data source of each requirement in the evidence', () => {
    const f = applyTest(withWrites, result('fake', []));
    expect(f.evidence?.R1?.data).toBe('none');
    expect(f.evidence?.R2?.data).toBe('fake');
  });

  it('records the result of each approved write', () => {
    const f = applyTest(
      withWrites,
      result('real', [
        { method: 'PUT', path: '/api/edges/:id/update-settings', made: true, result: '200 saved' },
        {
          method: 'POST',
          path: '/api/edges/:id/upgrade-request',
          made: false,
          result: 'No real edge exists.'
        }
      ])
    );
    expect(f.writeRuns).toEqual([
      { method: 'PUT', path: '/api/edges/:id/update-settings', made: true, result: '200 saved' },
      {
        method: 'POST',
        path: '/api/edges/:id/upgrade-request',
        made: false,
        result: 'No real edge exists.'
      }
    ]);
  });

  it('keeps the pass, and says in the decision which requirements used fake data and which writes were not made', () => {
    const f = applyTest(
      withWrites,
      result('fake', [
        { method: 'PUT', path: '/api/edges/:id/update-settings', made: false, result: 'Faked.' }
      ])
    );
    expect(f.need?.kind).toBe('decision');
    expect(f.need?.actions[0]?.id).toBe('approveTesting');
    expect(f.need?.detail).toBe(
      'Fake data: R2. Approved writes not made against the backend: PUT /api/edges/:id/update-settings, POST /api/edges/:id/upgrade-request.'
    );
  });

  it('names the button for an approval with writes that were not made', () => {
    const f = applyTest(withWrites, result('real', []));
    expect(f.need?.actions[0]).toEqual({
      id: 'approveTesting',
      label: 'Approve with untested writes'
    });
  });

  it('keeps the plain button when every approved write was made', () => {
    const f = applyTest(
      withWrites,
      result('real', [
        { method: 'PUT', path: '/api/edges/:id/update-settings', made: true, result: '200' },
        { method: 'POST', path: '/api/edges/:id/upgrade-request', made: true, result: '200' }
      ])
    );
    expect(f.need?.actions[0]?.label).toBe('Approve for code review');
  });

  it('adds no note when everything ran against the real backend', () => {
    const f = applyTest(
      withWrites,
      result('real', [
        { method: 'PUT', path: '/api/edges/:id/update-settings', made: true, result: '200' },
        { method: 'POST', path: '/api/edges/:id/upgrade-request', made: true, result: '200' }
      ])
    );
    expect(f.need?.detail).toBeUndefined();
  });

  it('asks for the data source and the write results in the prompt', () => {
    const p = testPrompt(ticket, withWrites, [], {
      url: 'http://localhost:3001',
      session: 's',
      shots: 'atb shots',
      mocked: false,
      commands: ['pnpm']
    });
    expect(p).toContain('Report each approved write in `writes`');
    expect(p).toContain('Never count a faked answer as made.');
    expect(p).toContain('Set `data` to fake');
  });
});

describe('the stale screenshot note and the data note', () => {
  it('keeps the fake data and unmade writes lines when the screenshots are also older', () => {
    const f: Flow = {
      ...built,
      writes: [{ method: 'PUT', path: '/api/e/:id', why: 'R2' }],
      requirements: [{ id: 'R2', text: 'x', check: 'y' }] as Flow['requirements'],
      evidence: { R2: { ok: true, data: 'fake', shots: ['/shots/PROJ-7/R2-light-1400x900.png'] } },
      need: {
        kind: 'decision',
        ask: 'Tested: 1 of 1 requirements pass, with evidence.',
        detail: 'Fake data: R2. Approved writes not made against the backend: PUT /api/e/:id.',
        actions: [{ id: 'approveTesting', label: 'Approve for code review' }]
      }
    };
    const out = markStaleShots(
      f,
      { '/shots/PROJ-7/R2-light-1400x900.png': 100 },
      { file: 'A.tsx', at: 200 }
    );
    expect(out.need?.detail).toBe(
      'Fake data: R2. Approved writes not made against the backend: PUT /api/e/:id. The screenshots of R2 are older than the last change, in A.tsx. If that change can affect them, test again. Otherwise approve.'
    );
  });
});

describe('a retake of the screenshots', () => {
  const ticket = { key: 'PROJ-1', summary: 'Edge update controls' } as Parameters<
    typeof retakePrompt
  >[0];
  const flow: Flow = {
    stage: 'ship',
    worktree: '/wt',
    requirements: [
      { id: 'R1', text: 'The card shows the version', check: 'c' },
      { id: 'R2', text: 'Only admins see it', check: 'c' }
    ],
    evidence: {
      R1: {
        ok: false,
        data: 'fake',
        note: 'Kept.',
        shots: ['/s/R1-card-light-1400x900.png', '/s/R1-card-dark-1400x900.png']
      },
      R2: { ok: true, data: 'real' }
    },
    review: 'Old summary.',
    assumptions: ['An assumption of the plan.'],
    steps: [{ n: 1, text: 'A step', covers: [], state: 'current' }]
  };
  const env = {
    url: 'http://localhost:3002/',
    session: 'atb-PROJ-1',
    shots: '/bin/atb shots PROJ-1',
    commands: ['pnpm exec playwright-cli', '/bin/atb shots']
  };

  it('says that the code is final, and that the agent changes no file but judges every shot', () => {
    const p = retakePrompt(ticket, flow, env);
    expect(p).toContain('The code in this worktree is final');
    expect(p).toContain('The plan below can differ from the code. That is not a failure');
    expect(p).toContain('Do not change any file of the repository');
    expect(p).toContain('Judge every screenshot against its requirement');
    expect(p).not.toContain('Do not judge the requirements');
    expect(p).not.toContain('Set ok to true and data to real');
  });
  it('asks for the action that the requirement names, and for a framing judgment from the shot', () => {
    const p = retakePrompt(ticket, flow, env);
    expect(p).toContain('A requirement about Back needs a shot taken after Back.');
    expect(p).toContain('An element that is cut off, off-center or larger than the view fails');
  });
  it('says that a requirement with an empty `seen` does not pass', () => {
    expect(retakePrompt(ticket, flow, env)).toContain('with an empty `seen` does not pass');
  });
  it('lists only the requirements that had screenshots, with their set names', () => {
    const p = retakePrompt(ticket, flow, env);
    expect(p).toContain('- R1: The card shows the version. Sets: R1-card');
    expect(p).not.toContain('R2: Only admins');
  });
  it('leaves out the plan, the comments, the assumptions and the steps that the first test got', () => {
    const p = retakePrompt(ticket, flow, env);
    expect(p).not.toContain('# Assumptions');
    expect(p).not.toContain('# Comments');
    expect(p).not.toContain('Steps that Development');
    expect(p).not.toMatch(/fix the code/i);
    expect(p).not.toContain('# Writes to the backend');
  });
  it('says which commands the agent may run, and mentions the fake API only when it is loaded', () => {
    expect(retakePrompt(ticket, flow, env)).toContain(
      'one for each call: pnpm exec playwright-cli; /bin/atb shots.'
    );
    expect(retakePrompt(ticket, flow, env)).not.toContain('A fake API from earlier test runs');
    expect(retakePrompt(ticket, flow, { ...env, mocked: true })).toContain(
      'A fake API from earlier test runs'
    );
  });

  const result = (shots: string[]) =>
    ({
      requirements: [
        {
          id: 'R1',
          ok: true,
          test: '',
          shots,
          seen: 'New.',
          record: 'Record 1: it has the data.',
          unchecked: [],
          data: 'real',
          expected: '',
          found: '',
          note: ''
        },
        {
          id: 'R9',
          ok: true,
          test: '',
          shots: ['R9-x'],
          seen: '',
          record: 'Record 1: it has the data.',
          unchecked: [],
          data: 'real',
          expected: '',
          found: '',
          note: ''
        }
      ],
      writes: [],
      fixes: [],
      summary: 'Agent judged everything fine.'
    }) as Parameters<typeof applyRetake>[1];

  it('replaces the screenshots and keeps every result, the note and the summary', () => {
    const out = applyRetake(flow, result(['R1-card']), {
      files: ['/s/R1-card-light-1400x900.png', '/s/R1-card-dark-1400x900.png'],
      sizes: ['1400x900']
    });
    expect(out.evidence?.R1).toMatchObject({ ok: false, data: 'fake', note: 'Kept.' });
    expect(out.evidence?.R1?.shots).toEqual([
      '/s/R1-card-light-1400x900.png',
      '/s/R1-card-dark-1400x900.png'
    ]);
    expect(out.review).toBe('Old summary.');
    expect(out.evidence?.R2).toEqual({ ok: true, data: 'real' });
  });
  it('ignores a requirement that it did not have, and one with no screenshots', () => {
    const out = applyRetake(flow, result([]));
    expect(out.evidence?.R1?.shots).toEqual(flow.evidence?.R1?.shots);
    expect(Object.keys(out.evidence ?? {})).toEqual(['R1', 'R2']);
  });

  const passing = {
    ...flow,
    evidence: { ...flow.evidence, R1: { ok: true, data: 'real' as const } }
  };
  const judged = (patch: Record<string, unknown>) => {
    const r = result(['R1-card']);
    r.requirements[0] = { ...r.requirements[0]!, ...patch } as (typeof r.requirements)[number];
    return r;
  };
  const files = { files: ['/s/R1-card-light-1400x900.png'], sizes: ['1400x900'] };

  it('records a failure that the agent reports, with the reason, and raises it as a problem', () => {
    const out = applyRetake(
      passing,
      judged({
        ok: false,
        seen: 'The facility is cut off on every side.',
        expected: 'The facility is centered and fully in view.',
        found: 'The facility is larger than the view.'
      }),
      files
    );
    expect(out.evidence?.R1).toMatchObject({
      ok: false,
      expected: 'The facility is centered and fully in view.',
      found: 'The facility is larger than the view.',
      seen: 'The facility is cut off on every side.',
      shots: ['/s/R1-card-light-1400x900.png']
    });
    expect(out.need).toMatchObject({ kind: 'problem' });
    expect(out.need?.ask).toContain('R1');
  });
  it('does not count a pass with an empty `seen`', () => {
    const out = applyRetake(passing, judged({ ok: true, seen: '  ' }), files);
    expect(out.evidence?.R1?.ok).toBe(false);
    expect(out.evidence?.R1?.found).toContain('did not say what the screenshots show');
    expect(out.need).toMatchObject({ kind: 'problem' });
  });
  it('records a failure that has no new screenshots, and keeps the earlier ones', () => {
    const out = applyRetake(
      passing,
      judged({ ok: false, shots: [], seen: 'Back never happened.', found: 'No Back shot.' })
    );
    expect(out.evidence?.R1).toMatchObject({ ok: false, found: 'No Back shot.' });
    expect(out.evidence?.R1?.shots).toBeUndefined();
  });
  it('sets no problem when every judged requirement passes with a description', () => {
    const out = applyRetake(
      passing,
      judged({ ok: true, seen: 'Centered and fully in view.' }),
      files
    );
    expect(out.evidence?.R1).toMatchObject({ ok: true, seen: 'Centered and fully in view.' });
    expect(out.need).toBeUndefined();
  });
  it('never turns an earlier failure into a pass', () => {
    const out = applyRetake(flow, judged({ ok: true, seen: 'Looks fine.' }), files);
    expect(out.evidence?.R1).toMatchObject({ ok: false, note: 'Kept.' });
  });
});

describe('a pass with parts left out', () => {
  const base = {
    id: 'R1',
    ok: true,
    test: '',
    shots: ['R1-back'],
    seen: 'Back framed the site.',
    record: 'Site A (id 1): its facility shows on the map.',
    data: 'real' as const,
    expected: '',
    found: '',
    note: ''
  };
  const flow = {
    stage: 'testing' as const,
    requirements: [{ id: 'R1', text: 'Back frames', check: 'Back, Forward' }]
  };
  const result = (
    unchecked: { part: string; why: 'covered' | 'not-done' | 'requirement-unclear'; by: string }[]
  ) => ({
    requirements: [{ ...base, unchecked }],
    writes: [],
    fixes: [],
    summary: 's'
  });

  it('counts a requirement with an unchecked part as not passed, and names the parts', () => {
    const f = applyTest(
      flow,
      result([
        { part: 'Forward', why: 'not-done', by: '' },
        { part: 'the panel text', why: 'requirement-unclear', by: 'it shows the element list' }
      ])
    );
    expect(f.evidence?.R1).toMatchObject({
      ok: false,
      gap: true,
      found:
        'Not checked: Forward; the panel text (the requirement asks for more than the ticket; the app: it shows the element list).'
    });
  });

  it('counts a part that a passing test covers as checked, and says so in seen', () => {
    const e = applyTest(
      flow,
      result([{ part: 'Region Back', why: 'covered', by: 'use-frame.test.tsx' }])
    ).evidence?.R1;
    expect(e?.ok).toBe(true);
    expect(e?.seen).toContain('Covered by tests: Region Back (use-frame.test.tsx).');
    // A covered part with no test named is not covered.
    expect(
      applyTest(flow, result([{ part: 'Region Back', why: 'covered', by: ' ' }])).evidence?.R1?.ok
    ).toBe(false);
  });

  it('does not pass a requirement with unchecked parts, and offers no approval', () => {
    const gapsOnly = applyTest(flow, result([{ part: 'Forward', why: 'not-done', by: '' }]));
    expect(gapsOnly.need).toMatchObject({
      kind: 'problem',
      ask: 'R1 does not pass.',
      detail: 'R1: Found: Not checked: Forward.',
      actions: [
        { id: 'startTesting', label: 'Check the parts that were not checked' },
        { id: 'openWorktree' }
      ]
    });
  });

  it('gives the next test run the parts that the last one did not check', () => {
    const gapsOnly = applyTest(
      flow,
      result([{ part: 'Forward by keyboard', why: 'not-done', by: '' }])
    );
    const p = testPrompt(ticket, gapsOnly, [], env);
    expect(p).toContain('# Parts that the last test run did not check');
    expect(p).toContain('- R1: Forward by keyboard.');
    expect(testPrompt(ticket, flow, [], env)).not.toContain('did not check');
  });

  it('tells the tester that a difference from the plan fails, and that keys are never not-done', () => {
    const p = testPrompt(ticket, flow, [], env);
    expect(p).toContain(
      'When the app does something other than the requirement or the plan says, the requirement fails'
    );
    expect(p).toContain('never list them as not-done');
  });

  it('passes when every part was checked', () => {
    expect(applyTest(flow, result([])).evidence?.R1?.ok).toBe(true);
  });
});

describe('the record of the evidence', () => {
  const flow = { stage: 'testing' as const, requirements: [{ id: 'R1', text: 'x', check: 'y' }] };
  const answer = (record: string, shots: string[]) => ({
    requirements: [
      {
        id: 'R1',
        ok: true,
        test: '',
        shots,
        seen: 'Seen.',
        record,
        unchecked: [],
        data: 'real' as const,
        expected: '',
        found: '',
        note: ''
      }
    ],
    writes: [],
    fixes: [],
    summary: 's'
  });

  it('does not pass shots that name no record', () => {
    expect(applyTest(flow, answer(' ', ['R1-a'])).evidence?.R1).toMatchObject({
      ok: false,
      found: expect.stringMatching(/does not name the record/)
    });
  });
  it('keeps the record, and needs none for a test alone', () => {
    expect(
      applyTest(flow, answer('Site B (id 4): 2 facilities on the map.', ['R1-a'])).evidence?.R1
    ).toMatchObject({
      ok: true,
      record: 'Site B (id 4): 2 facilities on the map.'
    });
    expect(applyTest(flow, answer('', [])).evidence?.R1?.ok).toBe(true);
  });
  it('gives the tester the data of each requirement and the notes, and says to check the record first', () => {
    const p = testPrompt(
      { ...ticket },
      {
        stage: 'testing',
        requirements: [
          {
            id: 'R1',
            text: 'Back frames',
            check: 'Click',
            data: 'A site whose facilities have a location'
          }
        ]
      },
      [],
      { url: 'http://x/', session: 's', shots: 'atb shots K', commands: [] }
    );
    expect(p).toContain('Check: Click Data: A site whose facilities have a location');
    expect(p).toMatch(
      /opens on the organization and the page that the last run used: do not test there unless it\s+fits/
    );
    expect(p).toMatch(/Switch the organization in the app when a note names another one/);
    expect(p).toMatch(/check in the app that the record has that data/);
    expect(p).toMatch(
      /Screenshots that you take yourself \(playwright-cli screenshot\) are for you to look at/
    );
  });
});

describe('the test data notes', () => {
  it("go to Planning and Testing, before the agent's own reading", () => {
    expect(testDataSection(['Site X: no facility has a location.', ' '])).toEqual([
      '',
      '# Test data (from the developer)',
      'Follow these when you choose or describe the data of a check. They come before your own reading.',
      '- Site X: no facility has a location.'
    ]);
    expect(testDataSection([])).toEqual([]);
  });
});

describe('screenshots as evidence', () => {
  const env = {
    url: 'http://localhost:3002/',
    session: 'atb-PROJ-7',
    shots: 'atb shots PROJ-7',
    sizes: ['1400x900', '3440x1440'],
    commands: ['pnpm']
  };
  const p = testPrompt(ticket, { stage: 'testing', requirements: [] }, [], env);

  it('says the shots show the page as the steps left it, with no reload', () => {
    expect(p).toMatch(/does not reload or navigate: it shows the page as your steps left it/);
  });
  it('makes state that the app computes at one size use --here, at each size of the set', () => {
    expect(p).toMatch(/a map fit to an element, a layout measured once/);
    expect(p).toMatch(
      /for each size \(1400x900, 3440x1440\): resize the browser, do the steps at that size/
    );
    expect(p).toMatch(/--here/);
  });
  it('does not count a shot with a blank map or nothing selected', () => {
    expect(p).toMatch(
      /A shot is evidence only when it shows the state that the requirement is about/
    );
    expect(p).toMatch(/a\s+page with nothing selected is not evidence/);
  });
  it('fails a page that shows something selected that its URL does not name', () => {
    expect(p).toMatch(/The page must agree with its URL/);
    expect(p).toMatch(/still shows as\s+selected or open is a failure/);
  });
  it('counts a part that a passing test covers as checked', () => {
    expect(p).toMatch(/covered \(a passing test covers it: name the test\)/);
  });
  it('runs a set in the foreground with a long timeout', () => {
    expect(p).toMatch(/Bash timeout at 600000 ms, never in the\s+background/);
  });
  it('makes a pass need every part of the check', () => {
    expect(p).toMatch(
      /Only not-done and requirement-unclear parts keep a requirement from passing/
    );
    expect(p).toMatch(/not-done is for what you could not do, not for what you skipped/);
    expect(p).toMatch(/must fail before the fix is for Development/);
  });
});

describe('a fake API that answers the code under test', () => {
  const mock = `async page => {
  await page.route('**/api/graphql', async (route) => {
    const body = route.request().postData() || '';
    if (body.includes('ZonesByIds')) {
      await route.fulfill({ status: 200, body: JSON.stringify({ data: { zones: [{ name: 'North gate' }] } }) });
      return;
    }
    if (route.request().method() === 'POST') { await route.continue(); return; }
    await route.continue();
  });
  await page.route('**/api/sites/**', (route) => route.fulfill({ body: '[]' }));
}`;

  it('reads what the routes match on, not the data that they answer with', () => {
    expect(fakeMatchers(mock).sort()).toEqual(
      ['/api/graphql', '/api/sites/', 'POST', 'ZonesByIds'].sort()
    );
    expect(fakeMatchers(mock)).not.toContain('North gate');
  });

  it('finds the matchers that the change adds', () => {
    expect(fakesOfChange(mock, '+const Q = gql`query ZonesByIds($ids: [ID!]) {`')).toEqual([
      'ZonesByIds'
    ]);
    expect(fakesOfChange(mock, '+const label = "North gate";')).toEqual([]);
  });

  it('fails each requirement checked in the browser, with data fake, and says why', () => {
    const f: Flow = {
      ...built,
      evidence: {
        R1: { ok: true, data: 'real', shots: ['/s/R1-light.png'] },
        R2: { ok: true, data: 'none', test: 'pnpm test a.test.ts' }
      }
    };
    const out = rejectFakedChange(f, ['ZonesByIds']);
    expect(out.evidence?.R1).toMatchObject({ ok: false, data: 'fake' });
    expect(out.evidence?.R1?.found).toContain('"ZonesByIds"');
    expect(out.evidence?.R2).toEqual(f.evidence!.R2);
    expect(out.need?.kind).toBe('problem');
    expect(out.need?.detail).toMatch(/^The fake API in .playwright-cli\/mock.js answers requests/);
    expect(rejectFakedChange(f, [])).toBe(f);
  });
});
