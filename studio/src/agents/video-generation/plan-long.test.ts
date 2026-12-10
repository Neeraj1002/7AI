import { describe, it, expect, vi, beforeEach } from 'vitest';
const mocks = vi.hoisted(() => ({ callLLM: vi.fn() }));
vi.mock('../../llm', async (orig) => ({ ...(await orig<object>()), callLLM: mocks.callLLM }));
import { batchReplySchema, planLongVideoProduction, type LongPlanningCheckpoint, longPlanningInputHash, reusableLongPlanningCheckpoint } from './plan-long';
import { ProductionPlanSchema } from './plan';
import { LLMCutOffError } from '../../llm';
import { getStageErrorContext, NonTransientStageError, TransientStageError } from '../../run-pipeline/retry-with-backoff';
const chapters = [
  { title: 'Opening', text: Array.from({ length: 200 }, (_, i) => `opening${i}`).join(' ') },
  { title: 'The quarry', text: Array.from({ length: 200 }, (_, i) => `quarry${i}`).join(' ') },
  { title: 'The Daily Commute: the workers who adjusted to the wall', text: Array.from({ length: 600 }, (_, i) => `commute${i}`).join(' ') },
];
const params = { chapters, topic: 'The wall', targetSeconds: 600 };
const llm = (text: string, extra: Record<string, unknown> = {}) => ({ text, usage: { inputTokens: 500, outputTokens: 400 }, stopReason: 'stop', costUsd: '0.001000', provider: 'anthropic', model: 'claude-sonnet-5', maxOutputTokens: 16000, ...extra });
function anchors(req: { messages: { content: string }[] }): string[] {
  return JSON.parse(req.messages[0].content.match(/Required batch anchors in order: (\[[^\n]*\])/)![1]);
}
function goodReply(req: Parameters<typeof anchors>[0]) {
  return llm(JSON.stringify({ scenes: Object.fromEntries(JSON.parse(req.messages[0].content.match(/Required scene slots: (\[[^\n]*\])/)![1]).map((slot: {id:string;anchor:string}) => [slot.id, {prompt: `A still composition of ${slot.anchor}, period clothing and drifting smoke.`, purpose: 'illustration'}])), audioLayer: 'mysterious' }));
}
const capped = () => llm('{"scenes":[', { stopReason: 'length', usage: { inputTokens: 500, outputTokens: 16000 } });
// What the real callLLM throws when a batch is cut off twice: the registry limit is the client's, the batch is split here.
const cutOffTwice = () => { const last = capped(); throw new LLMCutOffError('Video Planning: the reply was cut off even after one automatic retry with a larger limit.', { rawReply: last.text, stopReason: 'length' }, last as never); };
describe('bounded long-form planning', () => {
  beforeEach(() => { mocks.callLLM.mockReset(); mocks.callLLM.mockImplementation(goodReply); });
  it('requests renderable still compositions without generated motion or video providers', async () => {
    await planLongVideoProduction(params);
    const system = mocks.callLLM.mock.calls[0][0].system;
    expect(system).toContain('meaningful frozen instant');
    expect(system).toContain('safe crop space for FFmpeg pan/zoom');
    expect(system).toContain('reconstruction is an illustration');
    expect(system).not.toMatch(/Runway|Hunyuan|Think in Motion|continuous, organic physical motion|drone shot rising/i);
  });
  it('plans a large chapter in bounded batches with exact order, context and required fields', async () => {
    const booked = vi.fn();
    const saved: LongPlanningCheckpoint[] = [];
    const { plan, calls } = await planLongVideoProduction({ ...params, onCall: booked, onCheckpoint: async c => { saved.push(c); } });
    expect(ProductionPlanSchema.safeParse(plan).success).toBe(true);
    expect(plan.longScenes).toHaveLength(120);
    expect(plan.audioLayer).toBe('mysterious');
    expect(plan.stillScenePrompts).toEqual(plan.longScenes!.map(s => s.prompt));
    expect(plan.sceneMeanings?.scenes).toHaveLength(120);
    expect(plan.sceneMeanings?.scenes[0]).toEqual({ sceneId: '0:0', narrationSpan: { chapterIndex: 0, startWord: 0, endWordExclusive: 8 }, purpose: 'illustration' });
    let cursor = 0;
    [24, 24, 72].forEach((count, chapterIndex) => {
      const words = chapters[chapterIndex].text.split(' ');
      for (let slot = 0; slot < count; slot++) {
        const start = Math.floor(slot * words.length / count);
        expect(plan.longScenes![cursor++]).toMatchObject({ chapterIndex, words: words.slice(start, start + 6).join(' ') });
      }
    });
    expect(calls).toHaveLength(10);
    expect(booked).toHaveBeenCalledTimes(10);
    expect(saved).toHaveLength(10);
    expect(Object.keys(saved[0].scenes)).toHaveLength(12);
    for (const [req] of mocks.callLLM.mock.calls) {
      expect(anchors(req).length).toBeLessThanOrEqual(12);
      expect(req).not.toHaveProperty('maxTokens');
      expect(req.outputSchema).toBeUndefined();
      expect(req.messages[0].content).toContain('Chapters in order: 1. Opening; 2. The quarry; 3. The Daily Commute');
      if (req.messages[0].content.includes('This is chapter 3')) expect(req.messages[0].content).toContain(chapters[2].text);
    }
    expect(mocks.callLLM.mock.calls[0][0].system).toContain('"audioLayer": string');
    expect(mocks.callLLM.mock.calls[1][0].system).not.toContain('"audioLayer": string');
  });
  it('splits an exhausted batch without retrying an identical oversized request', async () => {
    mocks.callLLM.mockImplementationOnce(capped);
    const { plan, calls } = await planLongVideoProduction(params);
    expect(plan.longScenes).toHaveLength(120);
    expect(calls).toHaveLength(12);
    expect(mocks.callLLM.mock.calls.slice(0, 3).map(([r]) => anchors(r).length)).toEqual([12, 6, 6]);
    expect(plan.longScenes!.slice(0, 12).map(s => s.words)).toEqual(anchors(mocks.callLLM.mock.calls[0][0]));
  });
  it('recovers chapter 3 exhaustion after the first two chapters are already planned', async () => {
    let exhausted = false;
    mocks.callLLM.mockImplementation(req => {
      if (!exhausted && req.messages[0].content.includes('This is chapter 3')) {
        exhausted = true;
        return capped();
      }
      return goodReply(req);
    });
    const { plan } = await planLongVideoProduction(params);
    expect(exhausted).toBe(true);
    expect(plan.longScenes!.filter(s => s.chapterIndex === 2)).toHaveLength(72);
    expect(mocks.callLLM.mock.calls.slice(4, 7).map(([r]) => anchors(r).length)).toEqual([12, 6, 6]);
  });
  it('guards every call, including split requests and JSON correction retries', async () => {
    mocks.callLLM.mockImplementationOnce(capped).mockResolvedValueOnce(llm('{invalid'));
    const beforeCall = vi.fn();
    const { calls } = await planLongVideoProduction({ ...params, beforeCall });
    expect(beforeCall).toHaveBeenCalledTimes(calls.length);
  });
  it('terminates single-scene exhaustion with distinct diagnostics and books every call', async () => {
    mocks.callLLM.mockImplementation(capped);
    const book = vi.fn();
    const error = await planLongVideoProduction({ ...params, onCall: book }).catch(e => e);
    expect(error).toBeInstanceOf(NonTransientStageError);
    expect(error.message).toContain('cut off');
    expect(mocks.callLLM.mock.calls.map(([r]) => anchors(r).length)).toEqual([12, 6, 3, 1]);
    expect(book).toHaveBeenCalledTimes(4);
    expect(getStageErrorContext(error)).toMatchObject({ failureKind: 'output_token_exhaustion', sceneCount: 1, stopReason: 'length', rawReply: '{"scenes":[', attempts: 1 });
  });
  it('splits a batch the client could not finish after its own retry, from the error it throws', async () => {
    mocks.callLLM.mockImplementationOnce(cutOffTwice);
    const book = vi.fn();
    const { plan } = await planLongVideoProduction({ ...params, onCall: book });
    expect(plan.longScenes).toHaveLength(120);
    expect(mocks.callLLM.mock.calls.slice(0, 3).map(([r]) => anchors(r).length)).toEqual([12, 6, 6]);
    expect(book.mock.calls[0][1]).toMatchObject({ finishReason: 'length', validationOutcome: 'output_token_exhaustion', sceneCount: 12 });
  });
  it('reuses completed batches after provider failure, including the left half of a split', async () => {
    let checkpoint: LongPlanningCheckpoint | undefined;
    const failure = new TransientStageError('temporary provider outage');
    mocks.callLLM.mockImplementationOnce(capped).mockImplementationOnce(goodReply).mockRejectedValueOnce(failure);
    await expect(planLongVideoProduction({ ...params, onCheckpoint: async c => { checkpoint = c; } })).rejects.toBe(failure);
    expect(Object.keys(checkpoint!.scenes)).toHaveLength(6);
    mocks.callLLM.mockClear();
    const result = await planLongVideoProduction({ ...params, checkpoint });
    expect(result.plan.longScenes).toHaveLength(120);
    expect(anchors(mocks.callLLM.mock.calls[0][0])[0]).toBe('opening50 opening51 opening52 opening53 opening54 opening55');
    expect(result.plan.longScenes![0].prompt).toBe(checkpoint!.scenes['0:0'].prompt);
  });
  it('invalidates checkpoints after narration, count, style or review notes change', async () => {
    let checkpoint: LongPlanningCheckpoint | undefined;
    await planLongVideoProduction({ ...params, onCheckpoint: async c => { checkpoint = c; } });
    for (const change of [{ fixNotes: 'new review' }, { visualStyle: 'new style' }, { targetSeconds: 650 }, { chapters: [{ ...chapters[0], text: 'changed ' + chapters[0].text }, ...chapters.slice(1)] }]) {
      mocks.callLLM.mockClear();
      await planLongVideoProduction({ ...params, ...change, checkpoint });
      expect(mocks.callLLM.mock.calls[0][0].messages[0].content).toContain('Chapter scene range: 1-12');
    }
    mocks.callLLM.mockClear();
    expect((await planLongVideoProduction({ ...params, checkpoint })).calls).toHaveLength(0);
    expect(mocks.callLLM).not.toHaveBeenCalled();
  });
  it('retries malformed JSON once using the existing correction prompt', async () => {
    mocks.callLLM.mockResolvedValueOnce(llm('{invalid'));
    await planLongVideoProduction(params);
    expect(mocks.callLLM.mock.calls[1][0].messages[2].content).toContain('Your previous reply was unusable');
    expect(anchors(mocks.callLLM.mock.calls[1][0])).toEqual(anchors(mocks.callLLM.mock.calls[0][0]));
  });
  it.each(['missing', 'extra', 'blank prompt'])('rejects %s scenes instead of dropping work', async kind => {
    mocks.callLLM.mockImplementation(req => {
      const reply = JSON.parse(goodReply(req).text);
      if (kind === 'missing') delete reply.scenes[Object.keys(reply.scenes)[0]];
      if (kind === 'extra') reply.scenes.scene_999 = {prompt:'unrequested beat'};
      if (kind === 'blank prompt') reply.scenes[Object.keys(reply.scenes)[0]].prompt = '';
      return llm(JSON.stringify(reply));
    });
    await expect(planLongVideoProduction(params)).rejects.toThrow(/unusable twice/);
    expect(mocks.callLLM).toHaveBeenCalledTimes(8);
  });
  it('preserves an explicit audio override without redundant mood requests', async () => {
    expect((await planLongVideoProduction({ ...params, audioLayerOverride: 'none' })).plan.audioLayer).toBe('none');
    expect(mocks.callLLM.mock.calls.every(([r]) => !r.system.includes('"audioLayer": string'))).toBe(true);
  });
  it('still accepts fenced JSON and repairs raw newlines in prompts', async () => {
    mocks.callLLM.mockImplementationOnce(req => {
      const reply = JSON.parse(goodReply(req).text);
      reply.scenes[Object.keys(reply.scenes)[0]].prompt = 'Tracking shot says "hello" beside C:\\maps\nSecond line';
      return llm('Here is the plan:\n```json\n' + JSON.stringify(reply).replace('\\nSecond line', '\nSecond line') + '\n```');
    });
    expect((await planLongVideoProduction(params)).plan.longScenes![0].prompt).toContain('\nSecond line');
  });
});

