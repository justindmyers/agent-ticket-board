import { mdSections } from './adf-md';
import { STAGES } from './look';
import type { Flow, Ticket } from './types';

// Design in Claude: the board writes a design brief for the ticket and opens a Claude Code chat with
// `/design` and a pointer to it. Claude Design makes the artifact there, with the team's design
// system; the developer iterates on its canvas and hands the result to Claude Code from the same
// session. The board runs no design agent of its own.

export type DesignBriefContext = {
  /** Files that the developer put in the ticket's design reference folder: mockups, screenshots. */
  reference: { dir: string; files: string[] };
  /** Files that the ticket's work changed so far, relative to the worktree. */
  changed: string[];
  /** The developer's comments on the board. */
  comments: string[];
  /** The repository's Claude Design design system, by name. */
  designSystem: string | null;
  /** The artifact that an earlier design run published, when the developer saved its link. */
  link: string | null;
  /** The command that saves the artifact link on the board: node and the board CLI. */
  board: string;
};

const list = (title: string, lines: string[]) =>
  lines.length ? ['', `## ${title}`, '', ...lines] : [];

/** The design brief: what to design, what exists, and the references to follow. */
export function designBrief(t: Ticket, f: Flow | null, c: DesignBriefContext): string {
  // One block, with a blank line between the sections of the description.
  const description = mdSections(t.description)
    .map((s) => (s.title ? `### ${s.title}\n\n${s.md}` : s.md))
    .join('\n\n');
  const stage = f ? (STAGES.find((s) => s.id === f.stage)?.label ?? f.stage) : 'not started';
  return [
    `# Design brief: ${t.key}: ${t.summary}`,
    '',
    `Board stage: ${stage}.${f?.worktree ? ` Worktree: ${f.worktree}.` : ''}`,
    '',
    'Design the screens of this ticket in Claude Design, with the team design system, so they look',
    'like the real product. The developer iterates on the canvas, then builds from the design here.',
    ...(c.designSystem
      ? [
          '',
          `Use the design system "${c.designSystem}". Build from its components and tokens. Where it`,
          'has no component for something, reuse the code that the ticket already has (below) before',
          'you invent one.'
        ]
      : []),
    ...list(
      'Published design',
      c.link
        ? [
            `An earlier design of this ticket is published at ${c.link}.`,
            'Open it and continue from it. Do not start over unless the developer asks for it.'
          ]
        : []
    ),
    ...list('Ticket', description ? [description] : []),
    ...list(
      'Requirements from the plan',
      (f?.requirements ?? []).map((r) => `- ${r.id}: ${r.text}`)
    ),
    ...list(
      'References to follow',
      c.reference.files.length
        ? [
            `In ${c.reference.dir}. Where a reference and the ticket text differ, the reference wins.`,
            '',
            ...c.reference.files.map((p) => `- ${p}`)
          ]
        : []
    ),
    ...list(
      'Code that the ticket already has',
      c.changed.length
        ? [
            'Build on these where the design shows the same thing:',
            '',
            ...c.changed.slice(0, 80).map((p) => `- ${p}`)
          ]
        : []
    ),
    ...list(
      'Comments from the developer',
      c.comments.map((x) => `- ${x}`)
    ),
    ...list('When the design is published', [
      `Save its link on the board, so the ticket can open it later: \`${c.board} design-link ${t.key} <url>\``,
      'Do this each time a new artifact URL exists.'
    ]),
    ''
  ].join('\n');
}

/** The prompt of the new chat: Claude Code's `/design` with a short brief and the file. */
export const designChatPrompt = (t: Pick<Ticket, 'key' | 'summary'>, file: string) =>
  `/design ${t.key}: ${t.summary}. Read the brief in ${file} first, and follow its references.`;
