import { SHOT_FILE, shotSet } from './look';
import { REUSE_RULES } from './reuse';
import { z } from 'zod';
import { loadFlow, saveFlow } from './agents';
import { audit } from './audit';
import { runActive } from './look';
import { testDataSection } from './planning';
import { CONFIG } from './config';
import { standingWrites } from './writes';
import type { WriteRun, Evidence, Flow, Need, Ticket } from './types';

// The Testing stage: the agent checks each requirement in the live app or with its test, views its own
// screenshots, fixes what looks wrong and shoots again. The developer sees only evidence that passes.

const TestSchema = z.object({
  requirements: z.array(
    z.object({
      id: z.string().describe('The requirement id, R1, R2, ...'),
      ok: z.boolean().describe('True only when the evidence shows the requirement working'),
      test: z.string().describe('The test command that passed for it, or empty'),
      shots: z
        .array(z.string())
        .describe('The names that you gave the screenshot command for it (like R2-list), or empty'),
      seen: z
        .string()
        .describe('What the screenshots show, compared with the requirement; empty without shots'),
      record: z
        .string()
        .describe(
          'The organization and the record that the evidence used (names and ids), and what you saw in the app that shows it has the data that the requirement needs. Empty when a test alone proves it'
        ),
      unchecked: z
        .array(
          z.object({
            part: z
              .string()
              .describe('The part of the check: a step, a size, a data state, Forward'),
            why: z
              .enum(['covered', 'not-done', 'requirement-unclear'])
              .describe(
                'covered: a passing test covers it (name the test in `by`), so it counts as checked. not-done: neither the browser nor a test covered it. requirement-unclear: the requirement asks for something that the ticket does not, and the app does what the ticket asks (say what the app does in `by`)'
              ),
            by: z
              .string()
              .describe('The passing test, or what the app does instead. Empty for not-done')
          })
        )
        .describe(
          'Each part of the check that you did not see in the browser, with why. Empty when you saw all of it'
        ),

      data: z
        .enum(['real', 'fake', 'none'])
        .describe(
          'real: the evidence used data of the real backend only. fake: any faked API answer (mock.js) took part, also for one state or one write. none: a test alone proves it and the app showed no data'
        ),
      expected: z
        .string()
        .describe('When not ok: what should be true, in one plain sentence. Empty when ok'),
      found: z
        .string()
        .describe(
          'When not ok: what you found instead, in one plain sentence that names the case (the edge, the state, the page). Empty when ok'
        ),
      note: z.string().describe('When not ok: what you tried, and what a fix could be')
    })
  ),
  writes: z
    .array(
      z.object({
        method: z.string(),
        path: z.string().describe('The approved path, as in the list of approved writes'),
        made: z.boolean().describe('True only when the request reached the real backend'),
        result: z
          .string()
          .describe(
            'When made: the status and one line of the answer. When not made: why, for example that no real record exists'
          )
      })
    )
    .describe('One entry for each approved write. Empty when none are approved'),
  fixes: z.array(z.string()).describe('The code changes you made while testing, one line each'),
  summary: z.string().describe('Two or three sentences for the developer')
});

export type TestResult = z.infer<typeof TestSchema>;

/** The JSON schema of the test answer. The SDK makes the agent answer in this shape. */
export const TEST_SCHEMA = z.toJSONSchema(TestSchema, { target: 'draft-7' }) as unknown as Record<
  string,
  unknown
> & {
  properties: { requirements: { items?: { required?: string[] } } };
};

export function parseTest(output: unknown): TestResult {
  const r = TestSchema.safeParse(output);
  if (!r.success) {
    throw new Error(
      `The agent's test result has an unexpected shape. ${z.prettifyError(r.error).slice(0, 300)}`
    );
  }
  return r.data;
}

/**
 * A ticket in Ship that was tested before can take its screenshots again. It stays in Ship: the review
 * and the checks stand, and only the evidence is replaced. The new screenshots go to the pull request.
 */
export function retakesShots(f: Flow | null): boolean {
  return (
    f?.stage === 'ship' &&
    !!f.worktree &&
    !!f.requirements?.length &&
    Object.keys(f.evidence ?? {}).length > 0
  );
}

