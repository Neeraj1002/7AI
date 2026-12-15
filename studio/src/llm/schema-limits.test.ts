import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { z, type ZodType } from 'zod';
import { ScriptGenerationOutputSchema } from '../agents/script-generation';
import { LongScriptReplySchema } from '../agents/script-generation/long-form';
import { ReviewReplySchema } from '../agents/script-review/review-result';
import {
  GeminiCriticResponseSchema,
  MultimodalVerdictSchema,
  ReferenceTelemetryExtractionSchema,
} from '../agents/video-intelligence';
import { batchReplySchema, LONG_SCENES_PER_BATCH } from '../agents/video-generation/plan-long';
import { ColdReaderSchema, ConceptsReplySchema, CuriosityBriefSchema } from '../packaging/schemas';
import { CompareSchema, CriticSchema, DefectSchema, PayoffSchema } from '../packaging/vision';
import {
  AngleReplySchema,
  ColdReaderReplySchema,
  PairReaderReplySchema,
  PromiseMatchReplySchema,
} from '../story-tests/schemas';
import { StoryArchitectReplySchema } from '../story-tests/story-architect';

export const ANTHROPIC_OPTIONAL_PARAM_LIMIT = 24;

type JsonSchemaNode = Record<string, unknown>;

function resolveJsonRef(ref: string, root: JsonSchemaNode): JsonSchemaNode | undefined {
  if (!ref.startsWith('#/')) return undefined;
  const parts = ref.slice(2).split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur: unknown = root;
  for (const part of parts) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as JsonSchemaNode)[part];
  }
  return cur && typeof cur === 'object' ? (cur as JsonSchemaNode) : undefined;
}

function countJsonSchemaOptionals(
  node: unknown,
  root: JsonSchemaNode,
  activeRefs: Set<string>,
): number {
  if (!node || typeof node !== 'object') return 0;
  const obj = node as JsonSchemaNode;

  if (typeof obj.$ref === 'string') {
    if (activeRefs.has(obj.$ref)) return 0;
    const target = resolveJsonRef(obj.$ref, root);
    if (!target) return 0;
    const nextRefs = new Set(activeRefs);
    nextRefs.add(obj.$ref);
    return countJsonSchemaOptionals(target, root, nextRefs);
  }

  let total = 0;

  if (obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)) {
    const required = new Set(
      Array.isArray(obj.required) ? obj.required.filter((r): r is string => typeof r === 'string') : [],
    );
    for (const [key, propSchema] of Object.entries(obj.properties as Record<string, unknown>)) {
      if (!required.has(key)) total += 1;
      total += countJsonSchemaOptionals(propSchema, root, activeRefs);
    }
  }

  for (const key of ['items', 'additionalProperties', 'not']) {
    if (obj[key] && typeof obj[key] === 'object') {
      total += countJsonSchemaOptionals(obj[key], root, activeRefs);
    }
  }

  for (const key of ['anyOf', 'oneOf', 'allOf', 'prefixItems']) {
    if (Array.isArray(obj[key])) {
      for (const sub of obj[key] as unknown[]) {
        total += countJsonSchemaOptionals(sub, root, activeRefs);
      }
    }
  }

  return total;
}

/**
 * Counts compiled optional properties in a Zod schema's JSON Schema representation,
 * matching Anthropic structured-output grammar limits (<= 24 optional parameters).
 */
export function countSchemaOptionalParams(zodSchema: ZodType): number {
  const jsonSchema = z.toJSONSchema(zodSchema, { unrepresentable: 'any' }) as JsonSchemaNode;
  return countJsonSchemaOptionals(jsonSchema, jsonSchema, new Set());
}

