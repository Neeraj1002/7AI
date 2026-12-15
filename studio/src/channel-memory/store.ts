import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from '../config/paths';
import {
  prismaChannelMemoryRepository,
  type ChannelMemoryRepository,
} from '../models/repositories/channel-memory.repository';
import { ChannelMemoryDataSchema, type ChannelMemoryData } from './schema';

export const DEFAULT_HEADLESS_CHANNEL_MEMORY_PATH = path.resolve(
  DATA_DIR,
  'benchmarks',
  'channel-memory.json',
);

export type ChannelMemorySaveOptions = {
  tenantId?: string;
  expectedVersion?: number;
};

export interface ChannelMemoryStore {
  load(channelId: string): Promise<ChannelMemoryData | null>;
  save(data: ChannelMemoryData, options?: ChannelMemorySaveOptions): Promise<ChannelMemoryData>;
}

type JsonMemoryFileShape = {
  version: 1;
  channels: Record<string, ChannelMemoryData>;
};

async function readJsonFile(filePath: string): Promise<JsonMemoryFileShape> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && 'channels' in parsed) {
      const obj = parsed as { version?: number; channels?: Record<string, unknown> };
      const channels: Record<string, ChannelMemoryData> = {};
      for (const [k, v] of Object.entries(obj.channels ?? {})) {
        const res = ChannelMemoryDataSchema.safeParse(v);
        if (res.success) channels[k] = res.data;
      }
      return { version: 1, channels };
    }
    const single = ChannelMemoryDataSchema.safeParse(parsed);
    if (single.success) {
      return { version: 1, channels: { [single.data.channelId]: single.data } };
    }
    return { version: 1, channels: {} };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: 1, channels: {} };
    }
    throw error;
  }
}

async function writeJsonAtomic(filePath: string, payload: JsonMemoryFileShape): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  await fs.rename(tmpPath, filePath);
}

/**
 * Local JSON-backed `ChannelMemoryStore` for headless CLI R&D runs (`studio/data/benchmarks/channel-memory.json`).
 */
export class JsonChannelMemoryStore implements ChannelMemoryStore {
  readonly filePath: string;

  constructor(filePath: string = DEFAULT_HEADLESS_CHANNEL_MEMORY_PATH) {
    this.filePath = filePath;
  }

  async load(channelId: string): Promise<ChannelMemoryData | null> {
    const file = await readJsonFile(this.filePath);
    return file.channels[channelId] ? structuredClone(file.channels[channelId]) : null;
  }

  async save(data: ChannelMemoryData): Promise<ChannelMemoryData> {
    const validated = ChannelMemoryDataSchema.parse(data);
    const file = await readJsonFile(this.filePath);
    file.channels[validated.channelId] = validated;
    await writeJsonAtomic(this.filePath, file);
    return structuredClone(validated);
  }
}

/**
 * Postgres-backed `ChannelMemoryStore` wrapping `channel-memory.repository.ts` (`channel_memories` table).
 */
export class PostgresChannelMemoryStore implements ChannelMemoryStore {
  private readonly repo: ChannelMemoryRepository;
  private readonly defaultTenantId?: string;
  private readonly lastVersions = new Map<string, number>();

  constructor(options?: { repo?: ChannelMemoryRepository; tenantId?: string }) {
    this.repo = options?.repo ?? prismaChannelMemoryRepository;
    this.defaultTenantId = options?.tenantId;
  }

  async load(channelId: string): Promise<ChannelMemoryData | null> {
    const row = await this.repo.findByChannelId(channelId);
    if (!row) return null;
    this.lastVersions.set(channelId, row.version);
    const parsed = ChannelMemoryDataSchema.safeParse(row.memoryData);
    return parsed.success ? parsed.data : null;
  }

  async save(data: ChannelMemoryData, options?: ChannelMemorySaveOptions): Promise<ChannelMemoryData> {
    const validated = ChannelMemoryDataSchema.parse(data);
    const tenantId = options?.tenantId ?? this.defaultTenantId;
    if (!tenantId) {
      throw new Error(
        `PostgresChannelMemoryStore.save requires tenantId for channel=${validated.channelId}.`,
      );
    }
    const expectedVersion = options?.expectedVersion ?? this.lastVersions.get(validated.channelId);
    const row = await this.repo.upsert({
      tenantId,
      channelId: validated.channelId,
      memoryData: validated,
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    });
    this.lastVersions.set(validated.channelId, row.version);
    return structuredClone(validated);
  }
}

/**
 * In-memory `ChannelMemoryStore` for isolated unit tests.
 */
export class InMemoryChannelMemoryStore implements ChannelMemoryStore {
  private readonly map = new Map<string, ChannelMemoryData>();

  async load(channelId: string): Promise<ChannelMemoryData | null> {
    const found = this.map.get(channelId);
    return found ? structuredClone(found) : null;
  }

  async save(data: ChannelMemoryData): Promise<ChannelMemoryData> {
    const validated = ChannelMemoryDataSchema.parse(data);
    this.map.set(validated.channelId, structuredClone(validated));
    return structuredClone(validated);
  }
}