/** Why Testing cannot start for this record, or null. */
export function canTest(f: Flow | null): string | null {
  if (!f || (f.stage !== 'testing' && !retakesShots(f))) {
    return 'Testing starts after Development moves the ticket to Testing.';
  }
  if (!f.worktree) {
    return 'The ticket has no worktree. Run Development first.';
  }
  if (!f.requirements?.length) {
    return 'The plan has no requirements to test.';
  }
  return null;
}

/**
 * The prompt of a retake: the screenshots again for a ticket in Ship. The code is final. The plan can
 * differ from it, because the developer changed the code on purpose after the plan was made. The
 * agent changes no file. It still judges every screenshot against its requirement: a failure that it
 * sees is reported, and the board never turns it into a pass.
 */
export function retakePrompt(
  t: Ticket,
  f: Flow,
  env: Pick<TestEnv, 'url' | 'session' | 'shots' | 'commands' | 'mocked'>
) {
  // Only the requirements that had screenshots, with the sets that they had.
  const sets = (f.requirements ?? []).flatMap((r) => {
    const names = [...new Set((f.evidence?.[r.id]?.shots ?? []).map(shotSet))];
    return names.length ? [{ r, names }] : [];
  });
  return [
    `You retake the screenshots of the ticket ${t.key}: ${t.summary}`,
    'The code in this worktree is final. The developer changed it on purpose after the plan was made.',
    'The plan below can differ from the code. That is not a failure, and it is not yours to fix.',
    '',
    '# Rules',
    '- Do not change any file of the repository. Do not fix, format or refactor anything. You have no Edit tool.',
    '- The only file that you may write is .playwright-cli/mock.js, for fake API answers in this browser.',
    '- Take the screenshots again, of the code as it is now. Judge every screenshot against its requirement. Never report a pass for a screenshot that shows a failure.',
    '',
    '# Screenshot sets to take again',
    'Use the same names. Show the same part of the page as before.',
    ...sets.map(
      ({ r, names }) =>
        `- ${r.id}: ${r.text}.${r.data ? ` Data: ${r.data}.` : ''} Sets: ${names.join(', ')}`
    ),
    ...testDataSection(),
    '',
    '# How to take them',
    `- The app of this worktree runs at ${env.url}. A browser is open and logged in.`,
    `- Drive it with \`pnpm exec playwright-cli -s=${env.session} <command>\` (goto, snapshot, click, fill, resize, eval).`,
    `- Take a set with \`${env.shots} <name>\`. It takes light and dark at desktop, wide and phone size, and prints the paths.`,
    '  Add --focus="<heading text or CSS selector>" for the part of the page that the requirement is about.',
    '  The shots show the viewport, not the whole page: without --focus a phone shot shows only the top.',
    ...shotRules(env),
    '- View every screenshot with Read. When a size does not show that part of the page, take the set again with a better target.',
    '  Try at most 3 times for each set.',
    '- A 502 or a connection error from the app usually means the network or the dev backend blinked.',
    '  Wait a few seconds, reload and try again, up to 3 times.',
    ...(env.mocked
      ? [
          '- A fake API from earlier test runs is loaded already, from .playwright-cli/mock.js. Read the file before',
          '  you test. Remove each route that the rules for fake answers forbid, then load the file again with run-code. Keep the',
          '  other routes. When a state is missing, add it to that file, then load the file again with run-code.',
          '  A requirement whose page uses a route of that file has data fake, never real.'
        ]
      : []),
    ...FAKE_LIMITS,
    `- Shell commands that you may run, one for each call: ${env.commands.join('; ')}. Anything else is refused.`,
    '',
    '# Your answer',
    'For each requirement above, give its id, the names of the sets that you took in `shots`, and `data` real.',
    'Write in `seen` what the screenshots show, compared with the requirement. A requirement with an empty `seen` does not pass.',
    'Set ok to true only when you viewed the screenshots and they show the requirement working. Otherwise set ok to false',
    'and fill `expected` and `found`, each one plain sentence. Leave the other fields empty.',
    'The board keeps the earlier results, except that a failure that you report replaces a pass.'
  ].join('\n');
}

/**
 * A retake replaces the screenshots of the requirements that had some. Every other result stays. The
 * agent's judgment can only lower a result: a pass needs a `seen` text, and a failure that the agent
 * reports is recorded and raised as a problem. A retake never turns a failure into a pass.
 */
