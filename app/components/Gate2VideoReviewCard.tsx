import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { Card } from './Card';
import { StatusChip } from './StatusChip';
import { ClampedText } from './ClampedText';
import { SecondaryButton } from './Buttons';
import { ConfirmSheet } from './ConfirmSheet';
import { mmss } from '../lib/long-video';
import { color, font, radius, space, type } from '../lib/theme';

export type VideoReviewFinding = {
  id: string;
  severity: 'material' | 'optional';
  summary: string;
  sceneId: string | null;
  timestampSeconds: number | null;
  expected: string | null;
  observed: string | null;
  canSeek: boolean;
};

export type VideoReviewSuggestion = {
  id: string;
  summary: string;
  sceneId: string | null;
  timestampSeconds: number | null;
  canSeek: boolean;
};

export type VideoReviewOption = {
  available: boolean;
  changes: string[];
  reused: string[];
  estimatedCostUsd: number | null;
  unavailableReason: string | null;
};

export type Gate2VideoReviewData = {
  status: 'clean' | 'optional_only' | 'material_defect' | 'review_unavailable';
  unavailableTitle: string | null;
  rationale: string;
  uncheckedNotes: string[];
  findings: VideoReviewFinding[];
  optionalSuggestions: VideoReviewSuggestion[];
  repairVerification: {
    repaired: boolean;
    originalDefect: string;
    sceneId: string;
    timestampSeconds: number | null;
    verificationStatus: 'passed' | 'failed' | 'unavailable';
    verificationDetail: string;
  } | null;
  autoApproved: {
    isAutoApproved: boolean;
    decidedAt: string | null;
    gate2Enabled: boolean;
  };
  remakeOptions: {
    fullRemake: VideoReviewOption;
    stockToAiStills: VideoReviewOption;
    manualRereview: {
      available: boolean;
      estimatedCostUsd: number | null;
      disclosesCost: boolean;
      targetCut: string;
    };
  };
};

type PendingPaidAction = 'rereview' | 'full_remake' | 'switch_to_ai_stills' | null;

