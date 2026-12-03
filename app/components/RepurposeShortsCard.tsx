import React, { useState } from 'react';
import { Share, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useTRPCClient } from '../lib/trpc';
import { buildSignedVideoShareUrl } from '../lib/share-video';
import { PrimaryButton, SecondaryButton } from './Buttons';
import { Card } from './Card';
import { color, font, radius, space, type } from '../lib/theme';

type Candidate = {
  candidateIndex: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  transcriptText: string;
  cohesionScore: number;
};

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export function RepurposeShortsCard(props: { runId: string; apiUrl: string }) {
  const trpcClient = useTRPCClient();
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [renderedCount, setRenderedCount] = useState(0);
  const [finding, setFinding] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [busyClip, setBusyClip] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const findClips = async () => {
    setError(null);
    setFinding(true);
    try {
      const res = await trpcClient.runs.repurposeToShorts.mutate({
        runId: props.runId,
        maxCandidates: 3,
        renderClips: false,
      });
      setCandidates(res.candidates);
      setRenderedCount(res.renderedClipPaths.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not find Short clips.');
    } finally {
      setFinding(false);
    }
  };

  const renderClips = async () => {
    setError(null);
    setRendering(true);
    try {
      const res = await trpcClient.runs.repurposeToShorts.mutate({
        runId: props.runId,
        maxCandidates: 3,
        renderClips: true,
      });
      setCandidates(res.candidates);
      setRenderedCount(res.renderedClipPaths.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not render vertical clips.');
    } finally {
      setRendering(false);
    }
  };

  const shareClip = async (clipNumber: number) => {
    if (!props.apiUrl) return;
    setError(null);
    setBusyClip(`share-${clipNumber}`);
    try {
      const res = await trpcClient.runs.mintRepurposedShareLink.mutate({
        runId: props.runId,
        clipIndex: clipNumber,
      });
      const url = buildSignedVideoShareUrl(props.apiUrl, res.sharePath);
      await Share.share({ url, message: url });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not share clip.');
    } finally {
      setBusyClip(null);
    }
  };

  const publishClip = async (candidateIndex: number) => {
    setError(null);
    setBusyClip(`pub-${candidateIndex}`);
    try {
      const res = await trpcClient.runs.createFromRepurposedShort.mutate({
        runId: props.runId,
        candidateIndex,
      });
      router.push(`/run/${res.childRunId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create companion Short run.');
    } finally {
      setBusyClip(null);
    }
  };

  return (
    <Card>
      <Text style={styles.title}>Repurpose into Shorts</Text>
      {candidates === null ? (
        <>
          <Text style={styles.meta}>Cut 1–3 vertical 9:16 clips from your finished story.</Text>
          <SecondaryButton
            label={finding ? 'Finding clips…' : 'Find 1–3 Short clips'}
            icon="scissors"
            loading={finding}
            onPress={findClips}
          />
        </>
      ) : candidates.length === 0 ? (
        <Text style={styles.meta}>No standalone 30–55 s segment found in this cut.</Text>
      ) : (
        <>
          <Text style={styles.meta}>
            {renderedCount > 0
              ? `${renderedCount} vertical clip${renderedCount === 1 ? '' : 's'} ready`
              : `Found ${candidates.length} self-contained clip${candidates.length === 1 ? '' : 's'}`}
          </Text>
          {candidates.map((c) => {
            const clipNum = c.candidateIndex + 1;
            const isRendered = renderedCount >= clipNum;
            return (
              <View key={c.candidateIndex} style={styles.clipBox}>
                <View style={styles.clipHeader}>
                  <Text style={styles.clipTitle}>
                    Clip {clipNum} · {Math.round(c.durationSec)}s ({fmtTime(c.startSec)}–{fmtTime(c.endSec)})
                  </Text>
                  <Text style={styles.scoreBadge}>
                    {isRendered ? '✓ Rendered' : `Score ${c.cohesionScore.toFixed(2)}`}
                  </Text>
                </View>
                {c.transcriptText ? (
                  <Text style={styles.transcript} numberOfLines={2}>
                    &quot;{c.transcriptText}&quot;
                  </Text>
                ) : null}
                {isRendered ? (
                  <View style={styles.row}>
                    <SecondaryButton
                      label="Share MP4"
                      icon="share"
                      loading={busyClip === `share-${clipNum}`}
                      disabled={busyClip !== null}
                      onPress={() => void shareClip(clipNum)}
                      style={styles.flex}
                    />
                    <PrimaryButton
                      label="Publish"
                      icon="arrow-up"
                      loading={busyClip === `pub-${c.candidateIndex}`}
                      disabled={busyClip !== null}
                      onPress={() => void publishClip(c.candidateIndex)}
                      style={styles.flex}
                    />
                  </View>
                ) : null}
              </View>
            );
          })}
          {renderedCount === 0 ? (
            <PrimaryButton
              label={rendering ? 'Rendering 9:16 clips…' : `Render ${candidates.length} vertical clip${candidates.length === 1 ? '' : 's'}`}
              icon="film"
              loading={rendering}
              onPress={renderClips}
            />
          ) : null}
        </>
      )}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  title: { ...type.sectionTitle, color: color.ink },
  meta: { ...type.meta },
  clipBox: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.md,
    backgroundColor: color.surface2,
    padding: space.md,
    gap: space.xs,
  },
  clipHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.sm },
  clipTitle: { fontFamily: font.bold, fontSize: 13, color: color.ink, flex: 1 },
  scoreBadge: { fontFamily: font.bold, fontSize: 12, color: color.okText },
  transcript: { ...type.meta, color: color.ink },
  row: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
  flex: { flex: 1 },
  error: { ...type.meta, color: color.danger },
});
