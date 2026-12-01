import { describe, expect, it } from 'vitest';
import { applyPlan, parsePlan, PLAN_SCHEMA, planPrompt } from './planning';
import { sessionWriteLines, testPrompt } from './testing';
import { standingWrites, writePattern } from './writes';

const t = {
  key: 'PROJ-9',
  summary: 'S',
  status: 'To Do',
  type: 'Story',
  priority: 'Low',
  labels: [],
  points: 1,
  updated: null,
  description: ''
};
const plan = {
  requirements: [{ id: 'R1', text: 'x', check: 'y', data: '' }],
  questions: [],
  assumptions: [],
  steps: [{ text: 'a', covers: ['R1'] }],
  writes: [
    {
      method: 'PUT',
      path: '/api/edges/:id/update-settings',
      why: 'R1 saves the auto-update toggle'
    }
  ]
};

describe('writes to the backend', () => {
  it('are part of every plan, and the record keeps them', () => {
    expect(PLAN_SCHEMA.required).toContain('writes');
    const f = applyPlan({ stage: 'planning' }, parsePlan(plan));
    expect(f.writes).toEqual(plan.writes);
  });
  it('are asked for in the plan prompt, with the approval rule', () => {
    expect(planPrompt(t as never, [])).toMatch(/Moving the ticket to Testing approves this list/);
  });
  it('are listed for the test agent, with what happens to other writes', () => {
    const p = testPrompt(t as never, { stage: 'testing', writes: plan.writes } as never, [], {
      url: 'u',
      session: 's',
      shots: 'x',
      commands: []
    });
    expect(p).toContain('- PUT /api/edges/:id/update-settings: R1 saves the auto-update toggle');
    expect(p).toMatch(/Any other write gets 403/);
    const none = testPrompt(t as never, { stage: 'testing' } as never, [], {
      url: 'u',
      session: 's',
      shots: 'x',
      commands: []
    });
    expect(none).toMatch(/No writes to the backend are approved/);
  });
  it('match a request path with ids, also behind a proxy prefix', () => {
    const re = new RegExp(writePattern('/api/edges/:id/update-settings'));
    expect(re.test('/api-proxy/api/edges/e1/update-settings')).toBe(true);
    expect(re.test('/api/edges/e1/update-settings?x=1')).toBe(true);
    expect(re.test('/api/edges/e1/upgrade-request')).toBe(false);
    expect(re.test('/api/edges/e1/update-settings/more')).toBe(false);
    expect(new RegExp(writePattern('/api/sites/{siteId}')).test('/api/sites/42')).toBe(true);
  });
});

describe('session writes', () => {
  it('reads the method and path of each line, and leaves out the rest', () => {
    expect(
      standingWrites([
        'PUT /admin/companies/:org/users/:user',
        'get /x',
        'switch org',
        ' patch /a/b '
      ])
    ).toEqual([
      {
        method: 'PUT',
        path: '/admin/companies/:org/users/:user',
        why: 'Allowed in every test run'
      },
      { method: 'PATCH', path: '/a/b', why: 'Allowed in every test run' }
    ]);
  });
  it('match the switch through a proxy prefix, for any organization and user', () => {
    const [s] = standingWrites(['PUT /admin/companies/:org/users/:user']);
    expect(new RegExp(writePattern(s!.path)).test('/app-api/admin/companies/94/users/12')).toBe(
      true
    );
    expect(new RegExp(writePattern(s!.path)).test('/app-api/admin/companies/94')).toBe(false);
  });
  it('tell the tester that they are allowed and are not reported', () => {
    const lines = sessionWriteLines(['PUT /admin/companies/:org/users/:user']).join('\n');
    expect(lines).toMatch(/allowed in every test run/);
    expect(lines).toMatch(/Do not report them in `writes`/);
    expect(lines).toContain('- PUT /admin/companies/:org/users/:user');
    expect(sessionWriteLines([])).toEqual([]);
  });
});