export function applyRetake(
  f: Flow,
  r: TestResult,
  shotFiles: { files: string[]; sizes: string[] } | null = null
): Flow {
  const evidence = { ...f.evidence };
  const failed: string[] = [];
  for (const x of r.requirements) {
    const before = evidence[x.id];
    if (!before) {
      continue;
    }
    const judged = x.ok && !!x.seen.trim();
    if (!x.shots.length && judged) {
      continue;
    }
    const shots = x.shots.length
      ? shotFiles
        ? expandShots(x.shots, shotFiles.files, shotFiles.sizes)
        : x.shots
      : before.shots;
    if (judged) {
      evidence[x.id] = { ...before, ...(shots ? { shots } : {}), seen: x.seen };
      continue;
    }
    const { gap: _g, ...rest } = before;
    void _g;
    failed.push(x.id);
    evidence[x.id] = {
      ...rest,
      ok: false,
      ...(shots ? { shots } : {}),
      ...(x.seen.trim() ? { seen: x.seen } : {}),
      expected: x.expected || before.expected || '',
      found:
        x.found ||
        (x.ok
          ? 'The retake did not say what the screenshots show, so it cannot count as a pass.'
          : before.found || 'The retake reported a failure and gave no reason.'),
      ...(x.note ? { note: x.note } : {})
    };
  }
  return { ...f, evidence, ...(failed.length ? { need: testNeed(f, evidence) } : {}) };
}

/**
 * How a screenshot proves something: the set shows the page as the steps left it, and the state that the
 * requirement names must be on screen. A resize after the steps does not run the app's sizing again.
 */
/** The session writes of the config: the tester may make them, and does not report them. */
function sessionWriteLines(lines: string[] = CONFIG.app.sessionWrites) {
  const w = standingWrites(lines);
  return w.length
    ? [
        'These writes change the session, not the data, and are allowed in every test run (for example switching',
        'the organization in the app). Use them as the app does. Do not report them in `writes`:',
        ...w.map((x) => `- ${x.method} ${x.path}`)
      ]
    : [];
}

/** What a fake answer may stand in for. A fake that hides the code under test is not evidence. */
export const FAKE_LIMITS = [
  '- Rules for fake answers. A fake answer stands in only for a data state that the account does not have.',
  '  Never fake a request that the changed code makes, or that the requirement is about: those answers are',
  '  the result of the test. When such a request fails, is refused, or is empty where the real record has data,',
  '  that is a finding. Do not work around it: first look for a setup cause (the organization, the login or the',
  '  credentials that the app uses) and fix that. If it stays, set ok to false and write in `found` what the request answered.',
  '  Never fake an answer to make a requirement pass.'
];

const RECORD_RULES = [
  '- The page must agree with its URL. After every navigation (a click that changes the URL, Back, Forward, a',
  '  reload), compare what the screen shows as selected, open or highlighted (in lists, trees, panels, popovers',
  '  and on the map) with what the URL names. Something that the URL does not name and that still shows as',
  '  selected or open is a failure, also when the rest of the requirement works. Write the URL in `seen`.',
  '- Screenshots that you take yourself (playwright-cli screenshot) are for you to look at. The board cannot attach',
  '  them and they are not evidence: every requirement with a click path needs at least one set from the shots command.',
  '- Choose the organization and the record of each click path from the Data of its requirement and the test data',
  '  notes. The browser opens on the organization and the page that the last run used: do not test there unless it',
  '  fits. Switch the organization in the app when a note names another one. Before you collect evidence,',
  '  check in the app that the record has that data (for example that the facility has a location on the map).',
  '  A record without it cannot show the change. Try another one. When the account has none, fake the data in',
  '  .playwright-cli/mock.js (data fake), or set ok to false and say in `found` what data is missing.',
  '  Write the organization, the record and what you checked in `record`.'
];

