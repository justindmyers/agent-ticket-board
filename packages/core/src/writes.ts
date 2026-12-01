// Writes to the backend during Testing. The plan lists every write that a test must make; moving the
// ticket to Testing approves the list. The test browser lets only those through.

export type Write = { method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; why: string };

/**
 * Writes that every test run may make, from the config: lines like `PUT /admin/companies/:org/users/:user`.
 * They change the session, not the data of the ticket (switching the organization, say). A line that is
 * not a method and a path is left out.
 */
export function standingWrites(lines: string[]): Write[] {
  return lines.flatMap((l) => {
    const m = /^\s*(POST|PUT|PATCH|DELETE)\s+(\/\S*)\s*$/i.exec(l);
    return m
      ? [
          {
            method: m[1]!.toUpperCase() as Write['method'],
            path: m[2]!,
            why: 'Allowed in every test run'
          }
        ]
      : [];
  });
}

/**
 * A regular expression source for a request path: `:name`, `{name}` and `<name>` segments match one
 * segment. It matches at the end of the path, so a proxy prefix (like /api-proxy/) does not matter.
 */
export function writePattern(path: string) {
  const parts = path
    .replace(/[?#].*$/, '')
    .split('/')
    .map((s) =>
      /^(:\w+|\{\w+\}|<\w+>)$/.test(s) ? '[^/]+' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    );
  return `${parts.join('/')}(?:[?#].*)?$`;
}
