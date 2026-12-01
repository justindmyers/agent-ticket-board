/** What a failed command shows on the ticket: a short title and the output as readable text. */
const TAIL_LINES = 12;
const TAIL_CHARS = 1200;

/** The name of the script a shell command runs ("check-new-component-tests"), else its first line. */
function titleOf(cmd: string): string {
  const script = /[\w./-]*?([\w-]+)\.(?:mjs|cjs|js|ts|sh)\b/.exec(cmd)?.[1];
  if (script) {
    return script;
  }
  const line = cmd.split('\n').find((l) => l.trim() && !l.trim().startsWith('#')) ?? cmd;
  const one = line.trim().replace(/\s+/g, ' ');
  return one.length > 60 ? `${one.slice(0, 57).trimEnd()}…` : one;
}

/** The reason of a hook that blocked: `{"decision":"block","reason":"…"}` becomes the reason alone. */
function hookReason(out: string): string | null {
  try {
    const j: unknown = JSON.parse(out);
    const reason = (j as { reason?: unknown } | null)?.reason;
    return typeof reason === 'string' && reason.trim() ? reason.trim() : null;
  } catch {
    return null;
  }
}

/** The end of command output, which is where the error is. */
export function outputTail(out: string): string {
  return out.trim().split('\n').slice(-TAIL_LINES).join('\n').slice(-TAIL_CHARS);
}

export function describeFailure(cmd: string, out: string): { ask: string; detail: string } {
  const text = out.trim();
  const reason = hookReason(text);
  return {
    ask: `${titleOf(cmd)} failed.`,
    detail: reason ? reason.slice(0, TAIL_CHARS * 2) : outputTail(text)
  };
}