describe('planner paid-call guard', () => {
  it('checks the spend limit before every planner batch call', async () => {
    mocks.callLLM.mockReset().mockImplementation(goodReply);
    const beforeCall = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new NonTransientStageError('Spend limit reached'));
    await expect(planLongVideoProduction({ chapters, topic: 'T', targetSeconds: 120, beforeCall })).rejects.toThrow('Spend limit reached');
    expect(mocks.callLLM).toHaveBeenCalledTimes(1);
    expect(beforeCall).toHaveBeenCalledTimes(2);
  });
});

beforeEach(() => { mocks.callLLM.mockReset().mockImplementation(goodReply); });

it('strict batch schema requires exactly the supplied IDs, independent of JSON property order', async () => {
  mocks.callLLM.mockImplementation(req => {
    expect(req.outputSchema).toBeUndefined();
    const reply=JSON.parse(goodReply(req).text);
    reply.scenes=Object.fromEntries(Object.entries(reply.scenes).reverse());
    const checked=batchReplySchema(Object.keys(reply.scenes)).safeParse({...reply,scenes:{...reply.scenes,scene_999:{prompt:'extra',purpose:'illustration'}}});
    expect(checked.success).toBe(false);
    return llm(JSON.stringify(reply));
  });
  const {plan}=await planLongVideoProduction(params);
  expect(plan.longScenes![0].words).toBe('opening0 opening1 opening2 opening3 opening4 opening5');
});
it('rejects duplicate textual IDs, including escaped spellings, and corrects against the rejected reply',async()=>{
  mocks.callLLM.mockImplementationOnce(req=>{
    const reply=goodReply(req).text;
    return llm(reply.replace('"scenes":{','"scenes":{"scene_\\u0030":{"prompt":"duplicate"},'));
  });
  const book=vi.fn();
  await planLongVideoProduction({...params,onCall:book});
  expect(book.mock.calls[0][1]).toMatchObject({validationOutcome:'duplicate_scene_id',recoveryStrategy:'correct'});
  expect(mocks.callLLM.mock.calls[1][0].messages[1].content).toContain('duplicate');
});
it('recovers persistent multi-slot schema failures by splitting into single-slot requests',async()=>{
  mocks.callLLM.mockImplementation(req=>anchors(req).length>1?llm('{"scenes":[]}'):goodReply(req));
  const {plan,calls}=await planLongVideoProduction(params);
  expect(plan.longScenes).toHaveLength(120);
  expect(calls.length).toBeLessThan(600); // finite tree, two calls per invalid internal node
  expect(mocks.callLLM.mock.calls.every(([r])=>anchors(r).length<=12)).toBe(true);
});
it('carries a validated legacy checkpoint before a cancelled call and preserves accepted prompts',async()=>{
  const legacy={inputHash:longPlanningInputHash(params,2),scenes:{'0:0':{words:'opening0 opening1 opening2 opening3 opening4 opening5',prompt:'already paid'}}};
  const onCheckpoint=vi.fn();const cancelled=new NonTransientStageError('Cancelled by user');
  mocks.callLLM.mockClear();
  await expect(planLongVideoProduction({...params,checkpoint:legacy,onCheckpoint,beforeCall:async()=>{throw cancelled;}})).rejects.toBe(cancelled);
  expect(mocks.callLLM).not.toHaveBeenCalled();
  expect(onCheckpoint.mock.calls[0][0]).toMatchObject({contractVersion:5,scenes:legacy.scenes});
  expect(reusableLongPlanningCheckpoint({...params,visualStyle:'changed'},legacy)).toBeUndefined();
});

