import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyCommitPlan,
  applyFix,
  canFixFindings,
  FIX_SCHEMA,
  fixPrompt,
  parseFix,
  applyReview,
  canPlanCommits,
  changedFiles,
  COMMIT_PLAN_SCHEMA,
  commitPrompt,
  parseCommitPlan,
  canReview,
  parseReview,
  REVIEW_SCHEMA,
  reviewPrompt,
  REVIEWERS,
  applyRetake,
  applyTest,
  fakesOfChange,
  rejectFakedChange,
  retakePrompt,
  markStaleShots,
  canTest,
  retakesShots,
  CONFIG,
  parseTest,
  TEST_SCHEMA,
  testPrompt,
  TICKETS_DIR,
  applyBuild,
  applyPlan,
  BUILD_SCHEMA,
  buildPrompt,
  canDevelop,
  parseBuild,
  parsePlan,
  PLAN_SCHEMA,
  withoutNeed,
  FINAL_PLAN_SCHEMA,
  isFinalPlan,
  planPrompt,
  type Flow,
  type Stage,
  type Ticket,
  boardCommand,
  STAGE_MODELS
} from '@agent-ticket-board/core';
import type { AppEnv } from './runs';

// What differs between the stages that an agent runs: the checks before a run, the model and the
// cost cap, the tools, the prompt, the answer shape and how the answer goes into the record.

export type StageId =
  'planning' | 'development' | 'testing' | 'code-review' | 'review-fix' | 'commit-plan';

export const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob'];

/**
 * Read-only lookups of the ticket, related tickets and pull requests. The guard plugin refuses GitHub
 * and Jira writes as well, so a wide pattern such as `gh api` cannot write.
 */
export const LOOKUPS = [
  'Bash(gh pr view:*)',
  'Bash(gh pr diff:*)',
  'Bash(gh pr list:*)',
  'Bash(gh pr checks:*)',
  'Bash(gh issue view:*)',
  'Bash(gh issue list:*)',
  'Bash(gh repo view:*)',
  'Bash(gh search:*)',
  'Bash(gh api:*)',
  'Bash(acli jira workitem view:*)',
  'Bash(acli jira workitem search:*)',
  'Bash(git log:*)',
  'Bash(git show:*)'
];

/** Planning: read the code, and look up tickets and pull requests. It changes nothing. */
export const PLAN_TOOLS = [...READ_ONLY_TOOLS, 'Bash'];
export const PLAN_ALLOWED = [...READ_ONLY_TOOLS, ...LOOKUPS];

/** Build mode: edits, and an allowlist of commands. `dontAsk` refuses everything else (logged). */
export const BUILD_TOOLS = [...READ_ONLY_TOOLS, 'Edit', 'Write', 'TodoWrite', 'Bash'];
export const BUILD_ALLOWED = [
  ...READ_ONLY_TOOLS,
  'Edit',
  'Write',
  'TodoWrite',
  'Bash(pnpm:*)',
  'Bash(nx:*)',
  'Bash(npx:*)',
  'Bash(node:*)',
  'Bash(git status:*)',
  'Bash(git diff:*)',
  ...LOOKUPS,
  'Bash(npm run:*)',
  'Bash(npm test:*)',
  'Bash(echo:*)',
  'Bash(ls:*)',
  'Bash(pwd)',
  'mcp__board__step'
];

/** The allowed commands in words, for the prompt: from the allowlist, so the two cannot drift. */
export const commandsOf = (allowed: string[]) =>
  allowed.filter((x) => x.startsWith('Bash(')).map((x) => x.slice(5, -1).replace(/:\*$/, ''));
export const ALLOWED_COMMANDS = commandsOf(BUILD_ALLOWED);

/** Code review: the build tools, and the subagents that review. */
export const REVIEW_TOOLS = [...BUILD_TOOLS, 'Agent', 'Task'];
export const REVIEW_ALLOWED = [...BUILD_ALLOWED, 'Agent', 'Task'];

/** Commit plan: read the change. The agent stages and commits nothing. */
export const COMMIT_PLAN_ALLOWED = [
  ...READ_ONLY_TOOLS,
  'Bash(git status:*)',
  'Bash(git diff:*)',
  'Bash(git log:*)'
];

