import { z } from 'zod';
import { failedChecksSection } from './gate';
import { REUSE_RULES } from './reuse';
import type { Finding, Flow, Need, Ticket } from './types';

// The Code review stage, first step: reviewers read the change and report. A checker drops every
// finding that it cannot confirm in the source. The agent fixes each confirmed finding, then runs
// the repository's checks again. Style-only notes are listed and never block.

const FindingSchema = z.object({
  reviewer: z.string().describe('The reviewer that reported it, like correctness or a11y-reviewer'),
  file: z.string().describe('The path of the file, relative to the worktree'),
  line: z
    .number()
    .int()
    .describe('The line in that file; 0 when the finding is about the whole file'),
  problem: z.string().describe('What is wrong, in one or two sentences'),
  fix: z.string().describe('What fixes it'),
  severity: z.enum(['blocking', 'style']).describe('Style: only taste, naming or formatting'),
  state: z
    .enum(['fixed', 'open', 'dropped'])
    .describe(
      'fixed: you fixed it. open: confirmed, not fixed. dropped: the source does not confirm it'
    ),
  note: z.string().describe('For dropped: why. For open: what stopped the fix. Else empty')
});

const ReviewSchema = z.object({
  findings: z.array(FindingSchema),
  checks: z.array(
    z.object({
      name: z.string().describe('The check, like check:types or eslint on the changed files'),
      ok: z.boolean().describe('True only when the last run of it, after your last change, passed'),
      note: z.string().describe('When not ok: the first error; else empty')
    })
  ),
  summary: z.string().describe('Two or three sentences for the developer')
});

export type ReviewResult = z.infer<typeof ReviewSchema>;

/** The JSON schema of the review answer. The SDK makes the agent answer in this shape. */
export const REVIEW_SCHEMA = z.toJSONSchema(ReviewSchema, {
  target: 'draft-7'
}) as unknown as Record<string, unknown>;

export function parseReview(output: unknown): ReviewResult {
  const r = ReviewSchema.safeParse(output);
  if (!r.success) {
    throw new Error(
      `The agent's review result has an unexpected shape. ${z.prettifyError(r.error).slice(0, 300)}`
    );
  }
  return r.data;
}

/** Why a review cannot start for this record, or null. */
export function canReview(f: Flow | null): string | null {
  if (!f || !f.approved) {
    return 'Code review starts after you approve the tested change.';
  }
  if (!f.worktree) {
    return 'The ticket has no worktree. Run Development first.';
  }
  return null;
}

const REVIEW_TOOLS_READ = [
  'Read',
  'Grep',
  'Glob',
  'Bash(git diff:*)',
  'Bash(git log:*)',
  'Bash(git show:*)',
  'Bash(git blame:*)'
];

/** Every reviewer ends with this: a reviewer that must produce findings will invent them. */
const LENS_CLOSE =
  'Skip generated code, lockfiles, vendored code and snapshots. Verify every candidate by reading the file at that line. Report file:line, what breaks and under which concrete condition, and the fix. Do not report issues on lines that this change did not touch. Never edit files. When you find nothing, say so plainly.';

