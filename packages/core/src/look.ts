// The stage list, the colors and the accent rule that every client shares. This file has no imports,
// because the Claude Code plugin gets a verbatim copy of it (hooks/look.gen.ts) and cannot import core.

export type Stage = 'planning' | 'development' | 'testing' | 'code-review' | 'ship';

export type AgentKind = 'problem' | 'decision' | 'running' | 'waiting' | 'finished';

export type TrackerState = 'todo' | 'active' | 'blocked' | 'done';

/** `hex` is the accent; `text` is the light-theme text shade (4.5:1 on white). */
export const PALETTE = {
  blue: { hex: '#3A86FE', text: '#1d5fd1' },
  aqua: { hex: '#64E4ED', text: '#0b6f78' },
  amber: { hex: '#FFBE0C', text: '#7d5700' },
  green: { hex: '#1EC46E', text: '#13804a' },
  violet: { hex: '#A78BFA', text: '#6d28d9' },
  rose: { hex: '#F472B6', text: '#be185d' },
  red: { hex: '#FA4045', text: '#c8262b' },
  neutral: { hex: '#96969D', text: '#55555c' }
} as const;

export type Accent = keyof typeof PALETTE;

export const STAGES: { id: Stage; label: string; accent: Accent }[] = [
  { id: 'planning', label: 'Planning', accent: 'blue' },
  { id: 'development', label: 'Development', accent: 'aqua' },
  { id: 'testing', label: 'Testing', accent: 'amber' },
  { id: 'code-review', label: 'Code review', accent: 'green' },
  { id: 'ship', label: 'Ship', accent: 'rose' }
];

/** The color of a ticket with no agent record: grey not started, blue active, red blocked, green finished. */
export const STATE_ACCENT: Record<TrackerState, Accent> = {
  todo: 'neutral',
  active: 'blue',
  blocked: 'red',
  done: 'green'
};

/** An agent colors a ticket by its kind, then by its stage. With no agent, the tracker state decides. */
export function accentOf(
  agent: { kind: AgentKind; stage: string } | null | undefined,
  state?: TrackerState
): Accent {
  if (agent?.kind === 'problem') {
    return 'red';
  }
  if (agent?.kind === 'finished') {
    return 'green';
  }
  if (agent) {
    return STAGES.find((s) => s.id === agent.stage)?.accent ?? 'neutral';
  }
  return STATE_ACCENT[state ?? 'todo'];
}

/** A run that still holds the ticket: the developer can stop it, not start another. */
export const runActive = (f: { run?: { state: string } } | null | undefined) =>
  f?.run?.state === 'queued' || f?.run?.state === 'running';

/** Planning can start with no record, or after a run that stopped before it wrote a plan. */
export const planStartable = (
  f: { run?: { state: string }; requirements?: unknown[]; need?: unknown } | null | undefined
) => !f || (!runActive(f) && !f.requirements?.length && !f.need && f.run?.state === 'stopped');

/** One line about the last agent run, for the ticket page. Null while a run is active. */
export function runLine(
  run: { state: string; model: string; cost?: number } | undefined
): string | null {
  if (!run || run.state === 'queued' || run.state === 'running') {
    return null;
  }
  const how =
    { done: 'finished', failed: 'failed', stopped: 'was stopped' }[run.state] ?? run.state;
  const cost = run.cost === undefined ? '' : `, $${run.cost.toFixed(2)}`;
  return `The last agent run ${how} (${run.model}${cost}).`;
}

type RunLike = {
  state: string;
  stage?: string;
  task?:
    | 'gate'
    | 'verify'
    | 'review-fix'
    | 'commit-plan'
    | 'commit'
    | 'push-plan'
    | 'push'
    | 'pr-plan'
    | 'pr';
  model: string;
  waiting?: string;
  app?: string;
};