const AUDITED_OUTPUT_SCHEMAS: Array<{ name: string; schema: ZodType }> = [
  { name: 'script-generation/short (ScriptGenerationOutputSchema)', schema: ScriptGenerationOutputSchema },
  { name: 'script-generation/long (LongScriptReplySchema)', schema: LongScriptReplySchema },
  { name: 'script-review (ReviewReplySchema)', schema: ReviewReplySchema },
  { name: 'video-intelligence (MultimodalVerdictSchema)', schema: MultimodalVerdictSchema },
  { name: 'video-intelligence (GeminiCriticResponseSchema)', schema: GeminiCriticResponseSchema },
  { name: 'video-intelligence (ReferenceTelemetryExtractionSchema)', schema: ReferenceTelemetryExtractionSchema },
  { name: 'packaging (CuriosityBriefSchema)', schema: CuriosityBriefSchema },
  { name: 'packaging (ConceptsReplySchema)', schema: ConceptsReplySchema },
  { name: 'packaging (ColdReaderSchema)', schema: ColdReaderSchema },
  { name: 'packaging/vision (DefectSchema)', schema: DefectSchema },
  { name: 'packaging/vision (CriticSchema)', schema: CriticSchema },
  { name: 'packaging/vision (PayoffSchema)', schema: PayoffSchema },
  { name: 'packaging/vision (CompareSchema)', schema: CompareSchema },
  { name: 'story-tests (AngleReplySchema)', schema: AngleReplySchema },
  { name: 'story-tests (PairReaderReplySchema)', schema: PairReaderReplySchema },
  { name: 'story-tests (ColdReaderReplySchema)', schema: ColdReaderReplySchema },
  { name: 'story-tests (PromiseMatchReplySchema)', schema: PromiseMatchReplySchema },
  { name: 'story-tests (StoryArchitectReplySchema)', schema: StoryArchitectReplySchema },
];

// Every non-test file outside src/llm/ that sends an outputSchema to callLLM (directly,
// via callLLMJson, or via callJson). Any new site must be audited and added here + above.
const ALLOWED_STRUCTURED_OUTPUT_CALL_SITES = new Set([
  'agents/script-generation/index.ts',
  'agents/script-review/index.ts',
  'agents/video-intelligence/index.ts',
  'agents/video-intelligence/multimodal-critic.ts',
  'llm/canary.ts',
  'packaging/generate.ts',
  'packaging/vision.ts',
  'research/client.ts',
  'story-tests/angle-step.ts',
  'story-tests/run-script-check.ts',
  'story-tests/story-architect.ts',
]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(full);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [full] : [];
  });
}

describe('Anthropic structured-output optional-parameter limits', () => {
  it.each(AUDITED_OUTPUT_SCHEMAS)('$name has <= 24 optional parameters', ({ schema }) => {
    expect(countSchemaOptionalParams(schema)).toBeLessThanOrEqual(ANTHROPIC_OPTIONAL_PARAM_LIMIT);
  });

  it('flags long-form batchReplySchema(12) as exceeding the 24-optional-parameter limit', () => {
    const ids = Array.from({ length: LONG_SCENES_PER_BATCH }, (_, i) => `scene_${i}`);
    const count = countSchemaOptionalParams(batchReplySchema(ids));
    expect(count).toBeGreaterThan(ANTHROPIC_OPTIONAL_PARAM_LIMIT);
  });

  it('tracks every outputSchema / callLLMJson / callJson call site outside src/llm/, including plan.ts and plan-long.ts', () => {
    const srcRoot = join(__dirname, '..');
    const llmDir = __dirname;
    const files = sourceFiles(srcRoot).filter((f) => !f.startsWith(llmDir + sep));
    const discovered: string[] = [];

    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const rel = relative(srcRoot, file).replace(/\\/g, '/');
      if (/\boutputSchema\s*:|\bcallLLMJson\s*\(|\bcallJson\s*\(/.test(text)) {
        discovered.push(rel);
      }
    }

    expect(discovered.sort()).toEqual(
      [...ALLOWED_STRUCTURED_OUTPUT_CALL_SITES].filter((p) => !p.startsWith('llm/')).sort(),
    );

    const planLongSource = readFileSync(join(srcRoot, 'agents/video-generation/plan-long.ts'), 'utf8');
    expect(planLongSource).not.toMatch(/outputSchema\s*:/);

    const planShortSource = readFileSync(join(srcRoot, 'agents/video-generation/plan.ts'), 'utf8');
    expect(planShortSource).not.toMatch(/outputSchema\s*:/);
  });
});
