import React, { useEffect, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, ActivityIndicator, RefreshControl } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import * as WebBrowser from 'expo-web-browser';
import { useTRPC } from '../../lib/trpc';
import { useAuth } from '../../lib/auth';
import { useChannels } from '../../lib/channel-context';
import { color, font, space, type } from '../../lib/theme';
import {
  buildPresetExportUrl,
  compactNumber,
  formatLabel,
  formatPercent,
  formatPresetSummaryText,
  formatRetentionMarksPair,
  formatUsd,
  hasLowSamplePreset,
  presetLabel,
} from '../../lib/compare';
import { copyText } from '../../lib/copy-text';
import { dashIfNull, deviceLabel, watchTime } from '../../lib/packaging';
import { Screen } from '../../components/Screen';
import { Card } from '../../components/Card';
import { ChannelAvatar } from '../../components/ChannelAvatar';
import { SecondaryButton } from '../../components/Buttons';
import { SegmentedControl } from '../../components/SegmentedControl';

// Sprint 4 FE E2 — channels side by side, then each channel's formats. Real data from
// `dashboard.comparison`; channels without published videos are shown, never hidden.
// Sprint 4 FE N3 R5: a Shorts / Videos switch calls it with the matching `videoKind`, so the two kinds are never mixed
// in one figure.
// Sprint 6 Task 9 FE: renamed to Content analytics, surfaces long-form watch metrics,
// `By preset` attribution card, and OTA-compatible CSV download + summary copy.
export default function CompareScreen() {
  const trpc = useTRPC();
  const { apiUrl } = useAuth();
  const { channelIndex } = useChannels();
  const [kind, setKind] = useState<'short' | 'long'>('short');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const comparison = useQuery(trpc.dashboard.comparison.queryOptions({ videoKind: kind }));
  const devices = useQuery(trpc.dashboard.devices.queryOptions({ videoKind: kind }));
  // Queried independently so an older server without `dashboard.presets` never blanks the screen.
  const presets = useQuery(trpc.dashboard.presets.queryOptions({ videoKind: kind }));
  const exportLink = useQuery({
    ...trpc.dashboard.presetExportLink.queryOptions({ videoKind: kind, format: 'csv' }),
    enabled: Boolean(presets.data),
  });
  const formats = useQuery(trpc.channels.listFormats.queryOptions());
  const labels: Record<string, string> = Object.fromEntries((formats.data ?? []).map((f) => [f.key, f.label]));

  const handleKindChange = (nextKind: 'short' | 'long') => {
    setKind(nextKind);
    setExportError(null);
    setCopied(false);
  };

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const handleDownloadCsv = async () => {
    if (exporting) return;
    setExportError(null);
    setExporting(true);
    try {
      const linkData = exportLink.data ?? (await exportLink.refetch()).data;
      const fullUrl = buildPresetExportUrl(apiUrl, linkData?.urlPath);
      if (!fullUrl) {
        setExportError('CSV export is not available on this server.');
        return;
      }
      await WebBrowser.openBrowserAsync(fullUrl);
    } catch {
      setExportError('Could not open CSV download. Please try again.');
    } finally {
      setExporting(false);
    }
  };

  const handleCopySummary = async () => {
    if (!presets.data) return;
    setExportError(null);
    const summary = presets.data.markdownSummary ?? formatPresetSummaryText(presets.data.groups, kind);
    await copyText(summary);
    setCopied(true);
  };

  let body: React.ReactNode;
  if (comparison.isLoading) {
    body = <ActivityIndicator style={styles.loading} />;
  } else if (comparison.isError || !comparison.data) {
    body = (
      <Card>
        <Text style={styles.title}>Couldn&apos;t load content analytics</Text>
        <SecondaryButton label="Retry" icon="rotate-cw" onPress={() => void comparison.refetch()} />
      </Card>
    );
  } else if (comparison.data.channels.length === 0) {
    body = (
      <Card>
        <Text style={styles.title}>No channels yet</Text>
      </Card>
    );
  } else {
    body = (
      <>
        {comparison.data.channels.map((ch) => {
          const longKind = kind === 'long' ? ch.byVideoKind.find((k) => k.videoKind === 'long') : undefined;
          return (
            <Card key={ch.channelId}>
              <View style={styles.head}>
                <ChannelAvatar index={channelIndex(ch.channelId)} size={40} />
                <Text style={styles.title} numberOfLines={1}>
                  {ch.channelName}
                </Text>
              </View>
              {ch.videoCount === 0 ? (
                <Text style={styles.meta}>No published videos yet</Text>
              ) : (
                <View style={styles.stats}>
                  <Stat label="views" value={compactNumber(ch.totals.views)} />
                  <Stat label="avg / video" value={compactNumber(ch.avgViewsPerVideo)} />
                  <Stat label="videos" value={String(ch.videoCount)} />
                  {kind === 'long' ? (
                    <>
                      <Stat label="avg watch" value={watchTime(longKind?.longFormWatch?.avgViewDurationSec ?? null)} />
                      <Stat label="ret %" value={formatPercent(longKind?.longFormWatch?.avgViewPercentage ?? null)} />
                    </>
                  ) : null}
                </View>
              )}
              {ch.byFormat.length > 0 ? (
                <View style={styles.table}>
                  <View style={styles.tr}>
                    <Text style={[styles.th, styles.colFormat]}>FORMAT</Text>
                    <Text style={[styles.th, kind === 'long' ? styles.colVideosCompact : styles.colVideos]}>VIDEOS</Text>
                    <Text style={[styles.th, kind === 'long' ? styles.colAvgCompact : styles.colAvg]}>
                      {kind === 'long' ? 'AVG' : 'AVG VIEWS'}
                    </Text>
                    {kind === 'long' ? (
                      <>
                        <Text style={[styles.th, styles.colWatch]}>WATCH</Text>
                        <Text style={[styles.th, styles.colRet]}>RET %</Text>
                      </>
                    ) : null}
                  </View>
                  {ch.byFormat.map((row) => (
                    <View key={row.formatKey ?? 'freeform'} style={styles.tr}>
                      <Text style={[styles.td, styles.colFormat]} numberOfLines={2}>
                        {formatLabel(row.formatKey, labels)}
                      </Text>
                      <Text style={[styles.td, kind === 'long' ? styles.colVideosCompact : styles.colVideos, styles.tdMuted]}>
                        {row.videoCount}
                      </Text>
                      <Text style={[styles.td, kind === 'long' ? styles.colAvgCompact : styles.colAvg, styles.tdBold]}>
                        {compactNumber(row.avgViewsPerVideo)}
                      </Text>
                      {kind === 'long' ? (
                        <>
                          <Text style={[styles.td, styles.colWatch]}>
                            {watchTime(row.longFormWatch?.avgViewDurationSec ?? null)}
                          </Text>
                          <Text style={[styles.td, styles.colRet, styles.tdMuted]}>
                            {formatPercent(row.longFormWatch?.avgViewPercentage ?? null)}
                          </Text>
                        </>
                      ) : null}
                    </View>
                  ))}
                </View>
              ) : null}
            </Card>
          );
        })}

        {presets.data ? (
          <Card>
            <Text style={styles.title}>By preset</Text>
            <Text style={styles.meta}>How each creative preset performed, including retention and repair spend.</Text>
            {presets.data.groups.length === 0 ? (
              <Text style={styles.meta}>No preset attribution data yet.</Text>
            ) : (
              <>
                <View style={styles.table}>
                  <View style={styles.tr}>
                    <Text style={[styles.th, styles.colFormat]}>PRESET</Text>
                    <Text style={[styles.th, styles.colN]}>n</Text>
                    <Text style={[styles.th, styles.colPresetViews]}>AVG VIEWS</Text>
                    <Text style={[styles.th, styles.colPresetRet]}>RET / 3s·10s</Text>
                    <Text style={[styles.th, styles.colRepair]}>REPAIR $</Text>
                  </View>
                  {presets.data.groups.map((g) => {
                    const marks = formatRetentionMarksPair(g.avgRetentionMarks.sec3, g.avgRetentionMarks.sec10);
                    return (
                      <View key={`${g.presetKey}-${g.videoKind}`} style={styles.tr}>
                        <Text style={[styles.td, styles.colFormat]} numberOfLines={2}>
                          {presetLabel(g.presetKey)}
                        </Text>
                        <Text style={[styles.td, styles.colN, styles.tdMuted]}>{g.n}</Text>
                        <Text style={[styles.td, styles.colPresetViews, styles.tdBold]}>{compactNumber(g.avgViews)}</Text>
                        <View style={styles.colPresetRet}>
                          <Text style={[styles.td, styles.rightText]}>{formatPercent(g.avgRetentionPct)}</Text>
                          {marks !== '—' ? <Text style={[styles.meta, styles.rightText]}>{marks}</Text> : null}
                        </View>
                        <Text style={[styles.td, styles.colRepair, styles.tdMuted]}>{formatUsd(g.avgRepairCostUsd)}</Text>
                      </View>
                    );
                  })}
                </View>
                {hasLowSamplePreset(presets.data.groups) ? (
                  <Text style={styles.meta}>Presets with fewer than 10 videos are early hints only.</Text>
                ) : null}
              </>
            )}
            <View style={styles.actionRow}>
              <SecondaryButton
                label="Download CSV"
                icon="download"
                loading={exporting}
                onPress={() => void handleDownloadCsv()}
                style={styles.actionButton}
              />
              <SecondaryButton
                label={copied ? 'Copied' : 'Copy summary'}
                icon={copied ? 'check' : 'copy'}
                onPress={() => void handleCopySummary()}
                style={styles.actionButton}
              />
            </View>
            {exportError ? <Text style={styles.errorText}>{exportError}</Text> : null}
            {presets.data.metricsNote ? <Text style={styles.meta}>{presets.data.metricsNote}</Text> : null}
          </Card>
        ) : null}

        {devices.data && devices.data.devices.length > 0 ? (
          <Card>
            <Text style={styles.title}>By curiosity device</Text>
            <Text style={styles.meta}>How each kind of hook was offered, chosen and, once published, how those videos did.</Text>
            <View style={styles.table}>
              <View style={styles.tr}>
                <Text style={[styles.th, styles.colFormat]}>DEVICE</Text>
                <Text style={[styles.th, styles.colNum]}>OFFERED</Text>
                <Text style={[styles.th, styles.colNum]}>CHOSEN</Text>
                <Text style={[styles.th, styles.colNum]}>VIEWS</Text>
                <Text style={[styles.th, styles.colNum]}>WATCH</Text>
              </View>
              {devices.data.devices.map((d) => (
                <View key={d.device} style={styles.tr}>
                  <Text style={[styles.td, styles.colFormat]}>{deviceLabel(d.device)}</Text>
                  <Text style={[styles.td, styles.colNum, styles.tdMuted]}>{d.offered}</Text>
                  <Text style={[styles.td, styles.colNum, styles.tdMuted]}>{d.chosen}</Text>
                  <Text style={[styles.td, styles.colNum, styles.tdBold]}>{dashIfNull(d.avgViews, compactNumber)}</Text>
                  <Text style={[styles.td, styles.colNum]}>{watchTime(d.avgViewDurationSec)}</Text>
                </View>
              ))}
            </View>
            <Text style={styles.meta}>{devices.data.metricsNote}</Text>
          </Card>
        ) : null}
        <Text style={styles.meta}>Revenue appears once a channel joins the YouTube Partner Program.</Text>
      </>
    );
  }

  return (
    <Screen variant="stack" title="Content analytics" subtitle="Channels, formats, presets, and retention">
      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={
          <RefreshControl
            refreshing={comparison.isFetching && !comparison.isLoading}
            onRefresh={() => {
              void comparison.refetch();
              void devices.refetch();
              void presets.refetch();
            }}
          />
        }
      >
        <SegmentedControl
          options={[
            { value: 'short' as const, label: 'Shorts' },
            { value: 'long' as const, label: 'Videos' },
          ]}
          value={kind}
          onChange={handleKindChange}
        />
        {body}
      </ScrollView>
    </Screen>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.meta}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { paddingHorizontal: space.lg, paddingBottom: space.xxl, gap: space.md },
  loading: { marginTop: space.xxl },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  title: { ...type.sectionTitle, color: color.ink, flexShrink: 1 },
  meta: { ...type.meta, fontSize: 11 },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: space.lg },
  stat: { gap: 2 },
  statValue: { fontFamily: font.black, fontSize: 20, color: color.ink },
  table: { marginTop: space.xs },
  tr: { flexDirection: 'row', alignItems: 'center', paddingVertical: 7, borderTopWidth: 1, borderTopColor: color.border },
  th: { ...type.meta, fontSize: 11, fontWeight: '700' },
  td: { fontFamily: font.regular, fontSize: 13, color: color.ink },
  tdMuted: { color: color.muted },
  tdBold: { fontFamily: font.bold },
  rightText: { textAlign: 'right' },
  colFormat: { flex: 1, paddingRight: space.xs },
  colVideos: { width: 44, textAlign: 'right' },
  colVideosCompact: { width: 42, textAlign: 'right' },
  colAvg: { width: 70, textAlign: 'right' },
  colAvgCompact: { width: 52, textAlign: 'right' },
  colWatch: { width: 46, textAlign: 'right' },
  colRet: { width: 44, textAlign: 'right' },
  colNum: { width: 56, textAlign: 'right' },
  colN: { width: 26, textAlign: 'right' },
  colPresetViews: { width: 52, textAlign: 'right', paddingRight: 6 },
  colPresetRet: { width: 70, alignItems: 'flex-end', paddingRight: 6 },
  colRepair: { width: 52, textAlign: 'right' },
  actionRow: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
  actionButton: { flex: 1 },
  errorText: { ...type.meta, fontSize: 12, color: color.danger },
});