/** The title, the caption and the colour of a queued or running agent run. */
export function runText(run: RunLike): {
  title: string;
  caption: string;
  accent: 'blue' | 'aqua' | 'amber' | 'green' | 'rose';
} {
  const accent =
    run.stage === 'development'
      ? 'aqua'
      : run.stage === 'testing'
        ? 'amber'
        : run.stage === 'code-review'
          ? 'green'
          : run.stage === 'ship'
            ? 'rose'
            : 'blue';
  if (run.state === 'queued') {
    return {
      title: 'Queued',
      caption: 'Every agent slot is busy. The run starts when one is free.',
      accent
    };
  }
  if (run.stage === 'testing') {
    return run.waiting === 'login'
      ? {
          title: 'Log in to test',
          caption:
            'A browser window opened for this ticket. Log in there. The test continues by itself.',
          accent
        }
      : {
          title: 'Testing now',
          caption: `The agent checks each requirement in the live app${run.app ? ` at ${run.app}` : ''} with ${run.model}, and fixes what looks wrong.`,
          accent
        };
  }
  if (run.task === 'review-fix') {
    return {
      title: 'Fixing the chosen findings',
      caption: `The agent fixes the findings that you chose, with ${run.model}. It does not commit or push.`,
      accent
    };
  }
  if (run.task === 'commit-plan') {
    return {
      title: 'Planning the commits',
      caption: `The agent groups the change into commits with ${run.model}. It changes no files.`,
      accent
    };
  }
  if (run.task === 'commit') {
    return {
      title: 'Making the commits',
      caption:
        'The board commits each group in order. The hooks of the repository run. No agent runs.',
      accent
    };
  }
  if (run.task === 'push-plan') {
    return {
      title: 'Showing the push',
      caption: 'The board runs git push --dry-run and reads the branch. Nothing is pushed.',
      accent
    };
  }
  if (run.task === 'push') {
    return {
      title: 'Pushing the branch',
      caption:
        'The board runs git push to origin. The hooks of the repository run, and they can take a while. Then it builds the pull request.',
      accent
    };
  }
  if (run.task === 'pr-plan') {
    return {
      title: 'Building the pull request',
      caption:
        'The board builds the title and the body, and asks GitHub whether the branch has a pull request. Nothing is made.',
      accent
    };
  }
  if (run.task === 'pr') {
    return {
      title: 'Opening the draft pull request',
      caption:
        'The board runs gh pr create --draft with the screenshots. It stays a draft. No agent runs.',
      accent
    };
  }
  if (run.task === 'verify') {
    return {
      title: 'Running the checks',
      caption: 'The board runs the checks of the repository on the change as it is. No agent runs.',
      accent
    };
  }
  if (run.task === 'gate') {
    return {
      title: 'Running the checks',
      caption:
        'The board runs the checks of the repository, merges the base branch and runs them again. No agent runs.',
      accent
    };
  }
  if (run.stage === 'code-review') {
    return {
      title: 'Reviewing now',
      caption: `Reviewers read the change and the agent fixes what they confirm, with ${run.model}. It does not commit or push.`,
      accent
    };
  }
  if (run.stage === 'development') {
    return {
      title: 'Building now',
      caption: `The agent changes code in the ticket's worktree with ${run.model}. It does not commit or push.`,
      accent
    };
  }
  return {
    title: 'Planning now',
    caption: `The agent reads the ticket and the code with ${run.model}. It changes no files.`,
    accent
  };
}

/** A screenshot's short name: its colour scheme and size ("dark 390×844"), or the file name. */
export function shotLabel(path: string) {
  const file = path.split('/').pop() ?? path;
  const m = /(light|dark)-(\d+)x(\d+)\.png$/.exec(file);
  return m ? `${m[1]} ${m[2]}×${m[3]}` : file;
}

/** The cost of a ticket's agent runs so far, or null before the first run. */
export function spentText(spent: number | undefined) {
  return spent === undefined ? null : `$${spent.toFixed(2)} so far`;
}