it('reuses a version 3 fixed-slot checkpoint with explicit unknown purpose', async () => {
  const older = { inputHash: longPlanningInputHash(params, 3), contractVersion: 3,
    scenes: { '0:0': { words: 'opening0 opening1 opening2 opening3 opening4 opening5', prompt: 'previously paid still' } } };
  const result = await planLongVideoProduction({ ...params, checkpoint: older });
  expect(result.plan.longScenes?.[0].prompt).toBe('previously paid still');
  expect(result.plan.sceneMeanings?.scenes[0]).toMatchObject({ sceneId: '0:0', purpose: 'unspecified' });
  expect(mocks.callLLM.mock.calls[0][0].messages[0].content).toContain('Chapter scene range: 2-13');
});

// User-supplied approved narration, not an assertion of historical accuracy.
// Other chapters and prompts below are synthetic; no missing response tail is reconstructed.
import merchant from './fixtures/merchant-planning.json';
it.each(merchant.observedExtraAnchors)('repairs the incident extra anchor "%s" while retaining 27 legacy scenes and all narration spans',async extra=>{
  const incidentChapters=[
    {title:'Opening',text:Array.from({length:326},(_,i)=>`setup${i}`).join(' ')},
    {title:merchant.title,text:merchant.text},
    {title:'Commute',text:Array.from({length:281},(_,i)=>`commute${i}`).join(' ')},
    {title:'Groves',text:Array.from({length:288},(_,i)=>`groves${i}`).join(' ')},
  ];
  const input={chapters:incidentChapters,topic:'Borders and ordinary residents',targetSeconds:480};
  const savedScenes=Object.fromEntries(Array.from({length:27},(_,i)=>{
    const start=Math.floor(i*326/27);
    return [`0:${i}`,{words:incidentChapters[0].text.split(' ').slice(start,start+6).join(' '),prompt:`paid setup ${i}`}];
  }));
  const checkpoint={inputHash:longPlanningInputHash(input,2),scenes:savedScenes,audioLayer:'calm'};
  mocks.callLLM.mockImplementationOnce(req=>llm(JSON.stringify({scenes:[...anchors(req).map(words=>({words,prompt:'synthetic visual'})),{words:extra,prompt:'unrequested beat'}]})));
  const booked=vi.fn();const persisted=vi.fn();
  const {plan,calls}=await planLongVideoProduction({...input,checkpoint,onCall:booked,onCheckpoint:persisted});
  expect(plan.longScenes).toHaveLength(96);
  expect([0,1,2,3].map(i=>plan.longScenes!.filter(s=>s.chapterIndex===i).length)).toEqual([27,23,23,23]);
  expect(plan.longScenes!.slice(0,27).map(s=>s.prompt)).toEqual(Object.values(savedScenes).map(s=>s.prompt));
  expect(calls).toHaveLength(7);
  expect(persisted.mock.calls[0][0].scenes).toEqual(savedScenes);
  const req=mocks.callLLM.mock.calls[0][0];
  expect(req.messages[0].content).toContain('Chapter scene range: 1-12 of 23');
  expect(req.messages[0].content).toContain(merchant.text);
  expect(anchors(req)[11]).toBe("around at faces they didn't recognize,");
  const chapter2Requests=mocks.callLLM.mock.calls.filter(([r])=>r.messages[0].content.includes('This is chapter 2'));
  const slots=chapter2Requests.filter(([r])=>r.messages.length===1).flatMap(([r])=>JSON.parse(r.messages[0].content.match(/Required scene slots: (\[[^\n]*\])/)![1]));
  expect(slots.map(s=>s.narration).join(' ')).toBe(merchant.text);
  expect(mocks.callLLM.mock.calls[1][0].messages[1].content).toContain(extra);
  expect(booked.mock.calls[0][1]).toMatchObject({sceneCount:12,chapterIndex:1,reusedSceneCount:27,validationOutcome:'schema_violation',recoveryStrategy:'correct'});
});