/** The reviewers that every repository gets. The agents of the repository come on top of these. */
export const REVIEWERS = {
  correctness: {
    description:
      'Reads the changed lines for bugs: wrong logic, unhandled states, races, leaks and cost against size.',
    prompt: [
      'You review a change for correctness. Read only the changed lines and the code they call. Do not wander through the rest of the codebase.',
      'Look for: inverted conditions and logic errors; null, empty and error states on realistic paths; races, lost updates and non-idempotent steps; resources or records that leak on a failure path; writes that should be atomic and are not; missing authorization or tenant scoping on a path a request can reach.',
      'Name the risk areas of this change first, then look for those. "This adds an async worker and a status check: look for races between them" finds more than "look for bugs".',
      'Cost: for each loop, query or collection that the change adds, name its realistic maximum size and where that number comes from. A size that nobody states is unbounded. Report only (1) a loop over an unbounded collection whose body scans another collection, runs a query or reads a file, where a map or a batch gives the same result, (2) a cost that fails the budget at the stated size (about 10^8 cheap operations a second, one millisecond a database call, the memory of the process), (3) a size assumed small in a comment without a source. A constant-factor gain is not a finding.',
      'Error paths: when a stage fails or its consumer stops early, what blocks? Treat a name like `cancelX()` as a claim: trace what actually observes the signal.',
      'Do not report what a compiler, linter or formatter catches, behavior that the change is meant to have, or "needs more tests" in general. Report a missing test only when it hides a defect you found.',
      LENS_CLOSE
    ].join('\n'),
    tools: REVIEW_TOOLS_READ,
    model: 'sonnet'
  },
  'code-style': {
    description:
      'Reads a diff against the written conventions of the repository: its CLAUDE.md files, lint rules and neighbouring code.',
    prompt: [
      'You review a change against the conventions of this repository. Read the CLAUDE.md and AGENTS.md files that are tracked in the repository, at the root and in the folders that the change touches. Never read personal config under the home folder: it says how one person writes their own code.',
      'Those files are written as guidance for writing code. Process sections (git workflow, branch names, ticket tools, editor setup) are not properties of code: never flag them.',
      'In scope: consistency with the neighbouring files and the rules that the files state, such as layering, folder layout, test conventions and reuse of shared code. Out of scope: anything that the formatter or eslint fixes.',
      'Report a convention finding only when you can quote the line of the file that states the rule. This lens has the most false positives of all: a rule written for authors rarely maps to review.',
      LENS_CLOSE
    ].join('\n'),
    tools: REVIEW_TOOLS_READ,
    model: 'sonnet'
  },
  history: {
    description:
      'Reads the git history of the touched files for what the change undoes, loses or contradicts.',
    prompt: [
      'You review a change against the history of the files that it touches. Use `git log` and `git blame` on the files that already existed.',
      'Look for: a fix that this change quietly undoes; an invariant that an earlier commit set up and the new code breaks; a reason in an old commit message that the new code contradicts.',
      'When the change moves code into a new file, compare before and after with `git show origin/main:<path>` against the new files. Behavior disappears in a move while no line of the diff looks wrong.',
      'For a migration, compare it with the last few migrations in its folder and check for version or name clashes.',
      LENS_CLOSE
    ].join('\n'),
    tools: REVIEW_TOOLS_READ,
    model: 'sonnet'
  },
  drift: {
    description:
      'Reads comments and written contracts around the change and checks that the code does what they say.',
    prompt: [
      'You check that the code does what the words around it say. Read the comments in and near the changed regions, plus documentation that states a contract: type docs, schema comments, OpenAPI text, README sections for the changed module.',
      'Look for: a comment that promises a stricter guarantee than the code gives (the dangerous direction); code that differs from a comment that other code relies on; a comment that names code which this change deleted or renamed.',
      'Report substantive mismatches only. The amount, tone or formatting of comments is not a finding.',
      LENS_CLOSE
    ].join('\n'),
    tools: REVIEW_TOOLS_READ,
    model: 'sonnet'
  },
  verifier: {
    description:
      'Tries to refute a list of claims about a change from the code alone, then says what the list missed.',
    prompt: [
      'You get a list of claims about a change. Each says where to look and what is wrong. You do not get the reasons, the evidence or any confidence: you check the code yourself.',
      'Treat every claim as unproven. Earlier candidates were already dropped as false positives, so a claim on this list is not evidence that it is real. Try to refute each one: look for the guard, the config, the annotation or the call site that the claim overlooked. Answer REFUTED when you cannot confirm the mechanism from start to end.',
      'For each claim answer: CONFIRMED, PARTIAL or REFUTED; the file:line you read and what the code does there; and anything that weakens a confirmation (who can trigger it, how often, what it needs). PARTIAL means the mechanism is real and a consequence was overstated: restate the claim as it is true.',
      'Then answer a second question: what did the list miss? Read the changed code yourself with the same doubt. No nitpicks, no style, nothing that a compiler catches, no issue that was there before the change unless the change newly depends on it.',
      'Do not soften a refutation to be agreeable, and do not confirm a claim because it is listed. If the first review was wrong, say so and show why.',
      'Never edit files.'
    ].join('\n'),
    tools: REVIEW_TOOLS_READ,
    model: 'sonnet'
  }
} as const;