/** What the agent does now, in a few words, from one tool call. Null for calls that show elsewhere. */
export function activityText(tool: string, input: Record<string, unknown>): string | null {
  const file = String(input.file_path ?? '');
  const name = file.split('/').pop() ?? '';
  if (tool === 'Bash') {
    const cmd = String(input.command ?? '').trim();
    const pw = /playwright-cli(?:\s+-s=\S+)?\s+(\S+)\s*(\S*)/.exec(cmd);
    if (pw) {
      if (pw[1] === 'goto' || pw[1] === 'open') {
        return `Opening ${pw[2] ? pw[2].replace(/^https?:\/\/[^/]+/, '') || '/' : 'the app'}`;
      }
      if (pw[1] === 'snapshot' || pw[1] === 'find') {
        return 'Reading the page';
      }
      if (pw[1] === 'screenshot') {
        return 'Taking a screenshot';
      }
      return 'Using the page';
    }
    const shots = /\sshots?\s+\S+\s+(\S+)/.exec(cmd);
    if (shots) {
      return `Taking screenshots: ${shots[1]}`;
    }
    const first = cmd.split('\n')[0] ?? '';
    return `Running ${first.length > 70 ? first.slice(0, 69) + '…' : first}`;
  }
  if (tool === 'Read') {
    return /\.png$/i.test(file) ? `Viewing a screenshot: ${shotLabel(file)}` : `Reading ${name}`;
  }
  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit') {
    return `Editing ${name}`;
  }
  if (tool === 'Grep' || tool === 'Glob') {
    return 'Searching the code';
  }
  return null;
}

export const SHOT_FILE = /-(light|dark)-(\d+x\d+)\.png$/;

/** The set name of a screenshot: the name given to the screenshot command (R2-list). */
export const shotSet = (nameOrPath: string) =>
  (nameOrPath.split('/').pop() ?? '').replace(SHOT_FILE, '');

/** The shots of one requirement, grouped by set in their order. */
export function shotGroups(shots: string[]) {
  const groups: { set: string; shots: string[] }[] = [];
  for (const p of shots) {
    const set = shotSet(p);
    const g = groups.find((x) => x.set === set);
    if (g) {
      g.shots.push(p);
    } else {
      groups.push({ set, shots: [p] });
    }
  }
  return groups;
}

/** The result label of one requirement on the Testing tab, in every client. Only a finished test run's result shows. */
export function evidenceLook(
  f: { run?: { stage?: string; state?: string } } | null | undefined,
  e: { ok: boolean } | null | undefined
): { label: string; accent: Accent; current: boolean } {
  const run = f?.run;
  if (run?.stage === 'development') {
    return { label: 'Not tested since the last build', accent: 'neutral', current: false };
  }
  if (run?.stage === 'testing' && run.state !== 'done') {
    const label =
      run.state === 'queued' || run.state === 'running'
        ? 'Testing now'
        : 'The last test run did not finish';
    return { label, accent: 'neutral', current: false };
  }
  if (!e) {
    return { label: 'Not tested', accent: 'neutral', current: false };
  }
  return e.ok
    ? { label: 'Passes', accent: 'green', current: true }
    : { label: 'Does not pass', accent: 'red', current: true };
}

/** What the Writes section of a ticket says, in Planning and in Testing. */
export function writesText(stage: string, count: number) {
  if (stage === 'planning') {
    return count
      ? 'Testing may make only these writes to the backend. Moving the ticket to Testing approves them. To change the list, comment and re-plan first.'
      : 'None: the tests fake every write. The test browser refuses real writes to the backend.';
  }
  return count
    ? 'Moving the ticket to Testing approved these. The test browser refuses every other write to the backend.'
    : 'No writes approved: the test browser refuses every write to the backend.';
}

/** A command that loads the computer: a type check, lint, tests or a build. They run one at a time. */
export function isHeavy(cmd: string) {
  return /(check:types|typecheck|\btsc\b|test:once|\bvitest\b|\bjest\b|\beslint\b|\blint\b|\bbuild\b)/.test(
    cmd.replace(/\bcat\s+\S+/g, '')
  );
}

/** The part of a push record that the links need. The pane cannot import core, so the type is here. */
type PushLike = {
  branch: string;
  url?: string;
  pushedAt?: string;
  commits: { sha: string }[];
};

/** What the dry run says, in plain words. */
export function dryRunText(dryRun: string, branch: string): string {
  if (/\[new branch\]/.test(dryRun)) {
    return `Creates the branch ${branch} on origin.`;
  }
  if (/up-to-date/i.test(dryRun)) {
    return 'Origin has these commits already.';
  }
  if (/\.\.\./.test(dryRun) || /[0-9a-f]{7,}\.\.[0-9a-f]{7,}/.test(dryRun)) {
    return `Adds the commits to ${branch} on origin.`;
  }
  return 'The dry run reports no problem.';
}