it('accepts a complete, normally stopped reply at the cap instead of treating token usage alone as truncation',async()=>{
  mocks.callLLM.mockImplementation(req=>({...goodReply(req),usage:{inputTokens:500,outputTokens:8192}}));
  const {plan,calls}=await planLongVideoProduction(params);
  expect(plan.longScenes).toHaveLength(120);expect(calls).toHaveLength(10);
});

it('plans a 12-scene batch with editorialCard variants, focalBox, and continuityGroup without passing outputSchema and catches invalid card fields on correction retry', async () => {
  const singleChapter = [{ title: 'Chapter One', text: Array.from({ length: 220 }, (_, i) => `word${i}`).join(' ') }];
  const chapterInput = { chapters: singleChapter, topic: 'Complex cards', targetSeconds: 60 };
  let firstCall = true;
  mocks.callLLM.mockImplementation((req) => {
    expect(req.outputSchema).toBeUndefined();
    const slots = JSON.parse(req.messages[0].content.match(/Required scene slots: (\[[^\n]*\])/)![1]) as Array<{ id: string; anchor: string }>;
    expect(slots).toHaveLength(12);
    if (firstCall) {
      firstCall = false;
      const bad = Object.fromEntries(slots.map((s, idx) => [
        s.id,
        idx === 0
          ? { prompt: `Scene ${idx}`, purpose: 'explanation', editorialCard: { kind: 'stat-chart', items: [] } }
          : { prompt: `Scene ${idx}`, purpose: 'illustration' },
      ]));
      return llm(JSON.stringify({ scenes: bad, audioLayer: 'calm' }));
    }
    const cards: Record<number, Record<string, unknown>> = {
      0: {
        kind: 'stat-chart',
        title: 'Output comparison',
        items: [
          { label: 'Before', value: 12, displayValue: '12 units' },
          { label: 'After', value: 38, displayValue: '38 units', highlight: true },
        ],
      },
      1: {
        kind: 'split-compare',
        title: 'Two methods',
        left: { badge: 'Early', heading: 'Manual', body: 'Slow step-by-step check.' },
        right: { badge: 'Later', heading: 'Automated', body: 'Verified in seconds.', tone: 'accent' },
      },
      2: {
        kind: 'map-route',
        title: 'Transit path',
        waypoints: [
          { label: 'Origin', lat: 41.9, lon: 12.5 },
          { label: 'Arrival', lat: 48.8, lon: 2.3, highlight: true },
        ],
        connectRoute: true,
      },
      3: {
        kind: 'timeline',
        title: 'Key dates',
        items: [
          { marker: 'Day 1', label: 'Initial discovery' },
          { marker: 'Day 4', label: 'Public report', highlight: true },
        ],
      },
    };
    const scenes = Object.fromEntries(slots.map((s, idx) => [
      s.id,
      {
        prompt: `Wide composition for ${s.anchor}`,
        purpose: cards[idx] ? 'explanation' : 'illustration',
        ...(cards[idx] ? { editorialCard: cards[idx] } : {}),
        ...(idx === 4 ? { focalBox: { x0: 0.1, y0: 0.2, x1: 0.6, y1: 0.8 }, continuityGroup: 'lead-subject', pacingIntent: 'reveal-hold' } : {}),
        ...(idx === 5 ? { visualKind: 'ai-still' } : {}),
      },
    ]));
    return llm(JSON.stringify({ scenes, audioLayer: 'calm' }));
  });

  const { plan, calls } = await planLongVideoProduction(chapterInput);
  expect(calls).toHaveLength(2);
  expect(mocks.callLLM.mock.calls[1][0].messages[2].content).toContain('Your previous reply was unusable');
  expect(plan.longScenes).toHaveLength(12);
  expect(plan.editorialCards?.[0]?.kind).toBe('stat-chart');
  expect(plan.editorialCards?.[1]?.kind).toBe('split-compare');
  expect(plan.editorialCards?.[2]?.kind).toBe('map-route');
  expect(plan.editorialCards?.[3]?.kind).toBe('timeline');
  expect(plan.focalBoxes?.[4]).toEqual({ x0: 0.1, y0: 0.2, x1: 0.6, y1: 0.8 });
  expect(plan.continuityGroups?.[4]).toBe('lead-subject');
  expect(plan.longScenes?.[4]?.pacingIntent).toBe('reveal-hold');
});