function shotRules(env: TestEnv) {
  const sizes = env.sizes?.length ? env.sizes.join(', ') : 'each size of the set';
  return [
    '  `shots` does not reload or navigate: it shows the page as your steps left it. Do the steps first, then',
    '  take the set. It exits with 2 and says why when a shot has the wrong size or the page moved. A small file',
    '  is only a warning: view the shot, a pale map is fine.',
    '  A set can take a few minutes: run it in the foreground with the Bash timeout at 600000 ms, never in the',
    '  background. Only one set runs at a time.',
    '  It resizes the page after your steps. The app does not run again what it computed at the size of the step',
    '  (a map fit to an element, a layout measured once), so a resized shot shows the result of the old size.',
    `  For such a requirement, for each size (${sizes}): resize the browser, do the steps at that size, then`,
    '  take the set with --here, which shoots only the current size.',
    '- A shot of another action is not evidence. Do the action that the requirement names (Back, Forward, a click,',
    '  a reload) in the browser, then take the set. A requirement about Back needs a shot taken after Back.',
    '- When the requirement is about where something is on screen (centered, in view, framed, zoom), judge it from',
    '  the shot: the whole element is inside the visible map area, and its center is near the center of that area.',
    '  An element that is cut off, off-center or larger than the view fails, also when it is selected and open.',
    '- A shot is evidence only when it shows the state that the requirement is about: the element open and',
    '  selected, the map showing that element, the data loaded. A blank or half-loaded map, a loading state or a',
    '  page with nothing selected is not evidence: wait, or do the steps again, and take the set again.'
  ];
}

/** Where the agent tests: the app's address, the browser session and the commands it may run. */
export type TestEnv = {
  url: string;
  session: string;
  shots: string;
  /** The sizes of a screenshot set, like 1400x900. */
  sizes?: string[];
  commands: string[];
  /** The dev-server output of this run. */
  appLog?: string;
  /** True when the fake API of earlier test runs is loaded already. */
  mocked?: boolean;
  /** The labels of the env profiles, and the command that starts the app again with one. */
  profiles?: string[];
  profileCommand?: string;
};

/** How the agent changes the app's env profile, for example to the credentials of another organization. */
export function profileLines(env: Pick<TestEnv, 'profiles' | 'profileCommand'>) {
  if (!env.profiles?.length || !env.profileCommand) {
    return [];
  }
  return [
    '- The app reads some credentials from an env profile, and each profile belongs to one organization or',
    '  account. When you change to the organization of a check, also start the app again with its profile:',
    `  \`${env.profileCommand} "<label>"\`. It restarts the app at the same URL and keeps the login. Then reload the page.`,
    `  Profiles: ${env.profiles.map((p) => `"${p}"`).join(', ')}.`,
    '- Data of another organization, or an empty or refused answer where the real record has data, means that the',
    '  profile does not match the organization. That is setup, not a defect: change the profile and check again.',
    '  Never report it as a failure, and never propose to change how the app sends credentials. When no profile',
    '  matches the organization, list the part as not-done in `unchecked`, and say which profile is missing.'
  ];
}

export { sessionWriteLines };

