import { describe, it, expect } from 'vitest';
import { ScriptReviewOutputSchema, SYSTEM_PROMPT, LONG_FORM_SYSTEM_PROMPT, buildUserMessage, buildReviewSystemPrompt } from './index';

const output = {
  score: 8,
  notes: 'ok',
  hookScore: 7,
  hookNotes: 'ok',
  videoGenFit: { fitsLengthLimit: true, pacingRealistic: true, visualsProducible: true, flags: [] },
  factualConcerns: [],
};

describe('script-review', () => {
  it('defaults styleGuideViolations to [] for outputs stored before the field existed', () => {
    expect(ScriptReviewOutputSchema.parse(output).styleGuideViolations).toEqual([]);
  });

  it('accepts styleGuideViolations and rejects a wrong type', () => {
    expect(ScriptReviewOutputSchema.parse({ ...output, styleGuideViolations: ['x'] }).styleGuideViolations).toEqual(['x']);
    expect(ScriptReviewOutputSchema.safeParse({ ...output, styleGuideViolations: 'x' }).success).toBe(false);
  });

  it('describes supported stock and still production without changing reviewer output', () => {
    expect(SYSTEM_PROMPT).toContain('licensed stock footage or generated still images');
    expect(SYSTEM_PROMPT).toContain('Real stock footage may contain genuine motion');
    expect(LONG_FORM_SYSTEM_PROMPT).toMatch(/generated\s+still images animated with supported FFmpeg pan\/zoom/);
    expect(LONG_FORM_SYSTEM_PROMPT).toContain('SRT subtitle artifact');
    expect(LONG_FORM_SYSTEM_PROMPT).toContain('A reconstruction is an illustration');
    expect(LONG_FORM_SYSTEM_PROMPT).not.toMatch(/Runway|HunyuanVideo|continuous AI-generated cinematic video clips/i);
  });

  it('the prompt asks for styleGuideViolations and no longer hardcodes 30-60', () => {
    expect(buildReviewSystemPrompt({})).toContain('"findings"');
    expect(buildReviewSystemPrompt({})).not.toContain('scoreAudit');
    expect(SYSTEM_PROMPT).not.toContain('30-60');
  });

  it('the user message carries the brief, banned lists and target only when given', () => {
    const base = { scriptText: 's', captions: 'c', nicheDescription: 'n' };
    expect(buildUserMessage(base)).toContain('Script:\ns\n\nCaptions:\nc');
    const msg = buildUserMessage({ ...base, briefText: 'B', bannedOpeners: ['Did you know'], bannedEndings: ['Bye'], targetSeconds: 30 });
    expect(msg).toContain('Original brief:\nB');
    expect(msg).toContain('Explicit banned openings: Did you know');
    expect(msg).toContain('Explicit banned endings: Bye');
    expect(msg).toContain('approximately 30 seconds');
  });
});
