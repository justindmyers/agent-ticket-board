import { rename, rm } from 'node:fs/promises';
import * as vscode from 'vscode';
import {
  callService,
  ENV_FILE,
  ensureService,
  PENDING_CHAT_FILE,
  readJson,
  writeJson
} from '@agent-ticket-board/core';

// Continue in chat: the service writes the ticket's handoff file; a new Claude Code chat opens in the
// ticket's worktree with a prompt that points at it. The developer reads the prompt and sends it.
// A worktree that is not open in this window opens in a new window; the extension there opens the
// chat when it starts or gets focus, from the pending handoff file (VS Code's global state is not
// shared live between windows, so a window that is already running would never see it).

type Handoff = { file: string; prompt: string; folder: string | null };
type Pending = { folder: string; prompt: string; at: number };

/** A pending chat older than this is stale: the new window did not start the extension in time. */
const PENDING_MS = 2 * 60_000;

const same = (a: string, b: string) => vscode.Uri.file(a).fsPath === vscode.Uri.file(b).fsPath;
const openHere = (folder: string) =>
  (vscode.workspace.workspaceFolders ?? []).some((w) => same(w.uri.fsPath, folder));

/** Opens a new Claude Code chat with the prompt in its box. */
async function openChat(prompt: string) {
  try {
    await vscode.commands.executeCommand('claude-vscode.primaryEditor.open', undefined, prompt);
  } catch {
    await vscode.env.openExternal(
      vscode.Uri.parse(`vscode://anthropic.claude-code/open?prompt=${encodeURIComponent(prompt)}`)
    );
  }
}

/** A notice with a spinner while a slow step runs: the buttons gave no sign that anything started. */
const working = <T>(title: string, task: () => Promise<T>): Promise<T> =>
  Promise.resolve(
    vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, task)
  );

/** The Chat button: hands the ticket to a new Claude Code chat in its worktree. */
export function continueInChat(key: string) {
  return working(`${key}: opening a Claude Code chat…`, () => chatFrom(`/tickets/${key}/handoff`));
}

/** The Design button: a new Claude Code chat with `/design` and the ticket's design brief. */
export function designInClaude(key: string) {
  return working(`${key}: writing the design brief and opening Claude Code…`, () =>
    chatFrom(`/tickets/${key}/design`)
  );
}

/** Asks the service for a prompt and its folder, and opens the chat there. */
async function chatFrom(path: string) {
  const env = await readJson<{ node: string; atb: string } | null>(ENV_FILE, null);
  if (!env) {
    throw new Error(
      'The board CLI is not installed. Run `pnpm install-local` in the board repository.'
    );
  }
  const h = (await callService(await ensureService(env.atb, env.node), path, {})) as Handoff;
  if (!h.folder || openHere(h.folder)) {
    return openChat(h.prompt);
  }
  await writeJson(PENDING_CHAT_FILE, {
    folder: h.folder,
    prompt: h.prompt,
    at: Date.now()
  } satisfies Pending);
  await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(h.folder), {
    forceNewWindow: true
  });
}

/** On start and on focus: opens the chat that another window handed to this worktree. */
export async function openPendingChat() {
  const p = await readJson<Pending | null>(PENDING_CHAT_FILE, null);
  if (!p || !openHere(p.folder) || !vscode.workspace.workspaceFolders?.length) {
    return;
  }
  // Claim it by renaming: when two windows share the folder, only one rename succeeds.
  const claimed = `${PENDING_CHAT_FILE}.${process.pid}`;
  try {
    await rename(PENDING_CHAT_FILE, claimed);
  } catch {
    return;
  }
  await rm(claimed, { force: true });
  if (Date.now() - p.at < PENDING_MS) {
    await working('Opening the Claude Code chat from the board…', () => openChat(p.prompt));
  }
}
