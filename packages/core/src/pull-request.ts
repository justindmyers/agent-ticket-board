import { DESCRIPTION_MAX } from './commits';
import type { Flow, PrPlan, Push } from './types';

// The draft pull request of a ticket. The board makes a draft only, with a title that follows the
// rule of the commits and a body from the repository's own template. The developer sees the title,
// the body and the screenshots first, and approves exactly that.

export const DEFAULT_TEMPLATE =
  '## Description\n\n## What type of change is this?\n\n- [ ] Feature\n- [ ] Bug Fix\n- [ ] Refactor\n\n## Jira Ticket(s)\n\n## Validation Steps\n';

// A commit has no key. The title of a pull request has one.
const TITLE = /^([a-z0-9-]+)\(([a-z0-9-]+)\): (.+?)(?: \(([A-Z][A-Z0-9]*-\d+)\))?$/;

/** The parts of `type(scope): description (KEY)`, or null. */
export function parseTitle(title: string) {
  const m = TITLE.exec(title.trim());
  return m ? { type: m[1]!, scope: m[2]!, description: m[3]!, key: m[4] ?? null } : null;
}

/** What is wrong with the title, or null. The rule is the one of the commits. */
export function prTitleProblem(title: string, key: string): string | null {
  const t = parseTitle(title);
  if (!t) {
    return `The title must be type(scope): description (${key}).`;
  }
  if (t.key !== key) {
    return `The title must end with the key of this ticket: (${key}).`;
  }
  if (!/^[a-z0-9`@(]/.test(t.description)) {
    return `The description must start with a lowercase letter: ${title}`;
  }
  if (t.description.length > DESCRIPTION_MAX) {
    return `The description is ${t.description.length} characters. The limit is ${DESCRIPTION_MAX}, without the type, the scope and the key.`;
  }
  if (t.description.trim().endsWith('.')) {
    return 'The title must not end with a period.';
  }
  return null;
}

/** The ticket summary as the description of a title: lowercase start, no period, at most the limit. */
export function summaryDescription(summary: string): string | null {
  let d = summary.replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
  if (!d) {
    return null;
  }
  // The rule wants a lowercase start, so a first word such as `URL` becomes `url`.
  d = d.replace(/^[A-Z][A-Za-z0-9]*/, (w) =>
    /^[A-Z0-9]+$/.test(w) ? w.toLowerCase() : w[0]!.toLowerCase() + w.slice(1)
  );
  if (d.length > DESCRIPTION_MAX) {
    const cut = d.slice(0, DESCRIPTION_MAX + 1);
    const at = cut.lastIndexOf(' ');
    d = (at > DESCRIPTION_MAX / 2 ? cut.slice(0, at) : d.slice(0, DESCRIPTION_MAX)).replace(
      /[\s,;:-]+$/,
      ''
    );
  }
  return /^[a-z0-9`@(]/.test(d) ? d : null;
}

/** Which type names the whole change, when the commits of the area differ. */
const TYPE_RANK = ['fix', 'feat'];

/**
 * The title of the pull request: `type(scope): description (KEY)`. The scope is the area with the most
 * commits. When the areas tie, the last area wins: the supporting changes come first and the main
 * change last. The type is the one that names the change: `fix`, then `feat`, then the first commit's.
 * The description is the ticket summary. Without a usable summary it is the description of the first
 * commit of the area, which is often a supporting change, so pass the summary.
 */
export function prTitle(
  commits: { title: string }[],
  key: string,
  summary?: string | null
): string | null {
  const parsed = commits
    .map((c) => ({ title: c.title, t: parseTitle(c.title) }))
    .filter((c) => c.t && (!c.t.key || c.t.key === key));
  if (!parsed.length) {
    return null;
  }
  const groups = new Map<string, typeof parsed>();
  for (const c of parsed) {
    const g = groups.get(c.t!.scope) ?? [];
    g.push(c);
    groups.set(c.t!.scope, g);
  }
  let best: typeof parsed = [];
  for (const g of groups.values()) {
    if (g.length >= best.length) {
      best = g;
    }
  }
  const description = summary ? summaryDescription(summary) : null;
  if (!description) {
    // No usable summary: the first commit of the area, with the key that a commit does not have.
    const first = best[0]!;
    return first.t!.key ? first.title : `${first.title} (${key})`;
  }
  const type =
    TYPE_RANK.map((r) => best.find((c) => c.t!.type === r)?.t!.type).find(Boolean) ??
    best[0]!.t!.type;
  return `${type}(${best[0]!.t!.scope}): ${description} (${key})`;
}

/** Which box of the template each commit type ticks. */
const KIND: [RegExp, RegExp][] = [
  [/^feat$/, /feature/i],
  [/^fix$/, /bug/i],
  [/^refactor$/, /refactor/i],
  [/^(ci|build|chore)$/, /ci\/cd|chore|build/i]
];

export type BodyFacts = {
  key: string;
  jiraUrl: string | null;
  commits: { title: string }[];
  /** Two or three sentences on the feature or the fix, for the reviewers. */
  intro?: string;
  /** Each requirement with its result. */
  checks: { text: string; ok: boolean; data?: 'real' | 'fake' | 'none' }[];
  /** A few screenshots, one for each view. They go under the list, not under each requirement. */
  shots: PrShot[];
};

/** A screenshot in the body. With a `size`, it goes in a table of its view and theme. */
export type PrShot = {
  ref: string;
  alt: string;
  /** The requirement text the view belongs to, and the theme: they head the table. */
  title?: string;
  theme?: string;
  size?: 'laptop' | 'ultrawide' | 'mobile';
};

/** The most screenshots on a pull request. A reviewer needs the views, not every size of each. */
export const MAX_SHOTS = 6;

const SHOT_NAME = /^(.*)-(light|dark)-(\d+)x\d+(\.\w+)$/;

/** The size of a screenshot, by its width: laptop, ultrawide or mobile. */
export const sizeOf = (width: number) =>
  width >= 2000 ? 'ultrawide' : width <= 500 ? 'mobile' : 'laptop';

export type PickedShot = { path: string; alt: string } & Pick<PrShot, 'title' | 'theme' | 'size'>;

/**
 * The screenshots for the pull request: the first view of each requirement, once, at the three
 * sizes (laptop, ultrawide, mobile), each in the light and the dark theme. A view that many requirements show counts
 * once. No more than `max` views. A file that does not name a theme and a size stands alone.
 */
export function pickShots(
  sets: { text: string; shots: string[] }[],
  max = MAX_SHOTS
): PickedShot[] {
  const out: PickedShot[] = [];
  const seen = new Set<string>();
  for (const s of sets) {
    const first = s.shots[0];
    const view = first ? (SHOT_NAME.exec(first)?.[1] ?? first) : '';
    if (!first || seen.has(view) || seen.size >= max) {
      continue;
    }
    seen.add(view);
    const mine = s.shots.filter((p) => (SHOT_NAME.exec(p)?.[1] ?? p) === view);
    for (const p of mine) {
      const m = SHOT_NAME.exec(p);
      const size = m ? ` (${sizeOf(Number(m[3]))}, ${m[2]})` : '';
      out.push({
        path: p,
        alt: `${s.text.slice(0, 100 - size.length)}${size}`,
        ...(m ? { title: s.text, theme: m[2]!, size: sizeOf(Number(m[3])) } : {})
      });
    }
  }
  return out;
}

const without = (title: string, key: string) => title.replace(new RegExp(`\\s*\\(${key}\\)$`), '');

/**
 * The description: a short text for the reviewers, then the commits. The text is `intro`, written for
 * them by the commit plan. The developer's note of the plan is not used: it speaks to the developer
 * ("I did not read ...") and is old once the commits change. Without an intro: the commits alone.
 */
function description(x: BodyFacts) {
  const lines = x.commits
    .filter((c) => !/^Merge /.test(c.title))
    .map((c) => `- ${without(c.title, x.key)}`)
    .join('\n');
  return [x.intro?.trim(), lines].filter(Boolean).join('\n\n');
}

function types(x: BodyFacts, body: string) {
  const used = x.commits.map((c) => parseTitle(c.title)?.type).filter((t): t is string => !!t);
  return body
    .split('\n')
    .map((line) => {
      const box = /^- \[[ x]\] (.+)$/.exec(line);
      if (!box) {
        return line;
      }
      const tick = used.some((t) =>
        KIND.some(([type, label]) => type.test(t) && label.test(box[1]!))
      );
      return tick ? `- [x] ${box[1]}` : line;
    })
    .join('\n');
}

const SIZES: { size: NonNullable<PrShot['size']>; label: string }[] = [
  { size: 'laptop', label: 'Laptop' },
  { size: 'ultrawide', label: 'Ultrawide' },
  { size: 'mobile', label: 'Mobile' }
];

const image = (s: PrShot) => `![${s.alt.replace(/[|\n]/g, ' ')}](${s.ref})`;

/**
 * The screenshots as Markdown. The ones with a size go in one table for each view: one column for
 * each size and one row for each theme, so that many screenshots stay short. A screenshot without
 * a size is an image.
 */
function shotMarkdown(shots: PrShot[]): string {
  const blocks: (string | PrShot[])[] = [];
  const tables = new Map<string, PrShot[]>();
  for (const s of shots) {
    if (!s.size) {
      blocks.push(image(s));
      continue;
    }
    const key = s.title ?? '';
    const group = tables.get(key);
    if (group) {
      group.push(s);
    } else {
      const fresh = [s];
      tables.set(key, fresh);
      blocks.push(fresh);
    }
  }
  return blocks
    .map((b) => {
      if (typeof b === 'string') {
        return b;
      }
      const cols = SIZES.filter((c) => b.some((g) => g.size === c.size));
      const themes = [...new Set(b.map((g) => g.theme ?? ''))];
      const label = (t: string) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : '');
      const rows = themes.map((t) => {
        const cells = cols.map((c) => {
          const shot = b.find((g) => g.size === c.size && (g.theme ?? '') === t);
          return shot ? image(shot) : '';
        });
        return `| ${[label(t), ...cells].join(' | ')} |`;
      });
      const title = b[0]!.title?.trim().replace(/[|\n]/g, ' ');
      return [
        title ? `**${title}**\n` : '',
        `|  | ${cols.map((c) => c.label).join(' | ')} |`,
        `| :-: | ${cols.map(() => ':-------:').join(' | ')} |`,
        ...rows
      ]
        .join('\n')
        .trimStart();
    })
    .join('\n\n');
}

function validation(x: BodyFacts) {
  const list = x.checks
    .map(
      (c) =>
        `- [${c.ok ? 'x' : ' '}] ${c.text}${c.data === 'fake' ? ' (tested with mocked data)' : ''}`
    )
    .join('\n');
  const shots = shotMarkdown(x.shots);
  return [list, shots].filter(Boolean).join('\n\n');
}

/** The body: the template of the repository, with each part filled from the record. */
export function prBody(template: string | null, x: BodyFacts): string {
  const parts = (template?.trim() ? template : DEFAULT_TEMPLATE)
    .replace(/\r\n/g, '\n')
    .split(/^(?=## )/m);
  return (
    parts
      .map((part) => {
        const heading = /^## (.*)$/m.exec(part)?.[1] ?? '';
        const rest = part.replace(/^## .*\n?/, '').replace(/^\n+/, '');
        const fill = (text: string) =>
          `## ${heading}\n\n${text.trim() ? text.trim() + '\n' : ''}\n`;
        if (/description/i.test(heading)) {
          return fill(description(x));
        }
        if (/type of change/i.test(heading)) {
          return fill(types(x, rest));
        }
        if (/jira|ticket/i.test(heading)) {
          return fill(x.jiraUrl ? `[${x.key}](${x.jiraUrl})` : x.key);
        }
        if (/validation|test/i.test(heading)) {
          return fill(validation(x) || rest);
        }
        return part;
      })
      .join('')
      .trimEnd() + '\n'
  );
}

/** Why there is no draft pull request now, or null. */
export function prProblem(
  f: Flow,
  now: { branch: string | null; head: string; base: string },
  existing: boolean
): string | null {
  const p: Push | undefined = f.push;
  if (!p?.pushedAt) {
    return 'Push the branch first. A pull request needs the branch on origin.';
  }
  if (!now.branch || now.branch === now.base) {
    return `The worktree is not on the branch of the ticket (${p.branch}).`;
  }
  if (now.branch !== p.branch) {
    return `The worktree is on ${now.branch}, but the push was ${p.branch}.`;
  }
  if (now.head !== p.head) {
    return 'The branch changed after the push. The pull request would not hold the new commits. Push them first.';
  }
  if (existing) {
    return 'This branch has a pull request already.';
  }
  return null;
}

/** The record that shows the pull request, with the buttons to make it or update it, or to show it again. */
/** True when the note is about the pull request: a change of the plan may replace it. */
const aboutPr = (need: Flow['need']) =>
  !need ||
  need.actions.some((a) => a.id === 'createPr' || a.id === 'showPr') ||
  /^The (draft )?pull request is (open|updated)/.test(need.ask);

/**
 * The record with a plan. With `quiet`, the board built the plan by itself: it replaces the note only
 * when the note is empty or about the pull request, so that a problem or a question stays on top.
 */
export function planPrFlow(f: Flow, plan: Omit<PrPlan, 'at'>, at: string, quiet = false): Flow {
  const next = planPrFlowLoud(f, plan, at);
  return quiet && !aboutPr(f.need) ? { ...next, need: f.need! } : next;
}

/** The record when the pending update turns out to match what GitHub has: nothing is left to send. */
export function dropPendingPr(f: Flow): Flow {
  const plan = { ...f.prPlan! };
  delete plan.update;
  const out: Flow = { ...f, prPlan: plan };
  if (f.need?.actions.some((a) => a.id === 'createPr')) {
    delete out.need;
  }
  return out;
}

function planPrFlowLoud(f: Flow, plan: Omit<PrPlan, 'at'>, at: string): Flow {
  const n = plan.attach.length;
  const shots = n ? ` ${n} screenshot${n === 1 ? '' : 's'} go with it.` : '';
  // The screenshots are older than the code. The way to new ones is to test again, so the banner has it.
  const none = !!plan.stale && n === 0;
  const test = plan.stale ? [{ id: 'startTesting', label: 'Test again for new screenshots' }] : [];
  const noShots = none ? ' No screenshots go with it: they are older than the code.' : '';
  return {
    ...f,
    prPlan: { ...plan, at },
    need: plan.update
      ? {
          kind: 'decision',
          ask: `Ready to update the draft pull request ${plan.url}.`,
          detail: `The title and the body below replace the ones on GitHub. The title is: ${plan.title}${shots}${noShots}`,
          actions: [
            ...test,
            {
              id: 'createPr',
              label: none ? 'Update without screenshots' : 'Update the pull request'
            },
            { id: 'showPr', label: 'Build the preview again' },
            { id: 'openWorktree', label: 'Open worktree' }
          ]
        }
      : {
          kind: 'decision',
          ask: `Ready to create a draft pull request from ${plan.head} into ${plan.base}.`,
          detail: `It is a draft. The title is: ${plan.title}${shots}${noShots}`,
          actions: [
            ...test,
            {
              id: 'createPr',
              label: none ? 'Create without screenshots' : 'Create the draft pull request'
            },
            { id: 'showPr', label: 'Build the preview again' },
            { id: 'openWorktree', label: 'Open worktree' }
          ]
        }
  };
}

/** The record after GitHub made the draft, or updated it. */
export function madePrFlow(f: Flow, url: string, at: string, warning?: string): Flow {
  const plan = f.prPlan!;
  const updated = !!plan.update;
  const rest: PrPlan = { ...plan };
  delete rest.update;
  return {
    ...f,
    prPlan: {
      ...rest,
      url,
      ...(plan.fingerprint ? { sent: plan.fingerprint } : {}),
      ...(updated ? { updatedAt: at } : { createdAt: at }),
      ...(updated && !plan.createdAt ? { createdAt: at } : {}),
      ...(warning ? { warning } : {})
    },
    need: {
      kind: 'decision',
      ask: updated
        ? `The pull request is updated: ${url}`
        : `The draft pull request is open: ${url}`,
      detail:
        warning ??
        (plan.stale
          ? STALE_DETAIL
          : 'It is a draft. Mark it ready for review on GitHub when you are ready.'),
      actions: plan.stale ? [TEST_AGAIN, OPEN_WORKTREE] : [OPEN_WORKTREE]
    }
  };
}

const TEST_AGAIN = { id: 'startTesting', label: 'Test again for new screenshots' };
const OPEN_WORKTREE = { id: 'openWorktree', label: 'Open worktree' };
const STALE_DETAIL =
  'It has no current screenshots: the code changed after them. Test again, and the board offers the update with new ones.';

function staleNeed(plan: PrPlan): NonNullable<Flow['need']> {
  return {
    kind: 'decision',
    ask: `The pull request is up to date: ${plan.url}`,
    detail: STALE_DETAIL,
    actions: [TEST_AGAIN, OPEN_WORKTREE]
  };
}

/**
 * The pull request is up to date, but its screenshots are older than the code, or are not any more.
 * Returns the new record, or null when nothing changes. The banner leads to Testing.
 */
export function noteStalePr(f: Flow, stale: boolean): Flow | null {
  const plan = f.prPlan;
  // The flag is set already, but the banner is gone (a run that was stopped took it away): put it back.
  if (plan && stale && plan.stale && !f.need) {
    return { ...f, need: staleNeed(plan) };
  }
  if (!plan || !!plan.stale === stale) {
    return null;
  }
  if (stale) {
    return {
      ...f,
      prPlan: { ...plan, stale: true },
      need: aboutPr(f.need) ? staleNeed(plan) : f.need!
    };
  }
  const rest: PrPlan = { ...plan };
  delete rest.stale;
  const out: Flow = { ...f, prPlan: rest };
  if (
    f.need?.actions.some((a) => a.id === 'startTesting') &&
    !f.need.actions.some((a) => a.id === 'createPr')
  ) {
    delete out.need;
  }
  return out;
}

/** The address in the output of `gh pr create`, or null. */
export const prUrlOf = (out: string) =>
  /https:\/\/github\.com\/[^\s]+\/pull\/\d+/.exec(out)?.[0] ?? null;