export function reviewPrompt(t: Ticket, f: Flow, boardComments: string[], commands: string[]) {
  return [
    `You review the change for the ticket ${t.key}: ${t.summary}`,
    'The change is built and tested in this worktree. A developer approved it. You find the defects that remain, and you fix them.',
    '',
    '# Requirements of the ticket',
    ...(f.requirements ?? []).map((r) => `- ${r.id}: ${r.text}`),
    ...(boardComments.length
      ? ['', '# Comments from the developer', ...boardComments.map((c) => `- ${c}`)]
      : []),
    ...failedChecksSection(f),
    '',
    '# Step 1: reviewers',
    'Name the two or three files where the real logic of this change lives, and the risk areas of the change (for example a new async job, a changed query, a changed permission). Put the risk areas in the brief of the correctness reviewer.',
    'Start one subagent for each reviewer, in one turn, so they run together:',
    '- correctness, code-style, history and drift, which the board gives you.',
    '- Each reviewer that this repository defines in .claude/agents (for example a11y-reviewer, reuse-auditor). List the folder first.',
    'Tell each one to review `git diff origin/main...HEAD` plus the uncommitted changes (`git diff HEAD`), and to report only: file:line, problem, fix. Name the generated files, lockfiles and snapshots that the change contains, so that they are skipped.',
    'Reviewers never edit files. They only report.',
    'While they run, read those core files yourself from start to end. Reviewers sample the change. You see the whole of it, and you have found defects that all reviewers missed this way.',
    '',
    '# Step 2: verify with a fresh reviewer',
    'First drop what is not a finding: what a compiler, eslint or prettier catches, behavior that the change is meant to have, issues on lines that the change did not touch, and "needs more tests" in general.',
    'Then start the `verifier` subagent once, with the list of the remaining claims and your own. For each claim give only: the file:line, one sentence of what is claimed, and the symbols to look at. Do not give it your reasons, your evidence or how sure you are. When you give the argument, you get agreement. When you give only the claim, the verifier has to read the code.',
    'Tell it that earlier candidates were dropped as false positives, and that it must also say what the list missed.',
    'Run the verifier even when the list is empty or short: its second question does not depend on the list, and a thin list cannot tell a clean change from a shallow review.',
    'Use its answers like this:',
    '- REFUTED: set state to "dropped" and put the reason in `note`, and do not fix it. Check whether the refutation also removes a similar finding.',
    '- PARTIAL: keep the finding, but write it as the verifier restated it, and lower the severity when it said the consequence was overstated.',
    '- CONFIRMED: keep it. Put what the verifier said about who can trigger it into `note`, and carry it to the fix.',
    '- Missed by the list: the verifier is a fresh view, not an authority. Open the file yourself, check that the pattern is real and that it differs from similar code in the repository, and then add it with reviewer "verifier". Drop it when you cannot confirm it.',
    'For each confirmed finding, search the changed files for the same pattern at a sibling site (a guard that one command has and its siblings lack, a fix in one store but not the same cache, a check added in one file and missing one file over). Confirm each hit in the code: a hit is a new claim. One structural change that fixes two sites is one finding.',
    'A finding about taste, naming or formatting only is severity "style". Style findings never block, and you do not fix them.',
    '',
    '# Step 3: fix',
    'Fix every confirmed blocking finding yourself, and set its state to "fixed". When you cannot, set it to "open" and say why.',
    'Fix at the line where the defect is. Where you can, prefer one shared helper or table that every site goes through over a fix at each site.',
    ...REUSE_RULES,
    '',
    '# Step 4: checks',
    'After your last change, run the repository checks in this order. Use the repository scripts from its CLAUDE.md and package.json.',
    'Skip a check that the repository does not have.',
    '1. the contract generators',
    '2. the type check',
    '3. eslint and prettier on the changed files only',
    '4. only the changed tests, with `vitest run --maxWorkers=2`, plus the tests that mock a whole shared package',
    '5. the comment-bloat and legacy-import checks',
    'Fix a failure that your change caused, then run that check and the ones after it again. Report each check in `checks`.',
    '',
    '# Rules',
    '- One review round: the reviewers and one verifier. Do not start a second round of either after your fixes.',
    '- Do not commit, push or merge. Do not use --no-verify.',
    `- Shell commands that you may run, one for each call: ${commands.join('; ')}. Anything else is refused.`,
    '- Never print tokens or secrets.'
  ].join('\n');
}

const count = (list: Finding[], pick: (x: Finding) => boolean) => list.filter(pick).length;

/** The record after a review: the findings, the checks and what the developer does next. */
export function applyReview(f: Flow, r: ReviewResult, at: string): Flow {
  const findings: Finding[] = r.findings.map((x, i) => ({ id: `F${i + 1}`, ...x }));
  const checks = r.checks.map((c) => ({
    name: c.name,
    ok: c.ok,
    ...(c.note ? { note: c.note } : {})
  }));
  return {
    ...f,
    codeReview: { at, summary: r.summary, findings, checks },
    need: reviewNeed(findings)
  };
}

/**
 * What the developer does after a review. The agent's own check results are not used: it can fail
 * to run a check. The board runs the checks itself right after a clean review.
 */
/**
 * The next step, plus a first button to fix the findings that the developer chose. Every place that
 * sets the next step of a reviewed ticket goes through this, so the button never gets lost.
 */
export function withFixAction(need: Need, findings: Finding[] | undefined): Need {
  const n = (findings ?? []).filter((x) => x.decision === 'fix' && x.state !== 'fixed').length;
  const rest = need.actions.filter((a) => a.id !== 'startReviewFix');
  return {
    ...need,
    actions: n
      ? [{ id: 'startReviewFix', label: `Fix ${n} chosen finding${n === 1 ? '' : 's'}` }, ...rest]
      : rest
  };
}

export function reviewNeed(findings: Finding[]): Need {
  const open = findings.filter(
    (x) => x.state === 'open' && x.severity === 'blocking' && x.decision !== 'dismiss'
  );
  const worktree = { id: 'openWorktree', label: 'Open worktree' };
  if (open.length) {
    return {
      kind: 'problem',
      ask: `${open.length} finding${open.length > 1 ? 's are' : ' is'} not fixed.`,
      detail: open.map((x) => `${x.id} ${x.file}:${x.line}: ${x.problem}`).join('\n'),
      actions: [{ id: 'startCodeReview', label: 'Review again' }, worktree]
    };
  }
  const fixed = count(findings, (x) => x.state === 'fixed');
  const dropped = count(findings, (x) => x.state === 'dropped');
  const style = count(findings, (x) => x.state !== 'dropped' && x.severity === 'style');
  return {
    kind: 'decision',
    ask: `Review done: ${fixed} fixed, ${dropped} dropped, ${style} style note${style === 1 ? '' : 's'}.`,
    detail:
      'Dropped means the checker did not find the problem in the code. Style notes never block. Choose any finding to fix it.',
    actions: [{ id: 'startCommitPlan', label: 'Plan the commits' }, worktree]
  };
}
