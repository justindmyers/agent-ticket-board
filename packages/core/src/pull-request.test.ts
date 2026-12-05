import { describe, expect, it } from 'vitest';
import {
  dropPendingPr,
  madePrFlow,
  noteStalePr,
  MAX_SHOTS,
  pickShots,
  parseTitle,
  planPrFlow,
  prBody,
  prProblem,
  prTitle,
  prTitleProblem,
  prUrlOf,
  type BodyFacts
} from './pull-request';
import type { Flow } from './types';

const KEY = 'PROJ-1234';
// The commits of PROJ-1234, oldest first, and the template of the repository.
const COMMITS = [
  'feat(form): add an error class to the text input (PROJ-1234)',
  'feat(list-api): add list settings and request hooks (PROJ-1234)',
  'feat(list): add sort controls to list management (PROJ-1234)',
  'feat(list): use in-card headers for list sections (PROJ-1234)',
  'feat(list): simplify the list and the card (PROJ-1234)'
].map((title) => ({ title }));
const TEMPLATE =
  '## Description\n\n## What type of change is this?\n\n- [ ] Feature\n- [ ] Bug Fix\n- [ ] Refactor\n- [ ] CI/CD\n\n## Jira Ticket(s)\n\n## Validation Steps';

describe('parseTitle and prTitleProblem', () => {
  it('reads the parts', () => {
    expect(parseTitle(COMMITS[2]!.title)).toEqual({
      type: 'feat',
      scope: 'list',
      description: 'add sort controls to list management',
      key: KEY
    });
    expect(parseTitle('Add sort controls')).toBeNull();
  });
  it('accepts a title of the commit rule, with a long type, scope and key', () => {
    const d = 'a'.repeat(72);
    expect(prTitleProblem(`feat(list-sort-controls): ${d} (${KEY})`, KEY)).toBeNull();
  });
  it.each([
    ['Add sort controls', /must be type\(scope\)/],
    ['feat(list): add a sort (OTHER-1)', /end with the key of this ticket/],
    ['feat(list): Add a sort (PROJ-1234)', /lowercase/],
    [`feat(list): ${'a'.repeat(73)} (PROJ-1234)`, /73 characters/],
    ['feat(list): add a sort. (PROJ-1234)', /period/]
  ])('refuses %s', (title, why) => {
    expect(prTitleProblem(title, KEY)).toMatch(why);
  });
});

describe('prTitle', () => {
  const fix = [
    { title: 'chore(claude): skip test folders' },
    { title: `refactor(site-builder): extract recenter logic into useFrameSite hook (${KEY})` },
    { title: `feat(site-builder): add alwaysFit option to navigateToPoint (${KEY})` },
    { title: `fix(site-builder): restore map zoom and center on browser back (${KEY})` },
    { title: `Merge remote-tracking branch 'origin/main'` }
  ];
  it('uses the ticket summary, with the scope of the area and the type that names the change', () => {
    expect(prTitle(fix, KEY, "Browser back button doesn't restore map zoom.")).toBe(
      `fix(site-builder): browser back button doesn't restore map zoom (${KEY})`
    );
  });
  it('lowercases a first word that is an acronym and cuts a long summary at a word', () => {
    expect(prTitle(fix, KEY, 'URL bar loses state')).toBe(
      `fix(site-builder): url bar loses state (${KEY})`
    );
    const t = prTitle(fix, KEY, 'word '.repeat(30))!;
    expect(prTitleProblem(t, KEY)).toBeNull();
  });
  it('adds the key to a commit title that has none, when it is the fallback', () => {
    expect(prTitle([{ title: 'fix(map): restore zoom' }], KEY, '')).toBe(
      `fix(map): restore zoom (${KEY})`
    );
  });
  it('falls back to the commit when the summary is unusable', () => {
    expect(prTitle(fix, KEY, '"quoted"')).toBe(fix[1]!.title);
    expect(prTitle(fix, KEY, '')).toBe(fix[1]!.title);
  });
  it('is the first commit of the area with most commits, never a summary', () => {
    expect(prTitle(COMMITS, KEY)).toBe(
      'feat(list): add sort controls to list management (PROJ-1234)'
    );
  });
  it('is the only commit when there is one', () => {
    expect(prTitle([COMMITS[0]!], KEY)).toBe(COMMITS[0]!.title);
  });
  it('takes the last area when the areas tie', () => {
    expect(
      prTitle(
        COMMITS.slice(0, 3).filter((_, i) => i !== 2),
        KEY
      )
    ).toBe(COMMITS[1]!.title);
  });
  it('ignores commits of other tickets and returns null when none fit', () => {
    expect(prTitle([{ title: 'feat(a): b (OTHER-1)' }, { title: 'wip' }], KEY)).toBeNull();
  });
});