export function testPrompt(t: Ticket, f: Flow, boardComments: string[], env: TestEnv) {
  const left = (f.steps ?? []).filter((s) => s.state !== 'done');
  return [
    `You test the ticket ${t.key}: ${t.summary}`,
    'The code is built in this worktree. Check every requirement and collect evidence for it.',
    '',
    '# Requirements',
    ...(f.requirements ?? []).map(
      (r) => `- ${r.id}: ${r.text}. Check: ${r.check}${r.data ? ` Data: ${r.data}` : ''}`
    ),
    ...testDataSection(),
    '',
    '# Writes to the backend',
    ...(f.writes?.length
      ? [
          'The developer approved these writes by moving the ticket to Testing. Make only these, and only for their requirement.',
          ...f.writes.map((w) => `- ${w.method} ${w.path}: ${w.why}`)
        ]
      : ['No writes to the backend are approved. Fake every write in .playwright-cli/mock.js.']),
    ...sessionWriteLines(),
    'Report each approved write in `writes`: made = true only when the request reached the real backend, with the',
    'status in `result`. When you cannot make it for real (for example no real record exists to write to), set made',
    'to false and say why. Never count a faked answer as made.',
    'Any other write gets 403 "not approved" from the test browser. Do not work around it: set ok to false for the',
    'requirement, and name the method and path in `note`, so the developer can add it with a comment.',
    ...(f.assumptions?.length
      ? [
          '',
          '# Assumptions to check',
          'The plan relied on these. Check each with real data, or show that the code makes it impossible. When one',
          'does not hold, set ok to false for the requirements that it affects, and say why in `note`.',
          ...f.assumptions.map((a) => `- ${a}`)
        ]
      : []),
    ...(left.length
      ? [
          '',
          '# Steps that Development left for Testing',
          ...left.map(
            (s) => `- Step ${s.n} (${s.text}) was left for Testing${s.note ? `: ${s.note}` : '.'}`
          )
        ]
      : []),
    ...uncheckedSection(f),
    ...(boardComments.length
      ? ['', '# Comments from the developer', ...boardComments.map((c) => `- ${c}`)]
      : []),
    '',
    '# How to test',
    `- The app of this worktree runs at ${env.url}. A browser is open and logged in.`,
    `- Drive it with \`pnpm exec playwright-cli -s=${env.session} <command>\` (goto, snapshot, click, fill, resize, eval).`,
    `- Take the screenshots of a requirement with \`${env.shots} <name>\`, where <name>`,
    '  starts with the requirement id (R2-sorted). It takes light and dark at desktop, wide and phone size, and prints the paths.',
    '  In `shots`, give the names only. The board attaches every file of each set.',
    '  Add --focus="<heading text or CSS selector>" for the part of the page that the requirement is about.',
    '  The shots show the viewport, not the whole page: without --focus a phone shot shows only the top.',
    '  When you view the shots, check that each size shows that part. If not, take the set again with a better target.',
    ...shotRules(env),
    ...profileLines(env),
    '- A requirement that a test proves needs the test only: run it and give the command.',
    ...RECORD_RULES,
    '- A 502 or a connection error from the app usually means the network or the dev backend blinked.',
    '  Wait a few seconds, reload and try again, up to 3 times, before you report the backend as broken.',
    ...(env.mocked
      ? [
          '- A fake API from earlier test runs is loaded already, from .playwright-cli/mock.js. Read the file before',
          '  you test. Remove each route that the rules for fake answers forbid, then load the file again with run-code. Keep the',
          '  other routes. When a state is missing, add it to that file, then load the file again with run-code.',
          '  A requirement whose page uses a route of that file has data fake, never real.'
        ]
      : []),
    ...FAKE_LIMITS,
    '- When the account has no data for a state, fake the API answers in this browser only: write a',
    `  route file with the Write tool to .playwright-cli/mock.js, then run \`pnpm exec playwright-cli -s=${env.session} run-code --filename .playwright-cli/mock.js\`.`,
    '  Do not put data in shell variables or heredocs: those commands are refused. Set `data` to fake for every requirement',
    '  that a faked answer took part in, and say in `seen` which data was faked. Use real data first, where the account has it.',
    '- run-code files run in a sandbox: no require, import, URL, setTimeout or globalThis. Keep state in',
    '  variables inside the function, and read URL paths with a regex. Every route handler must call',
    '  fulfill or continue, also after an error: a handler that throws leaves the page loading.',
    '- Use Storybook only for a new shared component or a large new component. Features use the live app.',
    '- When you fix code or tests:',
    ...REUSE_RULES,
    '- View every screenshot with Read. Write in `seen` what it shows. If it does not show the requirement working,',
    '  or it looks wrong (overlap, cut-off text, a blank or loading page), fix the code and take the shots again.',
    '  Try at most 3 times for each requirement. Then set ok to false and fill three fields:',
    '  `expected` (what should be true, one plain sentence), `found` (what you found instead, one plain sentence that',
    '  names the case: the edge, the state, the page) and `note` (what you tried, and what a fix could be).',
    '  Write `expected` and `found` for a developer who has not read the code: no function or file names.',
    '- When the app does something other than the requirement or the plan says, the requirement fails, also when',
    '  it looks harmless: set ok to false, `expected` to what the plan says and `found` to what the app does.',
    '  Never report a difference only in `note` or in the summary.',
    '- ok is true only when every part of the check was done: each step, size, data state and direction that it',
    '  names, in the browser or by a test that covers it. List each part that you did not see in the browser in',
    '  `unchecked`, with why: covered (a passing test covers it: name the test), not-done, or requirement-unclear',
    '  (the requirement asks for more than the ticket, and the app does what the ticket asks: say what it does).',
    '  Do the browser part when the data has it: not-done is for what you could not do, not for what you skipped.',
    '  Keys, sizes, clicks and hovers are always possible: never list them as not-done. Do them.',
    '  Only not-done and requirement-unclear parts keep a requirement from passing. The developer decides on them.',
    '  A check that says a test must fail before the fix is for Development, which wrote the test first: do not',
    '  revert the fix to see it, and do not list it.',
    `- Shell commands that you may run, one for each call: ${env.commands.join('; ')}. Anything else is refused.`,
    '- Check every data state that a check lists: with real data where it exists, else in .playwright-cli/mock.js.',
    '  Name the state in the shot name (R2-empty, R2-many).',
    '- For each new or changed control (link, button, tooltip, hover state, menu), use it with real input: click,',
    '  hover, press Tab, Enter and Escape. element.focus() does not show :focus-visible. Text that tells the user to',
    '  do something must be the control that does it. Write in `seen` what each one did.',
    '- At phone size, also eval document.documentElement.scrollWidth <= innerWidth, and check that dialog footers',
    '  and bottom content are visible and that tap targets are at least 24 px.',
    '- If you resize the browser yourself, read outerWidth and outerHeight first, and restore it to',
    '  outerWidth × (outerHeight − 87) when you are done.',
    '- Wrap the body of every page.on listener in try/catch: a throw closes the browser.',
    '- After any fix, take again every set whose page the fix can change, not only the set of the fixed requirement.',
    `- After your last code change, hard-reload each page that the change touches, then run \`pnpm exec playwright-cli -s=${env.session} console\`.`,
    `  Any error is a failure: fix it or set ok to false.${env.appLog ? ` Also search ${env.appLog} for SyntaxError and "Failed to reload".` : ''}`,
    '- Do not commit or push. Do not close the browser or stop the app: the board does that.',
    '- Keep scratch files in .playwright-cli/. Never print tokens or secrets.'
  ].join('\n');
}

