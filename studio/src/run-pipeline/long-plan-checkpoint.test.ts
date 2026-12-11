import { describe, it, expect } from 'vitest';
import { planCheckpointHash, reusableLongPlan, reusableStagePlan } from './long-plan-checkpoint';
const inputs = { runId: 'r1', script: 'original', config: { voice: 'v', style: 's' }, chapters: ['one'], fixNotes: null };
const plan = { visualSource: 'ai-stills', stockFootageQuery: 'history', stillScenePrompts: ['scene'], longScenes: [{ chapterIndex: 0, words: 'original', prompt: 'scene' }], captionStyle: 'sentence-grouped', audioLayer: 'none', pacingNotes: 'steady', rationale: 'test' };
const shortPlan = { visualSource: 'ai-stills', stockFootageQuery: 'history', stillScenePrompts: ['scene 1', 'scene 2'], captionStyle: 'sentence-grouped', audioLayer: 'none', pacingNotes: 'steady', rationale: 'test' };
const stage = { status: 'failed' as const, output: { recovery: { kind: 'spend_limit' }, recoveryPlan: { inputHash: planCheckpointHash(inputs), plan } } };
describe('long-form and short-form plan validity', () => {
  it('reuses a valid plan on an eligible recovery', () => expect(reusableLongPlan(stage, planCheckpointHash(inputs))).toEqual(plan));
  it.each([{ runId: 'r2' }, { script: 'edited' }, { config: { voice: 'new', style: 's' } }, { chapters: ['changed'] }, { fixNotes: 'revise' }])('invalidates changed inputs %j', (change) => expect(reusableLongPlan(stage, planCheckpointHash({ ...inputs, ...change }))).toBeUndefined());
  it('reuses a valid plan across ordinary failed attempts (e.g. render/layout crash) while still rejecting completed attempts', () => {
    expect(reusableLongPlan({ ...stage, output: { ...stage.output, recovery: null } }, planCheckpointHash(inputs))).toEqual(plan);
    expect(reusableLongPlan({ ...stage, status: 'completed' }, planCheckpointHash(inputs))).toBeUndefined();
  });
  it('reuses a valid short-form plan on failed attempts and rejects completed attempts', () => {
    const shortStage = { status: 'failed' as const, output: { recoveryPlan: { inputHash: planCheckpointHash(inputs), plan: shortPlan } } };
    expect(reusableStagePlan(shortStage, planCheckpointHash(inputs), 'short')).toEqual(shortPlan);
    expect(reusableStagePlan({ ...shortStage, status: 'completed' }, planCheckpointHash(inputs), 'short')).toBeUndefined();
  });
  it('reuses a valid hybrid plan on eligible recovery as well as ai-stills', () => {
    const hybridPlan = { ...plan, visualSource: 'hybrid', longScenes: [{ chapterIndex: 0, words: 'original', prompt: 'scene', visualKind: 'stock-clip', stockQuery: 'harbor crane' }] };
    const hybridStage = { status: 'failed' as const, output: { recovery: { kind: 'spend_limit' }, recoveryPlan: { inputHash: planCheckpointHash(inputs), plan: hybridPlan } } };
    expect(reusableLongPlan(hybridStage, planCheckpointHash(inputs))).toEqual(hybridPlan);
  });
  it('rejects malformed and non-long plans', () => {
    for (const invalid of [{}, { ...plan, longScenes: [] }]) expect(reusableLongPlan({ ...stage, output: { ...stage.output, recoveryPlan: { inputHash: planCheckpointHash(inputs), plan: invalid } } }, planCheckpointHash(inputs))).toBeUndefined();
  });
});