export type StageSpec = {
  stage: Stage;
  /** The part of a stage that is not its main run, like the commit plan of Code review. */
  task?: 'commit-plan' | 'review-fix';
  /** The default model. The developer can choose another for one ticket (`modelFor`). */
  model: string;
  budgetUsd: number;
  /** The action that runs the stage again after a failure. */
  retry: string;
  /** Why the stage cannot start for this record, or null. */
  refuse: (f: Flow | null) => string | null;
  /** The record when the run is queued. */
  begin: (f: Flow | null) => Flow;
  /** `app` is set for Testing: the worktree's live app and browser. */
  prompt: (t: Ticket, f: Flow, comments: string[], app?: AppEnv) => string;
  tools: string[];
  allowed: string[];
  /** Subagents of the run, by name: the reviewers of Code review. */
  agents?: Record<string, { description: string; prompt: string; tools: string[]; model: string }>;
  /** The answer's JSON schema, for the record at the start of the run. */
  schema: (f: Flow) => Record<string, unknown>;
  /** The record after a valid answer. */
  apply: (f: Flow, output: unknown, key: string) => Flow;
  /** Counts for the audit log. */
  counts: (f: Flow) => Record<string, unknown>;
};

export const STAGE_SPECS: Record<StageId, StageSpec> = {
  planning: {
    stage: 'planning',
    model: STAGE_MODELS.planning,
    budgetUsd: 2,
    retry: 'startPlanning',
    refuse: () => null,
    begin: (f) => ({ ...withoutNeed(f ?? { stage: 'planning' }), stage: 'planning' }),
    prompt: (t, f, comments) =>
      planPrompt(t, comments, f.questions, f.answered, commandsOf(PLAN_ALLOWED), f),
    tools: PLAN_TOOLS,
    allowed: PLAN_ALLOWED,
    // Once the developer has answered, the plan is final: its schema has no questions.
    schema: (f) => (isFinalPlan(f) ? FINAL_PLAN_SCHEMA : PLAN_SCHEMA),
    apply: (f, output) => applyPlan(f, parsePlan(output, isFinalPlan(f))),
    counts: (f) => ({
      requirements: f.requirements?.length,
      questions: f.questions?.length,
      assumptions: f.assumptions?.length,
      steps: f.steps?.length
    })
  },
  development: {
    stage: 'development',
    model: STAGE_MODELS.development,
    budgetUsd: 8,
    retry: 'startDevelopment',
    refuse: canDevelop,
    begin: (f) => ({
      ...withoutNeed(f!),
      stage: 'development',
      // A new plan has only todo steps. A plan revised for a change keeps its built steps, and a
      // retry keeps the steps that are done: the build makes only what is still to do.
      steps: f!.steps?.map((s) => (s.state === 'current' ? { ...s, state: 'todo' as const } : s))
    }),
    prompt: (t, f, comments) => buildPrompt(t, f, comments, ALLOWED_COMMANDS),
    tools: BUILD_TOOLS,
    allowed: BUILD_ALLOWED,
    schema: () => BUILD_SCHEMA,
    apply: (f, output) => applyBuild(f, parseBuild(output)),
    counts: (f) => ({
      stepsDone: f.steps?.filter((s) => s.state === 'done').length,
      steps: f.steps?.length,
      gate: f.checks?.map((c) => `${c.name}: ${c.ok ? 'ok' : 'failed'}`)
    })
  },
  testing: {
    stage: 'testing',
    model: STAGE_MODELS.testing,
    budgetUsd: 3,
    retry: 'startTesting',
    refuse: canTest,
    begin: (f) => {
      // A ticket in Ship that takes its screenshots again stays in Ship, and stays approved.
      if (retakesShots(f)) {
        return withoutNeed(f!);
      }
      const { approved: _a, ...rest } = withoutNeed(f!);
      void _a;
      return { ...rest, stage: 'testing' };
    },
    prompt: (t, f, comments, app) =>
      // A ticket in Ship that takes its screenshots again gets its own prompt: the code is final, and
      // the plan and the comments of the first build are not the agent's to act on.
      retakesShots(f)
        ? retakePrompt(t, f, {
            url: app!.url,
            session: app!.session,
            shots: app!.shots,
            mocked: app!.mocked,
            commands: commandsOf(retakeAllowed())
          })
        : testPrompt(t, f, comments, {
            url: app!.url,
            session: app!.session,
            shots: app!.shots,
            mocked: app!.mocked,
            appLog: app!.appLog,
            profiles: app!.profiles,
            profileCommand: app!.profileCommand,
            commands: commandsOf(testAllowed())
          }),
    tools: BUILD_TOOLS,
    get allowed() {
      return testAllowed();
    },
    schema: () => TEST_SCHEMA,
    // The agent names its screenshot sets; the evidence gets every file of each set.
    apply: (f, output, key) => {
      const retake = retakesShots(f);
      // A retake replaces the screenshots only: the earlier results and the review summary stand.
      const parsed = parseTest(output);
      const applied = retake
        ? applyRetake(f, parsed, shotFilesOf(key))
        : applyTest(f, parsed, shotFilesOf(key));
      const messages = f.run?.id
        ? join(TICKETS_DIR, key, 'runs', f.run.id, 'messages.jsonl')
        : undefined;
      const result = f.worktree
        ? rejectFakedChange(applied, fakedChangeOf(f.worktree, messages))
        : applied;
      const out = f.worktree
        ? markStaleShots(result, shotTimes(result), lastChangedFile(f.worktree))
        : result;
      if (!retake || out.need) {
        return out;
      }
      // Only the evidence is new. The decision to approve the tested change is not asked again:
      // the board looks at the pull request next and offers the update.
      const { need: _n, ...rest } = out;
      void _n;
      return rest;
    },
    counts: (f) => ({
      real: Object.values(f.evidence ?? {}).filter((e) => e.data === 'real').length,
      fake: Object.values(f.evidence ?? {}).filter((e) => e.data === 'fake').length,
      writesMade: `${f.writeRuns?.filter((w) => w.made).length ?? 0} of ${f.writeRuns?.length ?? 0}`,
      passing: Object.values(f.evidence ?? {}).filter((e) => e.ok).length,
      requirements: f.requirements?.length,
      shots: Object.values(f.evidence ?? {}).reduce((n, e) => n + (e.shots?.length ?? 0), 0)
    })
  },
  'code-review': {
    stage: 'code-review',
    model: STAGE_MODELS['code-review'],
    budgetUsd: 8,
    retry: 'startCodeReview',
    refuse: canReview,
    begin: (f) => ({ ...withoutNeed(f!), stage: 'code-review' }),
    prompt: (t, f, comments) => reviewPrompt(t, f, comments, commandsOf(REVIEW_ALLOWED)),
    tools: REVIEW_TOOLS,
    allowed: REVIEW_ALLOWED,
    agents: Object.fromEntries(
      Object.entries(REVIEWERS).map(([k, v]) => [k, { ...v, tools: [...v.tools] }])
    ),
    schema: () => REVIEW_SCHEMA,
    apply: (f, output) => applyReview(f, parseReview(output), new Date().toISOString()),
    counts: (f) => ({
      findings: f.codeReview?.findings.length,
      fixed: f.codeReview?.findings.filter((x) => x.state === 'fixed').length,
      dropped: f.codeReview?.findings.filter((x) => x.state === 'dropped').length,
      checks: f.codeReview?.checks.map((c) => `${c.name}: ${c.ok ? 'ok' : 'failed'}`)
    })
  },
  'review-fix': {
    stage: 'code-review',
    task: 'review-fix',
    model: STAGE_MODELS['review-fix'],
    budgetUsd: 4,
    retry: 'startReviewFix',
    refuse: canFixFindings,
    begin: (f) => withoutNeed(f!),
    prompt: (t, f) => fixPrompt(t, f, commandsOf(BUILD_ALLOWED)),
    tools: BUILD_TOOLS,
    allowed: BUILD_ALLOWED,
    schema: () => FIX_SCHEMA,
    apply: (f, output) => applyFix(f, parseFix(output)),
    counts: (f) => ({
      fixed: f.codeReview?.findings.filter((x) => x.state === 'fixed').length,
      stillOpen: f.codeReview?.findings.filter((x) => x.state === 'open').length
    })
  },
  'commit-plan': {
    stage: 'ship',
    task: 'commit-plan',
    model: STAGE_MODELS['commit-plan'],
    budgetUsd: 1,
    retry: 'startCommitPlan',
    refuse: canPlanCommits,
    begin: (f) => ({ ...withoutNeed(f!), stage: 'ship' }),
    prompt: (t, f) => commitPrompt(t, f, changedIn(f.worktree!), commandsOf(COMMIT_PLAN_ALLOWED)),
    tools: [...READ_ONLY_TOOLS, 'Bash'],
    allowed: COMMIT_PLAN_ALLOWED,
    schema: () => COMMIT_PLAN_SCHEMA,
    apply: (f, output) => applyCommitPlan(f, parseCommitPlan(output), changedIn(f.worktree!)),
    counts: (f) => ({ commits: f.commits?.plan.length })
  }
};