it('forwards previousPlan scenes in <previous_plan_scenes> on fixNotes retry and preserves stillCacheKey for unaffected scenes', async () => {
  const { stillCacheKey } = await import('../../ai-visuals/cache');
  const firstRun = await planLongVideoProduction(params);
  const previousPlan = firstRun.plan;
  mocks.callLLM.mockClear();
  mocks.callLLM.mockImplementation((req) => {
    const reqSlots = JSON.parse(req.messages[0].content.match(/Required scene slots: (\[[^\n]*\])/)![1]) as Array<{ id: string; anchor: string }>;
    const prevBlock = req.messages[0].content.match(/<previous_plan_scenes>\n([^\n]*)\n<\/previous_plan_scenes>/)?.[1];
    const prevScenes = prevBlock ? (JSON.parse(prevBlock) as Array<{ sceneId: string; prompt: string }>) : [];
    const byId = new Map(prevScenes.map((s) => [s.sceneId, s.prompt]));
    return llm(JSON.stringify({
      scenes: Object.fromEntries(reqSlots.map((s) => [
        s.id,
        { prompt: s.id === 'scene_0' ? `Updated composition for ${s.anchor}` : (byId.get(s.id) ?? `Fallback ${s.anchor}`), purpose: 'illustration' },
      ])),
      audioLayer: 'mysterious',
    }));
  });

  const retryRun = await planLongVideoProduction({
    ...params,
    fixNotes: 'Scene 0:0 needs a different framing.',
    previousPlan,
  });

  const firstUserMsg = mocks.callLLM.mock.calls[0][0].messages[0].content as string;
  expect(firstUserMsg).toContain('<previous_plan_scenes>');
  expect(mocks.callLLM.mock.calls[0][0].system).toContain('keep every unaffected scene\'s "prompt" byte-identical');
  expect(longPlanningInputHash({ ...params, fixNotes: 'n', previousPlan })).not.toBe(
    longPlanningInputHash({ ...params, fixNotes: 'n' }),
  );
  // Scene 1:0 (unchanged) retains exact prompt and stillCacheKey
  expect(retryRun.plan.longScenes![1].prompt).toBe(previousPlan.longScenes![1].prompt);
  expect(stillCacheKey({ model: 'm', size: '1536x1024', quality: 'low', prompt: retryRun.plan.longScenes![1].prompt }))
    .toBe(stillCacheKey({ model: 'm', size: '1536x1024', quality: 'low', prompt: previousPlan.longScenes![1].prompt }));
});

