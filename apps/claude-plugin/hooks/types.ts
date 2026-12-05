import type { AgentKind, TrackerState } from './look.gen';

// The JSON shapes that the `atb` CLI prints (`atb sprint`, `atb ticket <KEY>`).
export type Agent = {
  stage: string;
  stageLabel: string;
  kind: AgentKind;
  closed?: string;
  ask?: string;
  detail?: string;
  action?: { id: string; label: string };
  progress?: string;
} | null;

export type Row = {
  key: string;
  state?: TrackerState;
  summary: string;
  status: string;
  type?: string;
  points: number | null;
  local?: { label: string } | null;
  agent: Agent;
};

export type Sprint = { at: string | null; groups: { group: string; tickets: Row[] }[] };

export type Flow = {
  stage: string;
  run?: {
    state: 'queued' | 'running' | 'done' | 'failed' | 'stopped';
    stage?: string;
    task?: 'gate' | 'verify' | 'review-fix' | 'commit-plan' | 'commit';
    model: string;
    cost?: number;
    waiting?: 'login';
    app?: string;
    activity?: string;
  };
  closed?: { reason: string; text: string };
  need?: {
    kind: 'problem' | 'decision';
    from?: 'sync';
    ask: string;
    detail?: string;
    actions: { id: string; label: string }[];
  };
  requirements?: {
    id: string;
    text: string;
    check: string;
    data?: string;
  }[];
  questions?: { q: string; a?: string; why?: string; options?: string[]; recommended?: number }[];
  answered?: { q: string; a: string }[];
  assumptions?: string[];
  writes?: { method: string; path: string; why: string }[];
  steps?: { n: number; text: string; covers: string[]; state: string; note?: string }[];
  checks?: { name: string; ok: boolean | null; note?: string }[];
  review?: string;
  codeReview?: {
    at: string;
    summary: string;
    findings: {
      id: string;
      reviewer: string;
      file: string;
      line: number;
      problem: string;
      fix: string;
      severity: 'blocking' | 'style';
      state: 'fixed' | 'open' | 'dropped';
      note: string;
      decision?: 'fix' | 'dismiss';
    }[];
    checks: { name: string; ok: boolean; note?: string }[];
  };
  writeRuns?: { method: string; path: string; made: boolean; result: string }[];
  push?: {
    branch: string;
    head: string;
    commits: { sha: string; short: string; title: string }[];
    command: string;
    dryRun: string;
    url?: string;
    at: string;
    pushedAt?: string;
    /** The branch changed after this preview. */
    stale?: boolean;
  };
  prPlan?: {
    title: string;
    body: string;
    base: string;
    head: string;
    attach: { path: string; name: string; alt: string }[];
    commits: number;
    at: string;
    createdAt?: string;
    updatedAt?: string;
    update?: boolean;
    url?: string;
    warning?: string;
  };
  commits?: {
    plan: { title: string; files: string[] }[];
    done: { title: string; sha: string }[];
    summary?: string;
  };
  gate?: {
    at: string;
    ok: boolean;
    merged: boolean;
    verify?: true;
    steps: { name: string; command?: string; ok: boolean; note?: string }[];
  };
  evidence?: Record<
    string,
    {
      ok: boolean;
      test?: string;
      shots?: string[];
      seen?: string;
      data?: 'real' | 'fake' | 'none';
      expected?: string;
      found?: string;
      note?: string;
    }
  >;
  approved?: string;
  spent?: number;
  app?: string;
  pr?: {
    number: number;
    url: string;
    state: string;
    checks: string;
    failing: number;
    reviews: string;
    comments: number;
  };
};

export type Jira = {
  agentMayMove: boolean;
  afterMerge: { to: string | null; source: 'ticket' | 'rule' | 'default'; rule?: string };
  defaultAfterMerge: string;
  afterMergeOptions: string[];
  moves: { from?: string; to: string; by: string; ok: boolean }[];
};

/** The model of each stage's agent runs for one ticket: the stage default, or the developer's choice. */
export type Models = {
  options: string[];
  stages: { id: string; label: string; default: string; chosen: string | null }[];
};

export type Detail = {
  ticket: Row & { priority?: string };
  flow: Flow | null;
  tracker?: { state: TrackerState; label: string; notice: string | null };
  adopt?: { stage: string; stageLabel: string; text: string } | null;
  /** Files and commits that came from outside the board. Null or empty when there are none. */
  outside?: {
    files: { path: string; kind: 'changed' | 'new' | 'deleted' }[];
    commits: { sha: string; short: string; title: string }[];
  } | null;
  comments: { id: string; text: string; ran?: boolean }[];
  sections: { title: string | null; kind: string; md: string }[] | null;
  jira?: Jira;
  models?: Models;
  jiraUrl: string | null;
  designUrl: string | null;
};