/** The links of a pushed branch. Before the push GitHub has none of it, so there are none. */
export function pushLinks(p: PushLike | undefined) {
  if (!p?.url || !p.pushedAt) {
    return null;
  }
  const url = p.url;
  const branch = p.branch.split('/').map(encodeURIComponent).join('/');
  return {
    branch: `${url}/tree/${branch}`,
    pullRequest: `${url}/pull/new/${branch}`,
    commit: (sha: string) => (p.commits.some((c) => c.sha === sha) ? `${url}/commit/${sha}` : null)
  };
}

/**
 * A check command in plain words, from the tool that it runs. null for a command that it does not
 * know: the command is then its own name. Nothing here is specific to one repository.
 */
export function checkLabel(command: string): string | null {
  const c = command.trim();
  const pkg = /--filter\s+(\S+)/.exec(c)?.[1];
  const folder = /^if\b.*grep -q(?:E)? '\^?([\w./-]+\/)'/.exec(c)?.[1];
  const when = /^if\b/.test(c)
    ? folder
      ? ` (only if ${folder} changed)`
      : /\.\(md\|mdx\)/.test(c)
        ? ' (only if a document changed)'
        : ''
    : '';
  const kind = /check-comment-bloat/.test(c)
    ? 'Comment length check, on the changed lines only'
    : /check-legacy-imports/.test(c)
      ? 'Legacy import check on the changed files'
      : /lint-docs/.test(c)
        ? 'Documentation style check'
        : /check:contracts|gen:contracts/.test(c)
          ? 'Generated contract files are up to date'
          : /vitest/.test(c)
            ? `Tests of the changed files${pkg ? ` in ${pkg}` : ''}`
            : /eslint/.test(c)
              ? 'Lint of the changed files: ESLint rules, formatting included'
              : /prettier/.test(c)
                ? 'Format check of the changed files'
                : /check:types|\btsc\b|typecheck/.test(c)
                  ? `Type check${pkg ? ` of ${pkg}` : ''}: the code compiles without type errors`
                  : null;
  return kind ? kind + when : null;
}

/** A gate step as the screens show it: a description, and the command in small text when there is one. */
export function stepView(s: { name: string; command?: string }): {
  label: string;
  command?: string;
} {
  if (s.command) {
    return { label: s.name, command: s.command };
  }
  // A step saved before descriptions existed has the command as its name.
  const m = /^([\s\S]*?)( \(after the merge\))?$/.exec(s.name);
  const base = m?.[1] ?? s.name;
  const label = checkLabel(base);
  return label ? { label: label + (m?.[2] ?? ''), command: base } : { label: s.name };
}

// Work done outside the board, as the pane and the webview draw it.
/** The mark of a file in a list, as in a diff: M changed, + new, − deleted. */
export const outsideMark = (kind: 'changed' | 'new' | 'deleted') =>
  kind === 'new' ? '+' : kind === 'deleted' ? '−' : 'M';

// What each button does, in plain words. A tooltip in VS Code and a line in the pane show it.
// The board's buttons hide the commands and calls behind them. This text says which, so that a
// press is never a guess. Each sentence has 25 words at most.

type HelpFacts =
  | {
      stage?: string;
      push?: { branch?: string };
      prPlan?: { update?: boolean; createdAt?: string };
    }
  | null
  | undefined;

