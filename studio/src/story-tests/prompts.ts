import type { ColdReaderReply } from './schemas';

export { anglesSystem, coldReaderSystem, pairReaderSystem, promiseMatchSystem } from '../prompts/system-prompts';

export type VideoFormat = 'short' | 'long';

function escapeBlock(text: string, tag: string): string {
  return text.replace(new RegExp(`<\\/${tag}>`, 'gi'), `<\\/${tag}>`);
}

export function anglesUser(topic: string, constraints: string[]): string {
  return `<subject>${topic}</subject>\n<constraints>${constraints.join('\n')}</constraints>`;
}

export function pairReaderUser(items: Array<{ id: string; title: string; promise: string }>): string {
  return items.map((i) => `${i.id}. ${i.title}\n   ${i.promise}`).join('\n\n');
}

export function coldReaderUser(scriptText: string): string {
  return `<script-data>\n${escapeBlock(scriptText, 'script-data')}\n</script-data>`;
}

export function promiseMatchUser(
  promiseUsed: { title: string; promise: string },
  reader: Pick<ColdReaderReply, 'about' | 'remembered'>,
): string {
  const safeTitle = escapeBlock(promiseUsed.title, 'promise');
  const safePromise = escapeBlock(promiseUsed.promise, 'promise');
  const safeAbout = escapeBlock(reader.about, 'reader-answers');
  const safeRemembered = escapeBlock(reader.remembered, 'reader-answers');
  return [
    `<promise>\nTitle: ${safeTitle}\nPromise: ${safePromise}\n</promise>`,
    `<reader-answers>\nAbout: ${safeAbout}\nRemembered: ${safeRemembered}\n</reader-answers>`,
  ].join('\n\n');
}