export function Gate2VideoReviewCard({
  review,
  cutKey,
  fallbackPassed,
  fallbackRationale,
  regensUsed,
  autoRegenCap,
  chapterWarning,
  canSeekPlayer,
  pendingAction,
  actionError,
  onSeek,
  onRereview,
  onFullRemake,
  onSwitchToAiStills,
  embeddedQuality,
}: {
  review: Gate2VideoReviewData | null | undefined;
  cutKey?: string;
  fallbackPassed?: boolean;
  fallbackRationale?: string;
  regensUsed?: number;
  autoRegenCap: number;
  chapterWarning?: string | null;
  canSeekPlayer: boolean;
  pendingAction?: boolean;
  actionError?: string | null;
  onSeek?: (seconds: number) => void;
  onRereview?: (authorizationKey: string) => void;
  onFullRemake?: (authorizationKey: string) => void;
  onSwitchToAiStills?: (authorizationKey: string) => void;
  embeddedQuality?: React.ReactNode;
}) {
  const [confirmAction, setConfirmAction] = useState<PendingPaidAction>(null);

  const status = review?.status ?? (fallbackPassed === undefined ? 'review_unavailable' : fallbackPassed ? 'clean' : 'material_defect');
  const chip =
    status === 'clean'
      ? ({ kind: 'ok', label: 'Passed' } as const)
      : status === 'optional_only'
        ? ({ kind: 'ok', label: 'Passed · optional notes' } as const)
        : status === 'review_unavailable'
          ? ({ kind: 'attention', label: 'Video review unavailable' } as const)
          : ({ kind: 'failed', label: 'Needs review' } as const);

  const openConfirm = (action: Exclude<PendingPaidAction, null>) => {
    setConfirmAction(action);
  };

  const authKey = confirmAction ? `${cutKey ?? 'gate2'}:${confirmAction}` : '';

  const confirmCopy = (() => {
    if (confirmAction === 'rereview') {
      const cost = review?.remakeOptions.manualRereview.estimatedCostUsd;
      return {
        title: 'Run video review again?',
        body: `Re-checks the saved video cut without re-rendering.${cost !== null && cost !== undefined ? ` Estimated additional spend: $${cost.toFixed(2)}.` : ''}`,
        label: 'Run review again',
      };
    }
    if (confirmAction === 'switch_to_ai_stills') {
      const opt = review?.remakeOptions.stockToAiStills;
      const cost = opt?.estimatedCostUsd;
      return {
        title: 'Switch to AI stills?',
        body: `Changes: ${opt?.changes.join('; ') ?? 'AI-generated stills'}. Reuses: ${opt?.reused.join('; ') ?? 'Approved script'}.${cost !== null && cost !== undefined ? ` Estimated additional spend: $${cost.toFixed(2)}.` : ''}`,
        label: 'Switch to AI stills',
      };
    }
    const opt = review?.remakeOptions.fullRemake;
    const cost = opt?.estimatedCostUsd;
    return {
      title: 'Start full video remake?',
      body: `Changes: ${opt?.changes.join('; ') ?? 'Visual scenes and render'}. Reuses: ${opt?.reused.join('; ') ?? 'Approved script'}.${cost !== null && cost !== undefined ? ` Estimated additional spend: $${cost.toFixed(2)}.` : ''}`,
      label: 'Start full remake',
    };
  })();

  const rationale = review?.rationale || fallbackRationale;
  const fullRemake = review?.remakeOptions.fullRemake;
  const stockSwitch = review?.remakeOptions.stockToAiStills;
  const rereview = review?.remakeOptions.manualRereview;

  return (
    <Card>
      <View style={styles.header}>
        <Text style={styles.title}>Video review</Text>
        <StatusChip kind={chip.kind} label={chip.label} />
      </View>

      {review?.autoApproved.isAutoApproved ? (
        <View style={styles.bannerNeutral}>
          <Text style={styles.bannerTitle}>Auto-approved (Gate 2 off for this channel)</Text>
          {review.autoApproved.decidedAt ? (
            <Text style={styles.meta}>Approved automatically on {new Date(review.autoApproved.decidedAt).toLocaleString()}.</Text>
          ) : null}
        </View>
      ) : null}

      {status === 'review_unavailable' ? (
        <View style={styles.bannerWarn}>
          <Text style={styles.bannerWarnTitle}>{review?.unavailableTitle ?? 'Video review unavailable'}</Text>
          {(review?.uncheckedNotes ?? ['Automated visual review could not finish on this cut.']).map((note, idx) => (
            <Text key={idx} style={styles.bannerWarnText}>• {note}</Text>
          ))}
          {rereview?.available && onRereview ? (
            <SecondaryButton
              label={
                rereview.estimatedCostUsd !== null
                  ? `Run review again (~$${rereview.estimatedCostUsd.toFixed(2)})`
                  : 'Run review again'
              }
              icon="refresh-cw"
              disabled={pendingAction}
              onPress={() => openConfirm('rereview')}
            />
          ) : null}
        </View>
      ) : null}

      {review?.repairVerification?.repaired ? (
        <View style={styles.sectionBox}>
          <Text style={styles.sectionLabel}>Targeted repair verification · {review.repairVerification.verificationStatus.toUpperCase()}</Text>
          <Text style={styles.bodyText}>
            Original defect ({review.repairVerification.sceneId}
            {review.repairVerification.timestampSeconds !== null ? ` at ${mmss(review.repairVerification.timestampSeconds)}` : ''}): {review.repairVerification.originalDefect}
          </Text>
          <Text style={styles.meta}>{review.repairVerification.verificationDetail}</Text>
        </View>
      ) : null}

      {review && review.findings.length > 0 ? (
        <View style={styles.list}>
          <Text style={styles.sectionLabel}>Material issues</Text>
          {review.findings.map((f) => (
            <View key={f.id} style={styles.findingBox}>
              <View style={styles.findingTop}>
                <Text style={styles.findingMeta}>
                  {f.sceneId ?? 'Scene'}
                  {f.timestampSeconds !== null ? ` · ${mmss(f.timestampSeconds)}` : ''}
                </Text>
                {f.canSeek && f.timestampSeconds !== null && canSeekPlayer && onSeek ? (
                  <Pressable
                    onPress={() => onSeek(f.timestampSeconds!)}
                    style={styles.seekBtn}
                    accessibilityRole="button"
                    accessibilityLabel={`Seek to ${mmss(f.timestampSeconds)}`}
                  >
                    <Feather name="play" size={12} color={color.accentText} />
                    <Text style={styles.seekText}>Jump to {mmss(f.timestampSeconds)}</Text>
                  </Pressable>
                ) : null}
              </View>
              <Text style={styles.bodyText}>{f.summary}</Text>
              {f.expected ? <Text style={styles.meta}>Expected: {f.expected}</Text> : null}
              {f.observed ? <Text style={styles.meta}>Observed: {f.observed}</Text> : null}
            </View>
          ))}
        </View>
      ) : null}

      {review && review.optionalSuggestions.length > 0 ? (
        <View style={styles.list}>
          <Text style={styles.sectionLabel}>Optional suggestions</Text>
          {review.optionalSuggestions.map((s) => (
            <View key={s.id} style={styles.suggestionBox}>
              <View style={styles.findingTop}>
                <Text style={styles.findingMeta}>
                  {s.sceneId ?? 'General'}
                  {s.timestampSeconds !== null ? ` · ${mmss(s.timestampSeconds)}` : ''}
                </Text>
                {s.canSeek && s.timestampSeconds !== null && canSeekPlayer && onSeek ? (
                  <Pressable onPress={() => onSeek(s.timestampSeconds!)} style={styles.seekBtn} accessibilityRole="button">
                    <Feather name="play" size={12} color={color.accentText} />
                    <Text style={styles.seekText}>Jump to {mmss(s.timestampSeconds)}</Text>
                  </Pressable>
                ) : null}
              </View>
              <Text style={styles.meta}>{s.summary}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {rationale ? (
        <ClampedText lines={3} style={styles.meta} text={rationale} moreLabel="Read full review" lessLabel="Show less" />
      ) : null}

      {regensUsed !== undefined ? (
        <Text style={styles.meta}>Regenerations used: {regensUsed} of {autoRegenCap}</Text>
      ) : null}

      {chapterWarning ? (
        <View style={styles.bannerWarn}>
          <Text style={styles.bannerWarnText}>Chapters won&apos;t be added to the description: {chapterWarning}.</Text>
        </View>
      ) : null}

      {review && (fullRemake || stockSwitch?.estimatedCostUsd !== null || stockSwitch?.unavailableReason) ? (
        <View style={styles.actionsBox}>
          <Text style={styles.sectionLabel}>Creator remake & source options</Text>
          {fullRemake ? (
            <View style={styles.optionRow}>
              <Text style={styles.meta}>
                Full remake: changes {fullRemake.changes.join(', ').toLowerCase()}; reuses {fullRemake.reused.join(', ').toLowerCase()}.
                {fullRemake.estimatedCostUsd !== null ? ` Est. +$${fullRemake.estimatedCostUsd.toFixed(2)}.` : ''}
              </Text>
              {fullRemake.available && fullRemake.estimatedCostUsd !== null && onFullRemake ? (
                <SecondaryButton
                  label={`Full remake (~$${fullRemake.estimatedCostUsd.toFixed(2)})`}
                  icon="rotate-cw"
                  disabled={pendingAction}
                  onPress={() => openConfirm('full_remake')}
                />
              ) : fullRemake.unavailableReason ? (
                <Text style={styles.disabledHint}>{fullRemake.unavailableReason}</Text>
              ) : null}
            </View>
          ) : null}

          {stockSwitch && (stockSwitch.available || stockSwitch.unavailableReason) ? (
            <View style={styles.optionRow}>
              <Text style={styles.meta}>
                Stock to AI stills: {stockSwitch.changes.join(', ')}. Reuses {stockSwitch.reused.join(', ').toLowerCase()}.
                {stockSwitch.estimatedCostUsd !== null ? ` Est. +$${stockSwitch.estimatedCostUsd.toFixed(2)}.` : ''}
              </Text>
              {stockSwitch.available && stockSwitch.estimatedCostUsd !== null && onSwitchToAiStills ? (
                <SecondaryButton
                  label={`Switch to AI stills (~$${stockSwitch.estimatedCostUsd.toFixed(2)})`}
                  icon="image"
                  disabled={pendingAction}
                  onPress={() => openConfirm('switch_to_ai_stills')}
                />
              ) : stockSwitch.unavailableReason ? (
                <Text style={styles.disabledHint}>{stockSwitch.unavailableReason}</Text>
              ) : null}
            </View>
          ) : null}
          {actionError ? <Text style={styles.errorText}>{actionError}</Text> : null}
        </View>
      ) : null}

      {embeddedQuality}

      <ConfirmSheet
        visible={confirmAction !== null}
        onClose={() => setConfirmAction(null)}
        icon={confirmAction === 'switch_to_ai_stills' ? 'image' : 'rotate-cw'}
        title={confirmCopy.title}
        body={confirmCopy.body}
        confirmLabel={confirmCopy.label}
        isConfirming={Boolean(pendingAction)}
        onConfirm={() => {
          const action = confirmAction;
          setConfirmAction(null);
          if (action === 'rereview') onRereview?.(authKey);
          else if (action === 'switch_to_ai_stills') onSwitchToAiStills?.(authKey);
          else if (action === 'full_remake') onFullRemake?.(authKey);
        }}
      />
    </Card>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  title: { ...type.sectionTitle, color: color.ink },
  meta: { ...type.meta, color: color.muted },
  bodyText: { ...type.body, color: color.ink },
  sectionLabel: { ...type.meta, color: color.ink, fontFamily: font.semibold },
  list: { gap: space.xs },
  sectionBox: { backgroundColor: color.surface2, borderRadius: radius.md, padding: space.sm, gap: 4 },
  findingBox: { backgroundColor: color.accentSoft, borderRadius: radius.md, padding: space.sm, gap: 4 },
  suggestionBox: { backgroundColor: color.surface2, borderRadius: radius.md, padding: space.sm, gap: 4 },
  findingTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  findingMeta: { ...type.meta, color: color.ink, fontFamily: font.semibold },
  seekBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.sm,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: color.accentSoft,
  },
  seekText: { ...type.meta, color: color.accentText, fontFamily: font.semibold },
  bannerNeutral: { backgroundColor: color.okBg, borderRadius: radius.md, padding: space.sm, gap: 2 },
  bannerTitle: { ...type.meta, color: color.okText, fontFamily: font.semibold },
  bannerWarn: { backgroundColor: color.warnBg, borderRadius: radius.md, padding: space.sm, gap: space.xs },
  bannerWarnTitle: { ...type.meta, color: color.warnText, fontFamily: font.semibold },
  bannerWarnText: { ...type.meta, color: color.warnText },
  actionsBox: { borderTopWidth: 1, borderTopColor: color.border, paddingTop: space.sm, gap: space.sm },
  optionRow: { gap: space.xs },
  disabledHint: { ...type.meta, color: color.muted, fontStyle: 'italic' },
  errorText: { ...type.meta, color: color.danger },
});