it('drops an unknown editorialCard.kind on a single scene instead of failing the chapter plan', async () => {
  const singleChapter = [{ title: 'Two Numbers That Don\'t Match', text: Array.from({ length: 220 }, (_, i) => `word${i}`).join(' ') }];
  mocks.callLLM.mockImplementation((req) => {
    const slots = JSON.parse(req.messages[0].content.match(/Required scene slots: (\[[^\n]*\])/)![1]) as Array<{ id: string }>;
    const scenes = Object.fromEntries(slots.map((s, idx) => [
      s.id,
      idx === slots.length - 1
        ? { prompt: `Scene ${idx}`, purpose: 'explanation', editorialCard: { kind: 'made-up-card', title: 'Oops' } }
        : { prompt: `Scene ${idx}`, purpose: 'illustration' },
    ]));
    return llm(JSON.stringify({ scenes, audioLayer: 'calm' }));
  });

  const { plan } = await planLongVideoProduction({ chapters: singleChapter, topic: 'Test', targetSeconds: 60 });
  expect(plan.longScenes).toHaveLength(12);
  expect(plan.editorialCards?.[11]).toBeUndefined();
});

it('threads full untruncated visualDirectives (>800 chars) into chapter planner batches', async () => {
  const chaptersForDirectives = [
    { title: 'Chapter 1', text: Array.from({ length: 220 }, (_, i) => `ch1_${i}`).join(' ') },
    { title: 'Chapter 2', text: Array.from({ length: 220 }, (_, i) => `ch2_${i}`).join(' ') },
    { title: 'Chapter 3', text: Array.from({ length: 220 }, (_, i) => `ch3_${i}`).join(' ') },
  ];
  const visualDirectives = [
    'Visuals:',
    `- Ch.1 stat-chart card comparing initial pass price ($250,000) vs annual flight cost ($1M+): ${'X'.repeat(450)}`,
    `- Ch.2 split-compare card contrasting 1981 unlimited contract vs 2007 audit notice: ${'Y'.repeat(450)}`,
    '- Ch.3 timeline card marking 1981 launch, 1994 companion pass, and 2007 termination.',
  ];
  mocks.callLLM.mockImplementation((req) => {
    const slots = JSON.parse(req.messages[0].content.match(/Required scene slots: (\[[^\n]*\])/)![1]) as Array<{ id: string }>;
    const isCh1 = req.messages[0].content.includes('This is chapter 1');
    const isCh2 = req.messages[0].content.includes('This is chapter 2');
    const card = isCh1
      ? { kind: 'stat-chart', items: [{ label: 'Pass', value: 250, displayValue: '$250k' }, { label: 'Burn', value: 1000, displayValue: '$1M+' }] }
      : isCh2
        ? { kind: 'split-compare', left: { badge: '1981', heading: 'Flat Fee', body: 'Unlimited flights.' }, right: { badge: '2007', heading: 'Audit', body: 'Accounts closed.' } }
        : { kind: 'timeline', items: [{ marker: '1981', label: 'Launch' }, { marker: '2007', label: 'Audit' }] };
    const scenes = Object.fromEntries(slots.map((s, idx) => [
      s.id,
      idx === 0 ? { prompt: `Card scene ${idx}`, purpose: 'explanation', editorialCard: card } : { prompt: `Still ${idx}`, purpose: 'illustration' },
    ]));
    return llm(JSON.stringify({ scenes, audioLayer: 'tense' }));
  });
  await planLongVideoProduction({
    chapters: chaptersForDirectives,
    topic: 'Lifetime pass',
    targetSeconds: 180,
    visualDirectives,
    briefVisualCues: 'fallback cue should be overridden',
  });
  const firstUserMsg = mocks.callLLM.mock.calls[0][0].messages[0].content as string;
  expect(firstUserMsg).toContain('<brief-visual-cues>');
  expect(firstUserMsg).toContain('1994 companion pass, and 2007 termination.');
  expect(firstUserMsg).not.toContain('fallback cue should be overridden');
});

