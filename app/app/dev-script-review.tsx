import React, { useRef, useState } from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native';
import { Redirect } from 'expo-router';
import { Screen } from '../components/Screen';
import { FormScreen } from '../components/FormScreen';
import { Gate1ReviewCards } from '../components/Gate1ReviewCards';
import { GateActionBar } from '../components/GateActionBar';
import { BottomActionBar } from '../components/BottomActionBar';
import { ScriptVersionsCard } from '../components/ScriptVersionsCard';
import { RunCard } from './(app)/(tabs)/notifications';
import { buildInboxCards } from '../lib/inbox';
import { scriptVersionsOf } from '../lib/script-versions';
import { checkChapters } from '../lib/script-editor';
import type { ScriptReview, ScriptReviewRetry } from '../lib/gate1-review';
import fixture from '../lib/task6-review-fixtures.json';
import { color, font, space, type } from '../lib/theme';

// Development-only component walkthrough. All actions use local fixture state;
// backend provider counts and API behavior are verified in Studio's mock suite.
export default function DevScriptReview() {
  if (!__DEV__) return <Redirect href="/" />;
  return <Fixtures />;
}

function Fixtures() {
  const reviews = fixture.reviews as Record<string, ScriptReview>;
  const [screen, setScreen] = useState<'inbox' | 'run'>('inbox');
  const [sample, setSample] = useState('material');
  const [review, setReview] = useState<ScriptReview>(reviews.material);
  const [gateEnabled, setGateEnabled] = useState(true);
  const [retryMode, setRetryMode] = useState<'success' | 'failure' | 'budget'>('success');
  const [pending, setPending] = useState(false);
  const [decisionPending, setDecisionPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [decision, setDecision] = useState<'approved' | 'edited' | 'rejected' | null>(null);
  const [edited, setEdited] = useState(fixture.editText);
  const [requests, setRequests] = useState(0);
  const [providerCalls, setProviderCalls] = useState(0);
  const [barHeight, setBarHeight] = useState(200);
  const busy = useRef(false);
  const reset = (key: string) => {
    if (busy.current) return;
    setSample(key); setReview(reviews[key]); setDecision(null); setError(null); setEditError(null);
    setRequests(0); setProviderCalls(0); setEdited(fixture.editText);
    if (!gateEnabled && key === 'ready') setDecision('approved');
  };
  const retry: ScriptReviewRetry = { available: !pending && !error?.includes('spending limit'), reason: error?.includes('spending limit') ? error : null,
    pending, generationAttemptId: 'generation-fixture', reviewAttemptId: 'review-fixture' };
  const sendRetry = () => {
    if (busy.current || !retry.available) return;
    busy.current = true; setPending(true); setError(null); setRequests(n => n + 1);
    if (retryMode !== 'budget') setProviderCalls(n => n + 1);
    setTimeout(() => {
      if (retryMode === 'budget') setError('The spending limit was reached before this request. Your draft is saved.');
      else if (retryMode === 'failure') setError('The review request failed. Your draft is saved.');
      else { setReview(reviews.ready); if (!gateEnabled) setDecision('approved'); }
      busy.current = false; setPending(false);
    }, 1200);
  };
  const save = (text: string) => {
    const validation = checkChapters(text, fixture.chapterBounds);
    if (!validation.ok || validation.short.length) {
      setEditError(validation.message ?? 'A chapter has fewer words than the server minimum. Your text is kept.'); return;
    }
    setDecisionPending(true);
    setTimeout(() => { setEdited(text); setDecision('edited'); setDecisionPending(false); }, 250);
  };
  const chapters = edited.split(/^##\s+/m).filter(Boolean).map(block => {
    const [title, ...lines] = block.split('\n'); return { title: title.trim(), text: lines.join('\n').trim() };
  });
  const approved = decision === 'approved' || decision === 'edited';
  const versions = scriptVersionsOf([], true, { scripts: {
    draft: { text: fixture.scriptText, chapters: fixture.chapters },
    approved: approved ? { text: decision === 'edited' ? chapters.map(c => c.text).join('\n\n') : fixture.scriptText,
      chapters: decision === 'edited' ? chapters : fixture.chapters, outcome: decision === 'edited' ? 'edit' : 'approve' } : null,
    usedByVideo: null,
  } });
  const inbox = buildInboxCards([{ id: 'notice', kind: 'approval_request', message: sample === 'legacy' ? fixture.legacyNotification
    : `Gate 1 — Fixture: ${review?.headline ?? 'Script not reviewed yet'}`, threadKey: 'fixture', createdAt: new Date(), resolvedAt: decision ? new Date() : null }],
  [{ id: 'fixture', channelId: 'fixture', status: decision === 'rejected' ? 'failed' : approved ? 'completed' : 'paused_gate1',
    currentStage: approved ? 'analytics' : 'gate1', lastError: decision === 'rejected' ? 'Rejected at Gate 1' : null,
    briefText: 'A museum opened in 1910. Explain its process in three chapters.', completedAt: decision ? new Date() : null }]);
  const card = [...inbox.needsYou, ...inbox.earlier][0];
  const controls = <View style={styles.controls}>
    <Text style={styles.meta}>Development fixtures · local state only</Text>
    <View style={styles.row}>{Object.keys(reviews).map(key => <Pressable key={key} accessibilityRole="button" onPress={() => reset(key)} style={styles.chip}>
      <Text style={styles.meta}>{key === sample ? '• ' : ''}{key}</Text>
    </Pressable>)}</View>
    <View style={styles.row}>
      <Pressable accessibilityRole="switch" accessibilityState={{ checked: gateEnabled }} style={styles.chip} onPress={() => setGateEnabled(value => !value)}><Text style={styles.meta}>Gate 1 {gateEnabled ? 'on' : 'off'}</Text></Pressable>
      {(['success', 'failure', 'budget'] as const).map(mode => <Pressable key={mode} accessibilityRole="button" style={styles.chip} onPress={() => setRetryMode(mode)}><Text style={styles.meta}>Retry: {mode}{mode === retryMode ? ' ✓' : ''}</Text></Pressable>)}
      <Pressable accessibilityRole="button" style={styles.chip} onPress={() => setScreen('run')}><Text style={styles.meta}>Refresh run</Text></Pressable>
    </View>
    <Text style={styles.meta}>Mock requests: {requests} · mock provider calls: {providerCalls}</Text>
  </View>;
  if (screen === 'inbox') return <View style={styles.phone}><Screen variant="tabRoot" title="Inbox">
    <ScrollView contentContainerStyle={styles.content}>{controls}<RunCard card={card} channel={{ name: 'Fixture channel', dot: color.accent }} needsYou={!decision} onOpen={() => setScreen('run')} /></ScrollView>
  </Screen></View>;
  return <View style={styles.phone}><FormScreen variant="stack" title="Fixture run" onBack={() => setScreen('inbox')}
    contentContainerStyle={{ paddingBottom: decision ? space.lg : barHeight + space.lg }}
    footer={!decision ? <BottomActionBar onHeight={setBarHeight}><GateActionBar gate={1} disabled={pending}
      isSubmitting={decisionPending} initialEditText={edited} isLongScript chapterBounds={fixture.chapterBounds}
      keepEditOpen editError={editError} onEditOpen={() => setEditError(null)} onApprove={() => setDecision('approved')}
      onReject={() => setDecision('rejected')} onEditOrRevise={save} /></BottomActionBar> : null}>
    {controls}
    {decision ? <Text style={styles.title}>{decision === 'rejected' ? 'Rejected and stopped' : decision === 'edited' ? 'Approved script · edited by you' : 'Approved script'}</Text> : null}
    <Text style={styles.title}>Script</Text>
    <Gate1ReviewCards review={review} retry={retry} pending={pending} error={error} earlierDraft={decision === 'edited'} onRetry={!decision ? sendRetry : undefined} />
    <ScriptVersionsCard versions={versions} isLong reviewLabel={review?.badge} />
    {decision ? <Text style={styles.meta}>Run history: {decision}. Reopening this run makes no review request.</Text> : null}
  </FormScreen></View>;
}
const styles = StyleSheet.create({
  phone: { flex: 1, width: '100%', maxWidth: 420, alignSelf: 'center' },
  content: { padding: space.lg, gap: space.md }, controls: { gap: space.xs }, row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  chip: { minHeight: 36, padding: space.sm, borderWidth: 1, borderColor: color.border, borderRadius: 10 },
  title: { ...type.bodyStrong, fontFamily: font.bold }, meta: { ...type.meta },
});
