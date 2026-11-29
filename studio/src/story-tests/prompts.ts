export { anglesSystem, pairReaderSystem } from '../prompts/system-prompts';

export type VideoFormat = 'short' | 'long';

export function anglesUser(topic: string, constraints: string[]): string {
  return `<subject>${topic}</subject>\n<constraints>${constraints.join('\n')}</constraints>`;
}

export function pairReaderUser(items: Array<{ id: string; title: string; promise: string }>): string {
  return items.map((i) => `${i.id}. ${i.title}\n   ${i.promise}`).join('\n\n');
}