it('recovers a malformed brief-mandated stat-chart inside planChapter attempt 2 instead of silently wiping it', async () => {
  const ch = [{ title: 'Audit', text: Array.from({ length: 220 }, (_, i) => `word${i}`).join(' ') }];
  let callsInChapter = 0;
  mocks.callLLM.mockImplementation((req) => {
    callsInChapter += 1;
    const slots = JSON.parse(req.messages[0].content.match(/Required scene slots: (\[[^\n]*\])/)![1]) as Array<{ id: string }>;
    const card = callsInChapter === 1
      ? { kind: 'stat-chart', items: [{ label: 'Fee', value: 0, displayValue: '$250k' }, { label: 'Loss', value: 1000, displayValue: '$1M' }] }
      : { kind: 'stat-chart', items: [{ label: 'Fee', value: 250, displayValue: '$250k' }, { label: 'Loss', value: 1000, displayValue: '$1M' }] };
    const scenes = Object.fromEntries(slots.map((s, idx) => [
      s.id,
      idx === 0 ? { prompt: `Scene ${idx}`, purpose: 'explanation', editorialCard: card, visualKind: 'editorial-card' } : { prompt: `Scene ${idx}`, purpose: 'illustration' },
    ]));
    return llm(JSON.stringify({ scenes, audioLayer: 'calm' }));
  });

  const { plan } = await planLongVideoProduction({
    chapters: ch,
    topic: 'Test',
    targetSeconds: 60,
    visualDirectives: ['Visuals: Ch. 1 use stat-chart cards comparing fee vs annual loss.'],
  });
  expect(callsInChapter).toBe(2);
  expect(plan.editorialCards?.[0]?.kind).toBe('stat-chart');
  expect(plan.longScenes?.[0]?.visualKind).toBe('editorial-card');
});