/** The lines that the branch adds to source files, tests and stories left out, new files included. */
export function addedSource(worktree: string) {
  const skip = /\.(test|spec|stories)\.|(^|\/)(__mocks__|\.playwright-cli)\//;
  const git = (args: string[]) =>
    execFileSync('git', args, { cwd: worktree, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  try {
    const diff = git(['diff', '-U0', `origin/${CONFIG.repo.baseBranch}`])
      .split(/^diff --git /m)
      .filter((part) => !skip.test(part.split('\n')[0] ?? ''))
      .flatMap((part) => part.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')))
      .join('\n');
    const fresh = git(['ls-files', '--others', '--exclude-standard'])
      .split('\n')
      .filter((n) => n && !skip.test(n))
      .map((n) => readFileSync(join(worktree, n), 'utf8'))
      .join('\n');
    return `${diff}\n${fresh}`;
  } catch {
    return '';
  }
}

/** Route code that the agent of a run wrote or ran: inline run-code commands, and files that it wrote. */
export function routeCodeOf(messagesFile: string) {
  if (!existsSync(messagesFile)) {
    return '';
  }
  const code: string[] = [];
  for (const line of readFileSync(messagesFile, 'utf8').split('\n')) {
    let m: { message?: { content?: unknown } };
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    const content = Array.isArray(m?.message?.content) ? m.message.content : [];
    for (const c of content as { type?: string; input?: Record<string, unknown> }[]) {
      if (c?.type !== 'tool_use' || !c.input) {
        continue;
      }
      for (const v of [c.input.command, c.input.content, c.input.new_string]) {
        if (typeof v === 'string' && v.includes('route(')) {
          code.push(v);
        }
      }
    }
  }
  return code.join('\n');
}

/**
 * The matchers of the fake answers of a test run that answer requests of the changed code: the worktree's
 * fake API file, and the route code that the run's agent wrote or ran.
 */
export function fakedChangeOf(worktree: string, messagesFile?: string) {
  const file = join(worktree, '.playwright-cli', 'mock.js');
  const code = [
    existsSync(file) ? readFileSync(file, 'utf8') : '',
    messagesFile ? routeCodeOf(messagesFile) : ''
  ].join('\n');
  return code.trim() ? fakesOfChange(code, addedSource(worktree)) : [];
}

/** The files that changed in a worktree and are not committed: staged, unstaged and new. */
export function changedIn(worktree: string) {
  try {
    return changedFiles(
      execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
        cwd: worktree,
        encoding: 'utf8'
      })
    );
  } catch {
    return [];
  }
}

/**
 * A retake of the screenshots, for a ticket in Ship: the code is final, so no tool edits it. The agent
 * may write only the fake API file of the test browser, and run only the browser tool and the
 * screenshot command. `dontAsk` refuses everything else, and logs it.
 */
export const RETAKE_TOOLS = [...READ_ONLY_TOOLS, 'Write', 'Bash'];
export function retakeAllowed(shots = `${boardCommand()} shots`) {
  return [
    ...READ_ONLY_TOOLS,
    'Write(./.playwright-cli/**)',
    'Bash(pnpm exec playwright-cli:*)',
    `Bash(${shots}:*)`
  ];
}

/** Testing: the build commands, the browser CLI, and the board's own screenshot command. */
export function testAllowed(
  shots = `${boardCommand()} shots`,
  profile = `${boardCommand()} app-profile`
) {
  return [
    ...BUILD_ALLOWED,
    'Bash(pnpm exec playwright-cli:*)',
    `Bash(${shots}:*)`,
    `Bash(${profile}:*)`
  ];
}

/** The screenshot files of a ticket, and the sizes in their order. */
function shotFilesOf(key: string) {
  const dir = join(TICKETS_DIR, key, 'shots');
  const files = existsSync(dir) ? readdirSync(dir).map((n) => join(dir, n)) : [];
  return { files, sizes: CONFIG.app.shotSizes };
}

/** The time of each screenshot in the evidence. */
function shotTimes(f: Flow) {
  const times: Record<string, number> = {};
  for (const p of Object.values(f.evidence ?? {}).flatMap((e) => e.shots ?? [])) {
    try {
      times[p] = statSync(p).mtimeMs;
    } catch {
      // A shot that is gone has no time: it does not count as stale.
    }
  }
  return times;
}

/**
 * The newest changed file in a worktree that can change the page: not tests or docs. A changed file
 * is one that differs from the base branch, committed or not. Commits do not write files, so a
 * file's time is the last time that someone changed it, not the time of the commit.
 */
export function lastChangedFile(worktree: string) {
  const git = (args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: worktree, encoding: 'utf8' }).split('\n');
    } catch {
      return [];
    }
  };
  const files = [
    ...git(['diff', '--name-only', `origin/${CONFIG.repo.baseBranch}...HEAD`]),
    ...git(['diff', '--name-only', 'HEAD']),
    ...git(['ls-files', '--others', '--exclude-standard'])
  ].filter((p) => p && !/\.(test|spec|stories)\.|\.md$|(^|\/)__tests__\//.test(p));
  let newest = { file: '', at: 0 };
  for (const p of files) {
    try {
      const at = statSync(join(worktree, p)).mtimeMs;
      if (at > newest.at) {
        newest = { file: p.split('/').pop()!, at };
      }
    } catch {
      // A deleted file has no time.
    }
  }
  return newest;
}

/** The time of the newest changed file in a worktree that can change the page. */
export const lastChange = (worktree: string) => lastChangedFile(worktree).at;
