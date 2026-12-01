import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import { color, font, space } from '../lib/theme';
import { PrimaryButton, SecondaryButton } from './Buttons';
import { Card } from './Card';
import { ClampedText } from './ClampedText';
import {
  defaultSelectedFindingIds,
  extractReviewFindings,
  findingSelectionId,
  gate1Lists,
  repeatTopicBanner,
  toggleFindingId,
  type ScriptReview,
  type ScriptReviewRetry,
} from '../lib/gate1-review';

// Sprint 4 FE E6 — amber banner at the top of Gate 1; tapping opens the earlier run.
export function RepeatTopicBanner({ review }: { review: ScriptReview }) {
  const banner = repeatTopicBanner(review);
  if (!banner) return null;
  return (
    <Pressable
      style={styles.banner}
      onPress={() => router.push({ pathname: '/run/[id]', params: { id: banner.runId } })}
      accessibilityRole="link"
      accessibilityLabel={banner.text}
    >
      <View style={styles.bannerBody}>
        <Text style={styles.bannerText}>{banner.text}</Text>
        <Text style={styles.bannerLink}>Open that run ›</Text>
      </View>
    </Pressable>
  );
}

function ListCard({ title, items, tint }: { title: string; items: string[]; tint?: boolean }) {
  if (items.length === 0) return null;
  return (
    <Card style={tint ? styles.tint : undefined}>
      <Text style={styles.title}>
        {title} · {items.length}
      </Text>
      {items.map((item, i) => (
        <View key={i} style={styles.item}>
          <Text style={[styles.bullet, tint && styles.bulletWarn]}>•</Text>
          <ClampedText lines={3} style={[styles.itemText, tint && styles.itemTextWarn]} text={item} />
        </View>
      ))}
    </Card>
  );
}

function Finding({
  finding,
  selectable,
  checked,
  onToggle,
}: {
  finding: NonNullable<ScriptReview>['findings'][number];
  selectable?: boolean;
  checked?: boolean;
  onToggle?: () => void;
}) {
  const text = [finding.explanation, finding.location && `Location: ${finding.location}`,
    finding.quote && `Script: “${finding.quote}”`, finding.briefDetail && `Brief: ${finding.briefDetail}`,
    finding.suggestedEdit && `Suggested edit: ${finding.suggestedEdit}`].filter(Boolean).join('\n\n');
  return <View style={{ gap: space.xs }}>
    {selectable ? (
      <Pressable
        onPress={onToggle}
        hitSlop={6}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: Boolean(checked) }}
        aria-checked={Boolean(checked)}
        accessibilityLabel={`Select fix: ${finding.title}`}
        style={styles.findingToggleRow}
      >
        <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
          {checked ? <Feather name="check" size={14} color={color.onAccent} /> : null}
        </View>
        <Text style={[styles.title, styles.findingTitle]}>{finding.title}</Text>
      </Pressable>
    ) : (
      <Text style={styles.title}>{finding.title}</Text>
    )}
    <ClampedText lines={5} text={text} style={styles.itemText} moreLabel="Read full finding" lessLabel="Show less" />
  </View>;
}

