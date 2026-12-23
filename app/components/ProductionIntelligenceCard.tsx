import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { color, font, radius, space, type } from '../lib/theme';
import { Card } from './Card';
import { buildProductionIntelligenceView, type ProductionIntelligence } from '../lib/production-intelligence';

// Path B P4-T2: what the AI system decided on this run — story arc, research grounding, Multimodal Critic scorecard,
// self-healing and ChannelMemory applied — from `runs.get().productionIntelligence`. Renders nothing for runs without
// a ProductionBible (legacy runs) or before any section exists.
export function ProductionIntelligenceCard({ intelligence }: { intelligence: ProductionIntelligence | null | undefined }) {
  const view = buildProductionIntelligenceView(intelligence);
  if (!view) return null;
  return (
    <Card>
      <Text style={styles.title}>Production intelligence</Text>
      <Text style={styles.meta}>{view.autonomyLabel}</Text>

      {view.hook ? (
        <Section label="Story arc">
          <Text style={styles.hook}>“{view.hook}”</Text>
          {view.chapters.map((ch) => (
            <Text key={ch} style={styles.body} numberOfLines={1}>
              {ch}
            </Text>
          ))}
        </Section>
      ) : null}

      {view.researchLine ? (
        <Section label="Research">
          <Text style={styles.body}>{view.researchLine}</Text>
          {view.researchGaps.map((g) => (
            <Text key={g} style={styles.warn}>
              ! {g}
            </Text>
          ))}
        </Section>
      ) : null}

      {view.criticLine ? (
        <Section label="Critic scorecard">
          <Text style={styles.body}>{view.criticLine}</Text>
          {view.scores.length > 0 ? (
            <View style={styles.scoreRow}>
              {view.scores.map((s) => (
                <View key={s.label} style={[styles.score, s.low && styles.scoreLow]} accessible accessibilityLabel={`${s.label} ${s.value}`}>
                  <Text style={styles.scoreLabel}>{s.label}</Text>
                  <Text style={[styles.scoreValue, s.low && styles.scoreValueLow]}>{s.value}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </Section>
      ) : null}

      {view.healingLine ? (
        <Section label="Self-healing">
          <Text style={styles.body}>{view.healingLine}</Text>
        </Section>
      ) : null}

      {view.memoryLine ? (
        <Section label="Channel memory">
          <Text style={styles.body}>{view.memoryLine}</Text>
          {view.memoryApplied.map((a) => (
            <Text key={a} style={styles.meta}>
              · {a}
            </Text>
          ))}
        </Section>
      ) : null}

      {view.autonomyDecisions.length > 0 ? (
        <Section label="Decisions made for you">
          {view.autonomyDecisions.map((d) => (
            <Text key={d} style={styles.meta}>
              · {d}
            </Text>
          ))}
        </Section>
      ) : null}
    </Card>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionLabel}>{label}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  title: { ...type.sectionTitle, color: color.ink },
  meta: { ...type.meta, fontSize: 12, lineHeight: 17 },
  section: { gap: 4, marginTop: space.sm },
  sectionLabel: { fontFamily: font.bold, fontSize: 12, color: color.muted, textTransform: 'uppercase', letterSpacing: 0.4 },
  hook: { ...type.bodyStrong, color: color.ink },
  body: { ...type.body, fontSize: 14, color: color.ink },
  warn: { ...type.meta, fontSize: 12, color: color.warnText },
  scoreRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  score: {
    flexDirection: 'row',
    gap: 6,
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: color.surface2,
  },
  scoreLow: { borderWidth: 1, borderColor: color.warnText },
  scoreLabel: { fontFamily: font.semibold, fontSize: 12, color: color.ink },
  scoreValue: { fontFamily: font.black, fontSize: 12, color: color.okText },
  scoreValueLow: { color: color.warnText },
});