const HELP: Record<string, string | ((f: HelpFacts) => string)> = {
  startPlanning:
    'Starts an agent session that reads the ticket and the code, asks questions and writes the plan. It uses agent time. It changes no files.',
  replan:
    'Starts an agent session that writes the plan again, with your answers and comments. It changes no files.',
  approve:
    'Approves the plan and starts the build agent in the worktree. The agent changes code there. It does not commit or push.',
  approvePlan:
    'Approves the plan and starts the build agent in the worktree. The agent changes code there. It does not commit or push.',
  startDevelopment:
    'Starts the build agent in the worktree. It changes code, but it does not commit or push. The board then runs your checks.',
  toTesting:
    'Moves the ticket to Testing. No agent runs yet. The writes that you approved become allowed in the test.',
  startTesting: (f) =>
    f?.stage === 'ship'
      ? 'Starts the test agent to take the screenshots again. It drives a browser and changes no code. The ticket stays in Ship.'
      : 'Starts the test agent. It starts the app, drives a browser, takes screenshots and may make the writes that you approved.',
  approveTesting:
    'Approves the tested change. It closes the test browser and starts the code review.',
  startCodeReview:
    'Starts the reviewers. They read the diff and your uncommitted changes. A checker drops findings that it cannot confirm in the code.',
  startReviewFix:
    'Starts an agent that fixes the findings that you marked Fix. It does not commit or push. The board then runs your checks.',
  startVerify:
    'Runs the checks of your repository on the change as it is, in the worktree. No agent runs. Nothing is merged.',
  startCommitPlan:
    'Starts an agent that groups the change into commits by topic. It changes no files. You read the plan before anything is committed.',
  approveCommits:
    'Makes the planned commits in order with git. The commit hooks of your repository run. The board never uses --no-verify.',
  startGate:
    'Runs your checks. It fetches origin, merges the base branch (never rebases), and runs the checks again if the merge changed anything. Then it shows the push. No agent runs.',
  showPush:
    'Runs git push --dry-run to origin and reads the branch. It shows the commits that a push would send. Nothing is pushed.',
  approvePush: (f) =>
    `Runs git push origin HEAD:${f?.push?.branch ?? '<branch>'}. The pre-push hooks of your repository run and can take a while. Never a force. Then it builds the pull request.`,
  showPr: (f) =>
    f?.prPlan?.createdAt
      ? 'Builds the title and the body again from the commits and the current screenshots, and shows them. Nothing changes on GitHub.'
      : 'Reads the branch, and asks GitHub with gh whether it has a pull request. It builds the title and the body. Nothing changes on GitHub.',
  createPr: (f) =>
    f?.prPlan?.update
      ? 'Runs gh pr edit on the open pull request. It replaces the title and the body with the preview, and uploads the screenshots. It stays a draft.'
      : 'Runs gh pr create --draft with the title, the body and the screenshots of the preview. It makes a draft. It never marks it ready. It never writes to Jira.',
  openWorktree: "Opens the ticket's worktree folder in a new VS Code window.",
  openPr: 'Opens the pull request on GitHub in your browser.',
  openPlannedPr: 'Opens the pull request on GitHub in your browser.',
  openJira: 'Opens the ticket in Jira in your browser.',
  openChat:
    'Writes a handoff file in the worktree, and opens a Claude Code chat with a prompt that points to it. The prompt is typed in. It is not sent.',
  openDesignUrl: 'Opens the published design of the ticket in your browser.',
  openDesign:
    "Writes a design brief for the ticket, and opens a Claude Code chat with /design and a pointer to it. Claude Design makes the design there with your team's design system. The prompt is typed in. It is not sent.",
  openApp: "Opens the ticket's test app in your browser.",
  stopRun:
    'Stops the running job and its processes. A push or a pull request step that already started can still finish. Check GitHub then.',
  comment: 'Moves the cursor to the comment box. Nothing is sent yet.',
  'openPush:branch': 'Opens the pushed branch on GitHub in your browser.',
  'openPush:pr':
    "Opens GitHub's own page to make a pull request by hand. The board's button makes one with a title, a body and screenshots.",
  'openPush:commit': 'Opens this commit on GitHub in your browser.',
  'choose:fix':
    'Marks this finding to be fixed. Nothing changes in the code until you run the fix. You can undo it.',
  'choose:dismiss':
    'Dismisses this finding. It stays in the list, and no code changes. You can undo it.',
  'choose:clear': 'Takes back your choice for this finding. It goes back to open.'
};

/** What a button does, or undefined for an id that has no help text. A move to a Jira status is by id. */
export function actionHelp(id: string, f?: HelpFacts): string | undefined {
  if (id.startsWith('move:')) {
    return `Moves the Jira ticket to ${id.slice(5)} with acli. This is the only write to Jira, and it happens only when you press it.`;
  }
  const h = HELP[id];
  return typeof h === 'function' ? h(f) : h;
}
