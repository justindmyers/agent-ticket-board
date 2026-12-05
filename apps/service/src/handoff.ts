import { existsSync, readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import {
  applyHandback,
  chatPrompt,
  designBrief,
  designChatPrompt,
  handoffText,
  type Flow,
  type Ticket
} from '@agent-ticket-board/core';

// Continue in chat, on the service side: the handoff file for a new Claude Code chat, and the
// hand-back from that chat.

export type HandoffInput = {
  ticket: Ticket;
  flow: Flow;
  comments: string[];
  /** The ticket's folder in the board's home. */
  dir: string;
  /** The command that runs the board's CLI. */
  atb: string;
};

/** Writes the handoff file. Returns it, the prompt for the new chat, and the folder to open it in. */
export async function writeHandoff(i: HandoffInput) {
  const file = join(i.dir, 'handoff.md');
  const transcript = i.flow.run?.id
    ? join(i.dir, 'runs', i.flow.run.id, 'messages.jsonl')
    : undefined;
  await mkdir(i.dir, { recursive: true });
  await writeFile(
    file,
    handoffText(i.ticket, i.flow, { atb: i.atb, transcript, comments: i.comments })
  );
  return { file, prompt: chatPrompt(i.ticket.key, file), folder: i.flow.worktree ?? null };
}

/** The record after the chat hands the ticket back. */
export function handback(f: Flow | null, body: unknown, at: string) {
  if (!f) {
    throw new Error('This ticket has no agent record. Start it on the board first.');
  }
  const b = (body ?? {}) as { summary?: unknown; replan?: unknown };
  return applyHandback(f, String(b.summary ?? ''), b.replan === true, at);
}

/** The files of a folder and its subfolders, relative to it. A mockup's runtime scripts are left out. */
function filesIn(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'vendor' || e.name === 'node_modules') {
        continue;
      }
      const p = join(d, e.name);
      if (e.isDirectory()) {
        walk(p);
      } else if (!/\.(js|mjs|map|zip)$/.test(e.name)) {
        out.push(relative(dir, p));
      }
    }
  };
  walk(dir);
  return out.sort();
}

export type DesignInput = {
  ticket: Ticket;
  flow: Flow | null;
  comments: string[];
  /** The ticket's folder in the board's home. */
  dir: string;
  /** The files that the ticket's work changed so far. */
  changed: string[];
  /** The folder to open the chat in when the ticket has no worktree: the repository. */
  repo: string | null;
  designSystem: string | null;
  link: string | null;
  /** The node and CLI command of the board. */
  board: string;
};

/**
 * Design in Claude: writes the design brief and returns the `/design` prompt for a new Claude Code
 * chat, and the folder to open it in. The reference folder is made, so the developer can drop a
 * mockup there for the next brief.
 */
export async function writeDesignBrief(i: DesignInput) {
  const refDir = join(i.dir, 'design', 'reference');
  await mkdir(refDir, { recursive: true });
  const file = join(i.dir, 'design-brief.md');
  await writeFile(
    file,
    designBrief(i.ticket, i.flow, {
      reference: { dir: refDir, files: filesIn(refDir) },
      changed: i.changed,
      comments: i.comments,
      designSystem: i.designSystem,
      link: i.link,
      board: i.board
    })
  );
  return {
    file,
    prompt: designChatPrompt(i.ticket, file),
    folder: i.flow?.worktree ?? i.repo,
    reference: refDir
  };
}