/** The record after a test run: the evidence for each requirement, and what the developer does next. */
export function applyTest(
  f: Flow,
  r: TestResult,
  shotFiles: { files: string[]; sizes: string[] } | null = null
): Flow {
  const evidence: Record<string, Evidence> = {};
  for (const x of r.requirements) {
    // A pass with parts of its check left out is not a pass.
    // A part that a passing test covers is checked. The rest are gaps for the developer to decide on.
    const covered = x.unchecked.filter((u) => u.why === 'covered' && u.by.trim());
    const unchecked = x.unchecked
      .filter((u) => u.part.trim() && !covered.includes(u))
      .map((u) =>
        u.why === 'requirement-unclear'
          ? `${u.part} (the requirement asks for more than the ticket; the app: ${u.by.trim() || 'not said'})`
          : u.part
      );
    // Shots of a record that no one checked can show nothing: the tester must name it.
    const noRecord = x.shots.length > 0 && !x.record.trim();
    const ok = x.ok && !unchecked.length && !noRecord;
    const found = !x.ok
      ? x.found
      : unchecked.length
        ? `Not checked: ${unchecked.join('; ')}.`
        : noRecord
          ? 'The evidence does not name the record that it used, or show that the record has the data that the requirement needs.'
          : x.found;
    evidence[x.id] = {
      ok,
      data: x.data,
      ...(x.test ? { test: x.test } : {}),
      ...(x.shots.length
        ? { shots: shotFiles ? expandShots(x.shots, shotFiles.files, shotFiles.sizes) : x.shots }
        : {}),
      ...(x.seen || covered.length
        ? {
            seen: [
              x.seen,
              covered.length &&
                `Covered by tests: ${covered.map((u) => `${u.part} (${u.by.trim()})`).join('; ')}.`
            ]
              .filter(Boolean)
              .join(' ')
          }
        : {}),
      ...(x.record.trim() ? { record: x.record.trim() } : {}),
      ...(x.ok && !ok ? { gap: true } : {}),
      ...(!ok && x.expected ? { expected: x.expected } : {}),
      ...(!ok && found ? { found } : {}),
      ...(x.note && !ok ? { note: x.note } : {})
    };
  }
  const writeRuns = r.writes.map((w) => ({
    method: w.method,
    path: w.path,
    made: w.made,
    result: w.result
  }));
  return {
    ...f,
    evidence,
    writeRuns,
    review: r.summary,
    need: withDataNote(testNeed(f, evidence), evidence, f, writeRuns)
  };
}