describe('prBody', () => {
  const facts = (over: Partial<BodyFacts> = {}): BodyFacts => ({
    key: KEY,
    jiraUrl: 'https://example.atlassian.net/browse/PROJ-1234',
    commits: COMMITS,
    checks: [
      { text: 'The list shows the sort order', ok: true, data: 'real' },
      { text: 'The toggle saves', ok: false, data: 'fake' }
    ],
    shots: [{ ref: './1-card.png', alt: 'The sort order' }],
    ...over
  });
  const body = prBody(TEMPLATE, facts());

  it('keeps the headings of the template, in order', () => {
    expect([...body.matchAll(/^## (.*)$/gm)].map((m) => m[1])).toEqual([
      'Description',
      'What type of change is this?',
      'Jira Ticket(s)',
      'Validation Steps'
    ]);
  });
  it('describes the change with the commits only: no planner note, no merge, no key on each line', () => {
    expect(body).not.toContain('Sort controls for the list');
    expect(
      prBody(
        TEMPLATE,
        facts({ commits: [...COMMITS, { title: "Merge remote-tracking branch 'origin/main'" }] })
      )
    ).not.toContain('Merge');
    expect(body).toContain('- feat(list): add sort controls to list management\n');
    expect(body).not.toMatch(/^- feat.*\(PROJ-1234\)$/m);
  });
  it('starts the description with the text for the reviewers, then the commits', () => {
    const b = prBody(TEMPLATE, facts({ intro: 'Lists can now be sorted by zone.' }));
    expect(b).toMatch(/## Description\n\nLists can now be sorted by zone\.\n\n- feat\(form\)/);
  });
  it('ticks the type of change that the commits have, and only that', () => {
    expect(body).toContain('- [x] Feature');
    expect(body).toContain('- [ ] Bug Fix');
    expect(body).toContain('- [ ] CI/CD');
  });
  it('links the ticket', () => {
    expect(body).toContain('[PROJ-1234](https://example.atlassian.net/browse/PROJ-1234)');
    expect(prBody(TEMPLATE, facts({ jiraUrl: null }))).toMatch(
      /## Jira Ticket\(s\)\n\nPROJ-1234\n/
    );
  });
  it('lists each requirement with its result and its data, as text only', () => {
    expect(body).toContain(
      '- [x] The list shows the sort order\n- [ ] The toggle saves (tested with mocked data)'
    );
    expect(body.match(/!\[/g)).toHaveLength(1);
  });
  it('puts the screenshots under the list, one after the other', () => {
    const two = prBody(
      TEMPLATE,
      facts({
        shots: [
          { ref: './1-list.png', alt: 'The list' },
          { ref: './2-details.png', alt: 'The details' }
        ]
      })
    );
    expect(two).toContain(
      'mocked data)\n\n![The list](./1-list.png)\n\n![The details](./2-details.png)'
    );
  });
  it('puts the sized screenshots of a view in one table, a row for each theme', () => {
    const body = prBody(
      TEMPLATE,
      facts({
        shots: [
          {
            ref: './1-a.png',
            alt: 'List (laptop, light)',
            title: 'The list',
            theme: 'light',
            size: 'laptop'
          },
          {
            ref: './2-a.png',
            alt: 'List (ultrawide, light)',
            title: 'The list',
            theme: 'light',
            size: 'ultrawide'
          },
          {
            ref: './3-a.png',
            alt: 'List (mobile, light)',
            title: 'The list',
            theme: 'light',
            size: 'mobile'
          },
          {
            ref: './4-a.png',
            alt: 'List (laptop, dark)',
            title: 'The list',
            theme: 'dark',
            size: 'laptop'
          },
          {
            ref: './5-a.png',
            alt: 'List (mobile, dark)',
            title: 'The list',
            theme: 'dark',
            size: 'mobile'
          }
        ]
      })
    );
    expect(body).toContain(
      '**The list**\n\n|  | Laptop | Ultrawide | Mobile |\n| :-: | :-------: | :-------: | :-------: |\n' +
        '| Light | ![List (laptop, light)](./1-a.png) | ![List (ultrawide, light)](./2-a.png) | ![List (mobile, light)](./3-a.png) |\n' +
        '| Dark | ![List (laptop, dark)](./4-a.png) |  | ![List (mobile, dark)](./5-a.png) |'
    );
    expect(body.match(/\*\*The list\*\*/g)).toHaveLength(1);
  });
  it('has no image lines when there are no screenshots', () => {
    expect(prBody(TEMPLATE, facts({ shots: [] }))).not.toContain('![');
  });
  it('uses a plain template when the repository has none', () => {
    expect(prBody(null, facts())).toMatch(/^## Description\n\n- feat\(form\)/);
    expect(prBody('   ', facts())).toContain('## Validation Steps');
  });
  it('leaves a heading that it does not know as it was', () => {
    const out = prBody('## Description\n\n## Screenshots\n\nPaste here.\n', facts());
    expect(out).toContain('## Screenshots\n\nPaste here.');
  });
  it('leaves the validation heading empty when no requirement ran', () => {
    const out = prBody(TEMPLATE, facts({ checks: [], shots: [] }));
    expect(out).toMatch(/## Validation Steps\n$/);
  });
});

describe('pickShots', () => {
  const six = (set: string) =>
    [
      'light-1400x900',
      'dark-1400x900',
      'light-3440x1440',
      'dark-3440x1440',
      'light-390x844',
      'dark-390x844'
    ].map((v) => `/s/${set}-${v}.png`);
  it('takes laptop, ultrawide and mobile, light and dark, for each view, however many requirements show it', () => {
    const list = six('list');
    const details = six('details');
    const picked = pickShots([
      { text: 'R1 list', shots: list },
      { text: 'R2 list again', shots: list },
      { text: 'R3 nothing', shots: [] },
      { text: 'R4 list again', shots: list },
      { text: 'R5 details', shots: details },
      { text: 'R6 both', shots: [...list, ...details] }
    ]);
    const names = (set: string) =>
      [
        ['light-1400x900', 'laptop, light'],
        ['dark-1400x900', 'laptop, dark'],
        ['light-3440x1440', 'ultrawide, light'],
        ['dark-3440x1440', 'ultrawide, dark'],
        ['light-390x844', 'mobile, light'],
        ['dark-390x844', 'mobile, dark']
      ].map(([f, l]) => ({
        path: `/s/${set}-${f}.png`,
        alt: `${set === 'list' ? 'R1 list' : 'R5 details'} (${l})`,
        title: set === 'list' ? 'R1 list' : 'R5 details',
        theme: l.split(', ')[1]!,
        size: l.split(', ')[0]!
      }));
    expect(picked).toEqual([...names('list'), ...names('details')]);
  });
  it('takes no more views than the limit', () => {
    const sets = Array.from({ length: 11 }, (_, i) => ({ text: `R${i}`, shots: [`/s/${i}.png`] }));
    expect(pickShots(sets)).toHaveLength(MAX_SHOTS);
    expect(pickShots(sets, 3).map((s) => s.path)).toEqual(['/s/0.png', '/s/1.png', '/s/2.png']);
    const three = Array.from({ length: 9 }, (_, i) => ({ text: `R${i}`, shots: six(`v${i}`) }));
    expect(pickShots(three)).toHaveLength(MAX_SHOTS * 6);
  });
  it('shortens a long requirement for the alt text', () => {
    expect(pickShots([{ text: 'x'.repeat(300), shots: ['/s/a.png'] }])[0]!.alt).toHaveLength(100);
    expect(pickShots([{ text: 'x'.repeat(300), shots: six('a') }])[0]!.alt).toHaveLength(100);
  });
});

describe('prProblem', () => {
  const pushed = (over: Partial<Flow['push']> = {}): Flow => ({
    stage: 'ship',
    push: {
      branch: 'feature/X',
      head: 'h1',
      commits: [],
      command: 'c',
      dryRun: '',
      at: 'n',
      pushedAt: 'p',
      ...over
    }
  });
  const here = { branch: 'feature/X', head: 'h1', base: 'main' };
  it('is clear when the branch is pushed and unchanged', () => {
    expect(prProblem(pushed(), here, false)).toBeNull();
  });
  it('wants the push first', () => {
    expect(prProblem(pushed({ pushedAt: undefined }), here, false)).toMatch(
      /Push the branch first/
    );
    expect(prProblem({ stage: 'ship' }, here, false)).toMatch(/Push the branch first/);
  });
  it('refuses a branch that moved after the push', () => {
    expect(prProblem(pushed(), { ...here, head: 'h2' }, false)).toMatch(/changed after the push/);
  });
  it('refuses the base branch, another branch and a second pull request', () => {
    expect(prProblem(pushed(), { ...here, branch: 'main' }, false)).toMatch(/not on the branch/);
    expect(prProblem(pushed(), { ...here, branch: 'other' }, false)).toMatch(/but the push was/);
    expect(prProblem(pushed(), here, true)).toMatch(/pull request already/);
  });
});

describe('the record', () => {
  const plan = {
    title: COMMITS[2]!.title,
    body: 'b',
    base: 'main',
    head: 'feature/X',
    attach: [{ path: '/s/1.png', name: '1-card.png', alt: 'one' }],
    commits: 5
  };
  it('offers to create the draft, and to show it again', () => {
    const f = planPrFlow({ stage: 'ship' }, plan, 'n');
    expect(f.prPlan?.at).toBe('n');
    expect(f.need?.ask).toBe('Ready to create a draft pull request from feature/X into main.');
    expect(f.need?.detail).toContain('1 screenshot go with it.');
    expect(f.need?.actions.map((a) => a.id)).toEqual(['createPr', 'showPr', 'openWorktree']);
  });
  it('records the address and a warning after the draft is made', () => {
    const f = madePrFlow(
      planPrFlow({ stage: 'ship' }, plan, 'n'),
      'https://github.com/o/r/pull/7',
      'm',
      'one screenshot did not upload'
    );
    expect(f.prPlan).toMatchObject({ createdAt: 'm', url: 'https://github.com/o/r/pull/7' });
    expect(f.need?.detail).toBe('one screenshot did not upload');
    expect(f.need?.actions.map((a) => a.id)).toEqual(['openWorktree']);
  });
  it('offers to update an open pull request, and records the update', () => {
    const open = madePrFlow(
      planPrFlow({ stage: 'ship' }, plan, 'n'),
      'https://github.com/o/r/pull/7',
      'm'
    );
    const f = planPrFlow(
      open,
      { ...plan, update: true, url: 'https://github.com/o/r/pull/7' },
      'later'
    );
    expect(f.need?.ask).toBe(
      'Ready to update the draft pull request https://github.com/o/r/pull/7.'
    );
    expect(f.need?.actions.map((a) => [a.id, a.label])).toEqual([
      ['createPr', 'Update the pull request'],
      ['showPr', 'Build the preview again'],
      ['openWorktree', 'Open worktree']
    ]);
    const done = madePrFlow(f, 'https://github.com/o/r/pull/7', 'then');
    expect(done.prPlan).toMatchObject({ updatedAt: 'then', url: 'https://github.com/o/r/pull/7' });
    expect(done.prPlan?.update).toBeUndefined();
    expect(done.need?.ask).toBe('The pull request is updated: https://github.com/o/r/pull/7');
  });
  it('reads the address from the output of gh', () => {
    expect(prUrlOf('Creating draft pull request\nhttps://github.com/o/r/pull/12\n')).toBe(
      'https://github.com/o/r/pull/12'
    );
    expect(prUrlOf('nothing')).toBeNull();
  });
});

describe('screenshots that are older than the code', () => {
  const base = {
    title: 'feat(x): add it (PROJ-1)',
    body: 'b',
    base: 'main',
    head: 'feature/X',
    commits: 1
  };
  const shot = { path: '/s/a.png', name: '1-a.png', alt: 'a' };
  it('offers to test again first, and says that the update has no screenshots', () => {
    const f = planPrFlow(
      { stage: 'ship' },
      { ...base, attach: [], stale: true, update: true, url: 'https://github.com/o/r/pull/7' },
      'n'
    );
    expect(f.need?.actions.map((a) => [a.id, a.label])).toEqual([
      ['startTesting', 'Test again for new screenshots'],
      ['createPr', 'Update without screenshots'],
      ['showPr', 'Build the preview again'],
      ['openWorktree', 'Open worktree']
    ]);
    expect(f.need?.detail).toContain('No screenshots go with it: they are older than the code.');
  });
  it('words the creation the same way', () => {
    const f = planPrFlow({ stage: 'ship' }, { ...base, attach: [], stale: true }, 'n');
    expect(f.need?.actions.map((a) => a.label)).toEqual([
      'Test again for new screenshots',
      'Create without screenshots',
      'Build the preview again',
      'Open worktree'
    ]);
  });
  it('still offers to test again when some screenshots are current, and keeps the normal label', () => {
    const f = planPrFlow({ stage: 'ship' }, { ...base, attach: [shot], stale: true }, 'n');
    expect(f.need?.actions.map((a) => a.label).slice(0, 2)).toEqual([
      'Test again for new screenshots',
      'Create the draft pull request'
    ]);
  });
  it('offers nothing extra when no screenshot is old', () => {
    const f = planPrFlow({ stage: 'ship' }, { ...base, attach: [shot] }, 'n');
    expect(f.need?.actions.some((a) => a.id === 'startTesting')).toBe(false);
  });
});

describe('a pull request without current screenshots', () => {
  const URL = 'https://github.com/o/r/pull/7';
  const plan = {
    title: 'feat(x): add it (PROJ-1)',
    body: 'b',
    base: 'main',
    head: 'feature/X',
    attach: [],
    commits: 1,
    stale: true,
    fingerprint: 'one'
  };
  const made = () => madePrFlow(planPrFlow({ stage: 'ship' }, plan, 'n'), URL, 'm');
  it('leads to Testing after the pull request is made', () => {
    const f = made();
    expect(f.need?.actions.map((a) => a.id)).toEqual(['startTesting', 'openWorktree']);
    expect(f.need?.detail).toMatch(/no current screenshots/);
  });
  it('has no such button when the screenshots are current', () => {
    const f = madePrFlow(planPrFlow({ stage: 'ship' }, { ...plan, stale: false }, 'n'), URL, 'm');
    expect(f.need?.actions.map((a) => a.id)).toEqual(['openWorktree']);
  });
  it('notes it on a record that does not have it, and only once', () => {
    const f = made();
    const plain = {
      ...f,
      prPlan: { ...f.prPlan!, stale: undefined },
      need: { kind: 'decision' as const, ask: `The pull request is updated: ${URL}`, actions: [] }
    };
    const noted = noteStalePr(plain, true)!;
    expect(noted.prPlan?.stale).toBe(true);
    expect(noted.need?.actions[0]?.id).toBe('startTesting');
    expect(noteStalePr(noted, true)).toBeNull();
  });
  it('puts the banner back when a run that was stopped took it away', () => {
    const f = made();
    const gone = { ...f, need: undefined };
    const back = noteStalePr(gone, true)!;
    expect(back.need?.actions.map((a) => a.id)).toEqual(['startTesting', 'openWorktree']);
    // Nothing to do when the banner is there already.
    expect(noteStalePr(f, true)).toBeNull();
  });
  it('leaves a problem on top', () => {
    const f = made();
    const problem = {
      ...f,
      prPlan: { ...f.prPlan!, stale: undefined },
      need: {
        kind: 'problem' as const,
        ask: 'A check fails.',
        actions: [{ id: 'startGate', label: 'Fix' }]
      }
    };
    const noted = noteStalePr(problem, true)!;
    expect(noted.prPlan?.stale).toBe(true);
    expect(noted.need?.ask).toBe('A check fails.');
  });
  it('takes the way to Testing away when the screenshots are current', () => {
    const f = noteStalePr(made(), false)!;
    expect(f.prPlan?.stale).toBeUndefined();
    expect(f.need).toBeUndefined();
  });
});

describe('updates that the board builds by itself', () => {
  const URL = 'https://github.com/o/r/pull/7';
  const plan = {
    title: 'feat(x): add it (PROJ-1)',
    body: 'b',
    base: 'main',
    head: 'feature/X',
    attach: [],
    commits: 1
  };
  const open = () =>
    madePrFlow(planPrFlow({ stage: 'ship' }, { ...plan, fingerprint: 'one' }, 'n'), URL, 'm');
  it('remembers what GitHub got last', () => {
    expect(open().prPlan).toMatchObject({ sent: 'one', createdAt: 'm' });
  });
  it('shows the update when nothing else is on the ticket, and when only a note about the pull request is', () => {
    const upd = { ...plan, update: true, url: URL };
    expect(planPrFlow(open(), upd, 'x', true).need?.actions[0]?.id).toBe('createPr');
    const noted = {
      ...open(),
      need: {
        kind: 'decision' as const,
        ask: 'Pushed.',
        actions: [{ id: 'showPr', label: 'Show' }]
      }
    };
    expect(planPrFlow(noted, upd, 'x', true).need?.actions[0]?.id).toBe('createPr');
  });
  it('keeps a problem or a question on top, and still saves the update', () => {
    const problem = {
      ...open(),
      need: {
        kind: 'problem' as const,
        ask: 'A check fails.',
        actions: [{ id: 'startGate', label: 'Fix' }]
      }
    };
    const f = planPrFlow(problem, { ...plan, update: true, url: URL }, 'x', true);
    expect(f.need?.ask).toBe('A check fails.');
    expect(f.prPlan?.update).toBe(true);
  });
  it('drops an update that matches GitHub now, and its banner, but keeps another note', () => {
    const waiting = planPrFlow(open(), { ...plan, update: true, url: URL }, 'x');
    const f = dropPendingPr(waiting);
    expect(f.prPlan?.update).toBeUndefined();
    expect(f.need).toBeUndefined();
    const other = {
      ...waiting,
      need: {
        kind: 'problem' as const,
        ask: 'A check fails.',
        actions: [{ id: 'startGate', label: 'Fix' }]
      }
    };
    expect(dropPendingPr(other).need?.ask).toBe('A check fails.');
  });
});
