import { describe, expect, it } from 'vitest';
import { CONFIG } from './config';
import { modelFor, modelOf, modelPanel, setStageModel, STAGE_MODELS } from './models';
import { loadSettings, SETTINGS } from './settings';

describe('agent models', () => {
  it('uses the stage default for a ticket with no choice', async () => {
    await loadSettings();
    expect(modelOf('PROJ-1', 'development')).toBe(STAGE_MODELS.development);
    expect(await modelFor('PROJ-1', 'planning')).toBe('sonnet');
  });

  it('uses the choice for that ticket and stage only, and the fix of findings follows Code review', async () => {
    await setStageModel('PROJ-2', 'development', 'sonnet');
    await setStageModel('PROJ-2', 'code-review', 'sonnet');
    expect(await modelFor('PROJ-2', 'development')).toBe('sonnet');
    expect(await modelFor('PROJ-2', 'review-fix')).toBe('sonnet');
    expect(await modelFor('PROJ-2', 'testing')).toBe('sonnet');
    expect(await modelFor('PROJ-3', 'development')).toBe('opus');
  });

  it('removes the choice when it is the default again', async () => {
    await setStageModel('PROJ-4', 'development', 'sonnet');
    await setStageModel('PROJ-4', 'development', 'opus');
    await loadSettings();
    expect(SETTINGS['PROJ-4']?.models).toBeUndefined();
    await setStageModel('PROJ-4', 'testing', 'opus');
    await setStageModel('PROJ-4', 'testing', null);
    await loadSettings();
    expect(SETTINGS['PROJ-4']?.models).toBeUndefined();
  });

  it('refuses a stage or a model that does not exist', async () => {
    await expect(setStageModel('PROJ-5', 'ship', 'opus')).rejects.toThrow(/Unknown stage/);
    await expect(setStageModel('PROJ-5', 'development', 'gpt')).rejects.toThrow(/Unknown model/);
  });

  it('offers the local model only once its server is configured', async () => {
    await loadSettings();
    const before = { ...CONFIG.local };
    expect((await modelPanel('PROJ-8')).options).toEqual(['opus', 'sonnet']);
    CONFIG.local = { baseUrl: 'http://127.0.0.1:8081', model: 'qwen4-35b-a3b', effort: 'high' };
    expect((await modelPanel('PROJ-8')).options).toEqual(['opus', 'sonnet', 'qwen4']);
    await setStageModel('PROJ-8', 'development', 'qwen4');
    expect(await modelFor('PROJ-8', 'development')).toBe('qwen4');
    CONFIG.local = before;
  });

  it('shows each stage with its default and the choice', async () => {
    await setStageModel('PROJ-6', 'development', 'sonnet');
    const p = await modelPanel('PROJ-6');
    expect(p.options).toEqual(['opus', 'sonnet']);
    expect(p.stages.map((s) => s.id)).toEqual([
      'planning',
      'development',
      'testing',
      'code-review'
    ]);
    expect(p.stages.find((s) => s.id === 'development')).toMatchObject({
      default: 'opus',
      chosen: 'sonnet'
    });
    expect(p.stages.find((s) => s.id === 'planning')).toMatchObject({
      default: 'sonnet',
      chosen: null
    });
  });
});