/** The text that the routes of a fake API file match requests on: route globs and compared strings. */
export function fakeMatchers(mock: string): string[] {
  const out = new Set<string>();
  const add = (t: string) => {
    const v = t.replace(/\*+/g, '').trim();
    if (v.replace(/[^A-Za-z0-9]/g, '').length >= 4) {
      out.add(v);
    }
  };
  for (const m of mock.matchAll(/\broute\(\s*(['"`])([^'"`]+)\1/g)) {
    m[2]!.split('**').forEach(add);
  }
  for (const m of mock.matchAll(
    /(?:\.(?:includes|startsWith|endsWith|match|test)\(|[!=]==?)\s*(['"`])([^'"`]+)\1/g
  )) {
    add(m[2]!);
  }
  return [...out];
}

/** The matchers of a fake API that also occur in the lines that the change adds: the fake answers the code under test. */
export function fakesOfChange(mock: string, added: string): string[] {
  return fakeMatchers(mock).filter((m) => added.includes(m));
}

/**
 * A fake API that answers a request of the changed code hides the result of the test. Every requirement that was
 * checked in the browser fails, with data fake, whatever the agent reported.
 */
export function rejectFakedChange(f: Flow, hits: string[]): Flow {
  if (!hits.length) {
    return f;
  }
  const names = hits.map((h) => `"${h}"`).join(', ');
  const found = `The fake API in .playwright-cli/mock.js answers requests that the changed code makes (${names}), so the browser did not show the change.`;
  const evidence = Object.fromEntries(
    Object.entries(f.evidence ?? {}).map(([id, e]) => [
      id,
      e.shots?.length
        ? {
            ...e,
            ok: false,
            data: 'fake' as const,
            gap: undefined,
            found,
            note: 'Remove those routes from .playwright-cli/mock.js and test again.'
          }
        : e
    ])
  );
  const need = testNeed(f, evidence);
  return {
    ...f,
    evidence,
    need: { ...need, detail: [found, need.detail].filter(Boolean).join(' ') }
  };
}

/**
 * A pass that rests on fake data, or on an approved write that was not made, is not the same as a
 * pass on the real backend. The note stays in the decision text, so the developer can follow up.
 */
/** The approved writes that no test run made against the real backend. */
export function untestedWrites(f: Flow, runs: WriteRun[] = f.writeRuns ?? []) {
  return (f.writes ?? []).filter(
    (w) => !runs.some((r) => r.made && r.method === w.method && r.path === w.path)
  );
}

function withDataNote(
  need: Need,
  evidence: Record<string, Evidence>,
  f: Flow,
  runs: WriteRun[]
): Need {
  if (need.kind !== 'decision') {
    return need;
  }
  const fake = Object.entries(evidence)
    .filter(([, e]) => e.data === 'fake')
    .map(([id]) => id);
  const untested = untestedWrites(f, runs);
  const lines = [
    fake.length ? `Fake data: ${listIds(fake)}.` : '',
    untested.length
      ? `Approved writes not made against the backend: ${untested.map((w) => `${w.method} ${w.path}`).join(', ')}.`
      : ''
  ].filter(Boolean);
  if (!lines.length) {
    return need;
  }
  // Approving with a write that was never made is a choice: the button says so.
  const actions = untested.length
    ? need.actions.map((x) =>
        x.id === 'approveTesting' ? { ...x, label: 'Approve with untested writes' } : x
      )
    : need.actions;
  return { ...need, detail: lines.join(' '), actions };
}

/**
 * What the developer does after a test run. A requirement with unchecked parts does not pass. A failure
 * goes back to the code; only unchecked or untested requirements get another test run.
 */
function testNeed(f: Flow, evidence: Record<string, Evidence>): Need {
  const ids = (f.requirements ?? []).map((q) => q.id);
  const all = ids.filter((id) => !evidence[id]?.ok);
  const open = { id: 'openWorktree', label: 'Open worktree' };
  if (!all.length) {
    return {
      kind: 'decision',
      ask: `Tested: ${ids.length} of ${ids.length} requirements pass, with evidence.`,
      actions: [{ id: 'approveTesting', label: 'Approve for code review' }, open]
    };
  }
  const failed = all.filter((id) => evidence[id] && !evidence[id].gap);
  const gaps = all.filter((id) => evidence[id]?.gap);
  return {
    kind: 'problem',
    ask: `${listIds(all)} ${all.length > 1 ? 'do' : 'does'} not pass.`,
    detail: all
      .map((id) => {
        const e = evidence[id];
        if (e?.found) {
          return `${id}: ${e.expected ? `Expected: ${e.expected.replace(/\.?$/, '.')} ` : ''}Found: ${e.found.replace(/\.?$/, '.')}`;
        }
        return `${id}: ${(e?.note || 'No evidence.').replace(/\.?$/, '.')}`;
      })
      .join(' '),
    actions: failed.length
      ? [{ id: 'startDevelopment', label: 'Fix and build again' }, open]
      : [
          {
            id: 'startTesting',
            label: gaps.length ? 'Check the parts that were not checked' : 'Test again'
          },
          open
        ]
  };
}

/** The parts that the last test run did not check: the next run must check them. */
function uncheckedSection(f: Flow) {
  const gaps = Object.entries(f.evidence ?? {}).filter(([, e]) => e.gap && e.found);
  return gaps.length
    ? [
        '',
        '# Parts that the last test run did not check',
        'Check each one now, in the browser. A part is not-done only when the app or the data makes it impossible.',
        ...gaps.map(([id, e]) => `- ${id}: ${e.found!.replace(/^Not checked:\s*/, '')}`)
      ]
    : [];
}

/**
 * Screenshots that are older than the last code change may not show the final code. That is a
 * reason to look, not a failure: the requirement keeps its result, the ticket says which shots are
 * older and what changed, and you decide. A rerun is offered only through the usual buttons.
 * `shotTimes` has the time of each shot; `changed` is the newest changed file and its time.
 */
export function markStaleShots(
  f: Flow,
  shotTimes: Record<string, number>,
  changed: { file: string; at: number }
): Flow {
  const older = Object.entries(f.evidence ?? {})
    .filter(([, e]) => e.ok && (e.shots ?? []).some((p) => (shotTimes[p] ?? Infinity) < changed.at))
    .map(([id]) => id);
  if (!older.length || !f.need || f.need.kind !== 'decision') {
    return f;
  }
  return {
    ...f,
    need: {
      ...f.need,
      // Keep what the note already says, for example the fake data and the writes not made.
      detail: [
        f.need.detail,
        `The screenshots of ${listIds(older)} are older than the last change, in ${changed.file}. If that change can affect them, test again. Otherwise approve.`
      ]
        .filter(Boolean)
        .join(' '),
      actions: [
        ...f.need.actions.slice(0, 1),
        { id: 'startTesting', label: 'Test again' },
        ...f.need.actions.slice(1)
      ]
    }
  };
}

const listIds = (ids: string[]) =>
  ids.length === 1 ? ids[0]! : `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)!}`;

/** The developer approves the tested change. Code review starts from here. */
export function approveTestingFlow(f: Flow, at: string): Flow {
  return {
    ...f,
    approved: at,
    need: {
      kind: 'decision',
      ask: 'Approved for code review.',
      actions: [
        { id: 'startCodeReview', label: 'Start code review' },
        { id: 'openWorktree', label: 'Open worktree' }
      ]
    }
  };
}

export async function approveTesting(key: string) {
  const f = await loadFlow(key);
  if (!f || f.stage !== 'testing' || runActive(f) || f.need?.kind === 'problem') {
    throw new Error(`${key}: only a tested change with passing evidence can be approved.`);
  }
  const next = approveTestingFlow(f, new Date().toISOString());
  await saveFlow(key, next, 'developer');
  const untested = untestedWrites(f).map((w) => `${w.method} ${w.path}`);
  const fake = Object.entries(f.evidence ?? {})
    .filter(([, e]) => e.data === 'fake')
    .map(([id]) => id);
  await audit(key, 'developer', 'testing.approved', {
    ...(untested.length ? { untestedWrites: untested } : {}),
    ...(fake.length ? { fakeData: fake } : {})
  });
  return next;
}

/**
 * Every file of each named set, so the evidence never shows part of a set: the sizes in the config
 * order, light before dark at each size. A name with no files stays as the agent gave it.
 */
export function expandShots(names: string[], files: string[], sizes: string[]) {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of names) {
    const set = shotSet(n);
    if (seen.has(set)) {
      continue;
    }
    seen.add(set);
    const mine = files.filter((p) => shotSet(p) === set && SHOT_FILE.test(p));
    if (!mine.length) {
      out.push(n);
      continue;
    }
    const rank = (p: string) => {
      const [, scheme, size] = SHOT_FILE.exec(p)!;
      const i = sizes.indexOf(size!);
      return (i < 0 ? sizes.length : i) * 2 + (scheme === 'dark' ? 1 : 0);
    };
    out.push(...mine.sort((a, b) => rank(a) - rank(b)));
  }
  return out;
}
