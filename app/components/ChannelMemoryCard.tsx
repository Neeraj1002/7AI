import React from 'react';
import { View, Text, StyleSheet, ActivityIndicator, Pressable } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useTRPC } from '../lib/trpc';
import { MEMORY_LOAD_ERROR, memoryCardView } from '../lib/channel-memory';
import { Card } from './Card';
import { color, font, space, type } from '../lib/theme';

// Path B P4-T3: read-only "What This Channel Learned" (ChannelMemory). Only verified lessons are listed as learned;
// nothing here can be edited, and a fresh channel gets one helpful line.
export function ChannelMemoryCard({ channelId }: { channelId: string }) {
  const trpc = useTRPC();
  const q = useQuery(trpc.channels.getMemorySummary.queryOptions({ channelId }));

  return (
    <Card>
      <Text style={styles.title}>What this channel learned</Text>
      {q.isLoading ? (
        <ActivityIndicator />
      ) : q.isError ? (
        <View style={styles.row}>
          <Text style={[styles.meta, styles.flex]}>{MEMORY_LOAD_ERROR}</Text>
          <Pressable onPress={() => void q.refetch()} accessibilityRole="button">
            <Text style={styles.retry}>Try again</Text>
          </Pressable>
        </View>
      ) : (
        (() => {
          const view = memoryCardView(q.data);
          if (view.empty) return <Text style={styles.meta}>{view.text}</Text>;
          return (
            <>
              <Text style={styles.meta}>{view.episodesLine}</Text>
              <Section title="Hooks that work" items={view.hooks} />
              <Section title="Drop-off hazards avoided" items={view.hazards} />
              {view.mixLine ? (
                <>
                  <Text style={styles.sub}>Typical visual mix</Text>
                  <Text style={styles.body}>{view.mixLine}</Text>
                </>
              ) : null}
              {view.lexicon.length > 0 ? (
                <>
                  <Text style={styles.sub}>Series visual language</Text>
                  {view.lexicon.map((m) => (
                    <Text key={m.title} style={styles.body}>
                      <Text style={styles.strong}>{m.title}</Text> · {m.detail}
                    </Text>
                  ))}
                </>
              ) : null}
              {view.tentativeLine ? <Text style={styles.meta}>{view.tentativeLine}</Text> : null}
            </>
          );
        })()
      )}
    </Card>
  );
}

function Section({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <>
      <Text style={styles.sub}>{title}</Text>
      {items.map((t) => (
        <Text key={t} style={styles.body}>
          • {t}
        </Text>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  title: { ...type.sectionTitle, color: color.ink },
  sub: { fontFamily: font.bold, fontSize: 12, color: color.muted, marginTop: space.xs },
  body: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, color: color.ink },
  strong: { fontFamily: font.semibold },
  meta: { ...type.meta },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  flex: { flex: 1 },
  retry: { fontFamily: font.black, fontSize: 13, color: color.ink },
});