// One typed server presentation for the summary, findings and version identity.
export function Gate1ReviewCards({
  review,
  retry,
  pending,
  error,
  onRetry,
  earlierDraft,
  inProgress,
  selectable = true,
  selectedFindingIds,
  onToggleFinding,
  onApplyFixes,
  applyFixesPending,
  applyFixesDisabled,
  applyFixesError,
}: {
  review: ScriptReview;
  retry?: ScriptReviewRetry;
  pending?: boolean;
  error?: string | null;
  onRetry?: () => void;
  earlierDraft?: boolean;
  inProgress?: boolean;
  selectable?: boolean;
  selectedFindingIds?: ReadonlySet<string>;
  onToggleFinding?: (findingId: string) => void;
  onApplyFixes?: (selectedIds: ReadonlySet<string>) => void;
  applyFixesPending?: boolean;
  applyFixesDisabled?: boolean;
  applyFixesError?: string | null;
}) {
  const sources = gate1Lists(review).sources;
  const reviewing = pending || inProgress || review?.state === 'in_progress';
  const reviewKey = review ? (review.reviewAttemptId ?? review.generationAttemptId ?? 'current') : null;
  const [localSelection, setLocalSelection] = useState<{ key: string | null; ids: Set<string> } | null>(null);
  const effectiveSelected = useMemo(() => {
    if (selectedFindingIds) return selectedFindingIds;
    if (localSelection && localSelection.key === reviewKey) return localSelection.ids;
    return defaultSelectedFindingIds(review);
  }, [selectedFindingIds, localSelection, reviewKey, review]);

  const handleToggle = (id: string) => {
    if (onToggleFinding) {
      onToggleFinding(id);
      return;
    }
    setLocalSelection({ key: reviewKey, ids: toggleFindingId(effectiveSelected, id) });
  };

  const allFindings = useMemo(() => extractReviewFindings(review), [review]);
  const selectedCount = allFindings.filter((f) => effectiveSelected.has(f.id)).length;
  const showCheckboxes = selectable && !reviewing && allFindings.length > 0;

  return <>
    <Card style={review?.attention?.length ? styles.tint : undefined}>
      {earlierDraft ? <Text style={styles.itemText}>Feedback on the original draft. Your saved edit is shown below.</Text> : null}
      <Text style={styles.title}>{reviewing ? 'Reviewing your script' : review?.headline ?? 'Script not reviewed yet'}</Text>
      <Text style={styles.itemText}>{reviewing ? 'Your saved draft is available below.' : review?.summary ?? 'The saved draft remains available. No review has been recorded yet.'}</Text>
      {!reviewing && review?.notice ? <Text style={styles.itemText}>{review.notice}</Text> : null}
      {reviewing ? (
        <ActivityIndicator accessibilityLabel="Script review in progress" />
      ) : (
        review?.attention?.map((finding, index) => {
          const id = findingSelectionId('attention', index);
          return (
            <Finding
              key={id}
              finding={finding}
              selectable={showCheckboxes}
              checked={effectiveSelected.has(id)}
              onToggle={() => handleToggle(id)}
            />
          );
        })
      )}
      {review?.outcome === 'unavailable' && onRetry ? <>
        {retry?.available || pending ? <>
          <Text style={styles.itemText}>Uses one paid review call</Text>
          <SecondaryButton label="Retry script review" loading={pending} disabled={!retry?.available || pending} onPress={onRetry} />
        </> : null}
        {retry?.reason ? <Text style={styles.itemTextWarn}>{retry.reason}</Text> : null}
      </> : null}
      {error ? <Text accessibilityRole="alert" style={styles.itemTextWarn}>{error}</Text> : null}
    </Card>
    {!reviewing && review && review.optional?.length > 0 ? <Card>
      <Text style={styles.title}>Optional suggestions</Text>
      {review.optional.map((finding, index) => {
        const id = findingSelectionId('optional', index);
        return (
          <Finding
            key={id}
            finding={finding}
            selectable={showCheckboxes}
            checked={effectiveSelected.has(id)}
            onToggle={() => handleToggle(id)}
          />
        );
      })}
    </Card> : null}
    {showCheckboxes && onApplyFixes ? (
      <View style={styles.applyWrap}>
        {applyFixesError ? <Text accessibilityRole="alert" style={styles.applyError}>{applyFixesError}</Text> : null}
        <PrimaryButton
          label={selectedCount > 0 ? `Apply selected fixes (${selectedCount})` : 'Apply selected fixes'}
          icon="zap"
          loading={Boolean(applyFixesPending)}
          loadingLabel="Applying fixes…"
          disabled={selectedCount === 0 || Boolean(applyFixesPending) || Boolean(applyFixesDisabled)}
          onPress={() => onApplyFixes(effectiveSelected)}
        />
      </View>
    ) : null}
    <ListCard title="Sources you gave" items={sources} />
  </>;
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: color.warnBg,
    borderRadius: 14,
    minHeight: 44,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  bannerBody: { flex: 1, gap: 4 },
  bannerText: { fontFamily: font.bold, fontSize: 13, lineHeight: 18, color: color.warnText },
  bannerLink: { fontFamily: font.black, fontSize: 13, lineHeight: 18, color: color.warnText },
  // Board "Gate 1": the Factual concerns card is a lighter amber (#FFFBEF) with amber text.
  tint: { backgroundColor: color.warnSoft },
  title: { fontFamily: font.black, fontSize: 15, color: color.ink },
  findingToggleRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 36 },
  findingTitle: { flex: 1 },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: color.inputBorder,
    backgroundColor: color.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: {
    backgroundColor: color.accent,
    borderColor: color.accent,
  },
  applyWrap: { gap: space.xs },
  applyError: { fontFamily: font.semibold, fontSize: 13, lineHeight: 18, color: color.danger },
  item: { flexDirection: 'row', gap: space.xs, alignItems: 'flex-start' },
  bullet: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, color: color.ink },
  itemText: { flexShrink: 1, fontFamily: font.regular, fontSize: 14, lineHeight: 20, color: color.ink },
  itemTextWarn: { color: color.warnText },
  bulletWarn: { color: color.warnText },
});