it('fails loudly when a brief-mandated card directive cannot compile across correction retries', async () => {
  const ch = [{ title: 'Audit', text: Array.from({ length: 220 }, (_, i) => `word${i}`).join(' ') }];
  mocks.callLLM.mockImplementation((req) => {
    const slots = JSON.parse(req.messages[0].content.match(/Required scene slots: (\[[^\n]*\])/)![1]) as Array<{ id: string }>;
    const scenes = Object.fromEntries(slots.map((s) => [
      s.id,
      { prompt: 'Plain room', purpose: 'illustration', editorialCard: { kind: 'bogus-card', title: 'Bad' }, visualKind: 'editorial-card' },
    ]));
    return llm(JSON.stringify({ scenes, audioLayer: 'calm' }));
  });

  await expect(
    planLongVideoProduction({
      chapters: ch,
      topic: 'Test',
      targetSeconds: 60,
      visualDirectives: ['Visuals: Ch. 1 use a stat-chart card comparing numbers.'],
    }),
  ).rejects.toThrow();
});

it('threads hybrid visualSource and visual stockQuery end-to-end without leaking narration fragments, separating v5 inputHash', async () => {
  const ch = [{ title: 'Harbor', text: Array.from({ length: 220 }, (_, i) => `harborword${i}`).join(' ') }];
  expect(longPlanningInputHash({ chapters: ch, topic: 'Port trade', targetSeconds: 60, visualSource: 'hybrid' }, 5))
    .not.toBe(longPlanningInputHash({ chapters: ch, topic: 'Port trade', targetSeconds: 60, visualSource: 'ai-stills' }, 5));

  mocks.callLLM.mockImplementation((req) => {
    expect(req.system).toContain('hybrid mode');
    expect(req.system).toContain('stockQuery');
    const slots = JSON.parse(req.messages[0].content.match(/Required scene slots: (\[[^\n]*\])/)![1]) as Array<{ id: string }>;
    const scenes = Object.fromEntries(slots.map((s, idx) => [
      s.id,
      idx === 0
        ? { prompt: 'Wide aerial view of shipping containers at a coastal port at sunrise', purpose: 'illustration', visualKind: 'stock-clip', stockQuery: 'container port aerial sunrise' }
        : idx === 1
          ? { prompt: 'Cargo cranes unloading steel crates onto a wet dock', purpose: 'context', visualKind: 'stock-clip' }
          : { prompt: `Dockworker inspecting manifest ${idx}`, purpose: 'illustration', visualKind: 'ai-still' },
    ]));
    return llm(JSON.stringify({ scenes, audioLayer: 'calm' }));
  });

  const { plan } = await planLongVideoProduction({
    chapters: ch,
    topic: 'Port trade',
    targetSeconds: 60,
    visualSource: 'hybrid',
  });
  expect(plan.visualSource).toBe('hybrid');
  expect(plan.longScenes?.[0]).toMatchObject({ visualKind: 'stock-clip', stockQuery: 'container port aerial sunrise' });
  // When stockQuery is omitted by LLM, fallback derives visual terms from prompt — NEVER raw spoken narration "harborword..."
  expect(plan.longScenes?.[1]?.visualKind).toBe('stock-clip');
  expect(plan.longScenes?.[1]?.stockQuery).not.toContain('harborword');
  expect(plan.longScenes?.[1]?.stockQuery?.toLowerCase()).toContain('cargo');
});
