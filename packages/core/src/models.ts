import { CONFIG } from './config';
import { loadSettings, SETTINGS, updateSettings } from './settings';

// The model of each agent run. Each stage has a default; the developer can choose another for one
// ticket, for example Sonnet for the build of a small fix.

/** The models that a developer can choose. `qwen4` is the local model: its server is the
 * `local` config section, and a run only starts while that server answers. */
export const AGENT_MODELS = ['opus', 'sonnet', 'qwen4'] as const;
export type AgentModel = (typeof AGENT_MODELS)[number];

/** The agent runs of the board. A fix of review findings uses the model of Code review. */
export type ModelStage =
  'planning' | 'development' | 'testing' | 'code-review' | 'review-fix' | 'commit-plan';

/** The default model of each agent run. */
export const STAGE_MODELS: Record<ModelStage, AgentModel> = {
  planning: 'sonnet',
  development: 'opus',
  testing: 'sonnet',
  'code-review': 'opus',
  'review-fix': 'opus',
  'commit-plan': 'sonnet'
};

/** The stages that a developer can set a model for, in board order. */
export const CHOOSABLE_STAGES = [
  { id: 'planning', label: 'Planning' },
  { id: 'development', label: 'Development' },
  { id: 'testing', label: 'Testing' },
  { id: 'code-review', label: 'Code review and its fixes' }
] as const satisfies readonly { id: ModelStage; label: string }[];

export type ChoosableStage = (typeof CHOOSABLE_STAGES)[number]['id'];

export const isAgentModel = (m: unknown): m is AgentModel =>
  (AGENT_MODELS as readonly unknown[]).includes(m);

export const isChoosableStage = (s: unknown): s is ChoosableStage =>
  CHOOSABLE_STAGES.some((x) => x.id === s);

/** The model of a run from the settings in memory: the ticket's choice, else the stage default. */
export function modelOf(key: string, stage: ModelStage): AgentModel {
  const chosen = SETTINGS[key]?.models;
  const own =
    chosen?.[stage as ChoosableStage] ??
    (stage === 'review-fix' ? chosen?.['code-review'] : undefined);
  return isAgentModel(own) ? own : STAGE_MODELS[stage];
}

/** The model of a run, with the settings read again from the file: a client may have changed them. */
export async function modelFor(key: string, stage: ModelStage) {
  await loadSettings();
  return modelOf(key, stage);
}

/** Sets the model of one stage for one ticket. `null` goes back to the stage default. */
export async function setStageModel(key: string, stage: string, model: string | null) {
  if (!isChoosableStage(stage)) {
    throw new Error(
      `Unknown stage: ${stage}. Use ${CHOOSABLE_STAGES.map((s) => s.id).join(', ')}.`
    );
  }
  if (model !== null && !isAgentModel(model)) {
    throw new Error(`Unknown model: ${model}. Use ${AGENT_MODELS.join(', ')} or default.`);
  }
  await loadSettings();
  const models = { ...SETTINGS[key]?.models };
  if (model === null || model === STAGE_MODELS[stage]) {
    delete models[stage];
  } else {
    models[stage] = model;
  }
  return updateSettings(key, { models: Object.keys(models).length ? models : undefined });
}

/** The models section of a ticket page, the same in every client. */
export async function modelPanel(key: string) {
  await loadSettings();
  // The local model is offered only once its server is configured: a dead option is a trap.
  const options = AGENT_MODELS.filter(
    (m) => m !== 'qwen4' || (CONFIG.local.baseUrl !== null && CONFIG.local.model !== null)
  );
  return {
    options,
    stages: CHOOSABLE_STAGES.map((s) => ({
      id: s.id,
      label: s.label,
      default: STAGE_MODELS[s.id],
      chosen: SETTINGS[key]?.models?.[s.id] ?? null
    }))
  };
}

export type ModelPanel = Awaited<ReturnType<typeof modelPanel>>;
