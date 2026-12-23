import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TextInput, StyleSheet, Pressable, BackHandler, ActivityIndicator, Switch, ScrollView } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTRPC, useTRPCClient } from '../../../../lib/trpc';
import { savedDirectionOf } from '../../../../lib/direction';
import { useAuth } from '../../../../lib/auth';
import { useChannels } from '../../../../lib/channel-context';
import { useOptionLists } from '../../../../lib/pipeline-options';
import {
  buildProfileData,
  clearRetiredSettings,
  firstErrorField,
  formatsNote,
  formsEqual,
  parseServerProfileError,
  profileToForm,
  retiredSettings,
  sectionOfField,
  sectionSummary,
  type ProfileFieldKey,
  type ProfileForm,
  type ProfileSection,
} from '../../../../lib/profile-form';
import {
  PATH_B_PRESET,
  categoryLabel,
  categoryOptions,
  legacyPresetOf,
  mergeNoteIntoGuide,
  withStudioDefaults,
} from '../../../../lib/studio-essentials';
import { composerMode, stylePromptLabels } from '../../../../lib/visual-style';
import { formatLengthLabel, isProfileFormatList } from '../../../../lib/formats';
import { color, font, radius, space, type } from '../../../../lib/theme';
import { FormScreen } from '../../../../components/FormScreen';
import { Card } from '../../../../components/Card';
import { BottomActionBar } from '../../../../components/BottomActionBar';
import { ConfirmSheet } from '../../../../components/ConfirmSheet';
import { OptionSheet } from '../../../../components/OptionSheet';
import { VoiceSheet } from '../../../../components/VoiceSheet';
import { PrimaryButton } from '../../../../components/Buttons';
import { VisualStyleComposer } from '../../../../components/VisualStyleComposer';

const FACT_POLICIES = [
  { value: 'brief-only', label: 'Brief only' },
  { value: 'brief-plus-common', label: 'Brief plus common knowledge' },
];

type SheetName = 'voice' | 'ttsTier' | 'fact' | 'category' | null;

// Path B P4-T3: the channel's Studio settings. Three Studio Essentials (Narrative style & tone guide, Visual style,
// YouTube packaging) are open to read at a glance; power-user fields sit in one collapsed "Advanced studio overrides"
// drawer. Identity & YouTube and Autonomy & budget live on the Channel screen. Every save creates a new
// ChannelProfileVersion with the Explainer narrative style; keys the form does not show are carried over as read.
export default function ContentProfileScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const trpc = useTRPC();
  const trpcClient = useTRPCClient();
  const queryClient = useQueryClient();
  const { userId } = useAuth();
  const { channelById } = useChannels();
  const channel = channelById(id);
  const { voices, ttsModelTiers } = useOptionLists();

  const active = useQuery(trpc.channels.getActiveProfile.queryOptions({ channelId: id }));
  const versions = useQuery(trpc.channels.listProfileVersions.queryOptions({ channelId: id }));
  const createVersion = useMutation(trpc.channels.createProfileVersion.mutationOptions());
  const presetsQuery = useQuery({
    queryKey: ['channels', 'directionPresets'],
    queryFn: () => trpcClient.channels.directionPresets.query(),
    staleTime: Infinity,
  });
  const categoriesQuery = useQuery({
    queryKey: ['channels', 'youtubeCategories'],
    queryFn: () => trpcClient.channels.youtubeCategories.query(),
    staleTime: Infinity,
  });
  const explainer = presetsQuery.data?.find((p) => p.key === PATH_B_PRESET);
  const savedDirection = useMemo(() => savedDirectionOf(active.data?.data), [active.data]);
  const legacyPreset = legacyPresetOf(savedDirection);
  const legacyPresetLabel = presetsQuery.data?.find((p) => p.key === legacyPreset)?.label ?? legacyPreset;
  // The saved direction note stays applied until the creator merges it into the guide (then it is cleared).
  const [noteEdit, setNoteEdit] = useState<string | null>(null);
  const directionNote = noteEdit ?? savedDirection?.note ?? '';
  const [switchToExplainer, setSwitchToExplainer] = useState(false);

  const formatsQuery = useQuery(trpc.channels.listFormats.queryOptions());
  const formatData = formatsQuery.data;
  const validFormats = useMemo(() => (isProfileFormatList(formatData) ? formatData : null), [formatData]);
  const formatsUnavailable = formatsQuery.isError || (formatData !== undefined && validFormats === null);
  const allFormats = formatsUnavailable ? [] : (validFormats ?? []);

  const baseline = useMemo(() => profileToForm(active.data?.data ?? null), [active.data]);
  const [edits, setEdits] = useState<ProfileForm | null>(null);
  const form = edits ?? baseline;
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ProfileFieldKey, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [saveWarnings, setSaveWarnings] = useState<string[]>([]);
  const [barHeight, setBarHeight] = useState(0);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [sheet, setSheet] = useState<SheetName>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const contentRef = useRef<View>(null);
  const fieldRefs = useRef<Partial<Record<ProfileFieldKey, View | null>>>({});
  const register = useCallback((key: ProfileFieldKey, node: View | null) => {
    fieldRefs.current[key] = node;
  }, []);
  const revealError = (errors: Partial<Record<ProfileFieldKey, string>>) => {
    const key = firstErrorField(errors);
    if (!key) return;
    const section: ProfileSection | null = sectionOfField(key);
    if (section === 'advanced') setAdvancedOpen(true);
    setTimeout(() => {
      const node = fieldRefs.current[key];
      const content = contentRef.current;
      if (!node || !content) return;
      node.measureLayout(content, (_x, y) => scrollRef.current?.scrollTo({ y: Math.max(0, y - space.lg), animated: true }), () => {});
    }, 80);
  };

  const noteChanged = noteEdit !== null && noteEdit.trim() !== (savedDirection?.note ?? '').trim();
  const dirty = (edits !== null && !formsEqual(edits, baseline)) || noteChanged || switchToExplainer;
  const nextVersion = (versions.data?.[0]?.version ?? 0) + 1;
  const touch = () => {
    setSavedNote(null);
    setSaveWarnings([]);
  };
  const setForm = (next: ProfileForm) => {
    setEdits(next);
    touch();
  };
  const set = (key: Exclude<ProfileFieldKey, 'offeredFormatKeys'>, value: string) => {
    setEdits((e) => ({ ...(e ?? baseline), [key]: value }));
    setFieldErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
    touch();
  };
  const toggleFormat = (key: string) => {
    const cur = new Set(form.offeredFormatKeys);
    if (cur.has(key)) cur.delete(key);
    else cur.add(key);
    const known = allFormats.map((x) => x.key);
    const next = [...known.filter((k) => cur.has(k)), ...form.offeredFormatKeys.filter((k) => !known.includes(k) && cur.has(k))];
    setEdits((e) => ({ ...(e ?? baseline), offeredFormatKeys: next }));
    setFieldErrors((e) => (e.offeredFormatKeys ? { ...e, offeredFormatKeys: undefined } : e));
    touch();
  };
  const mergeNote = () => {
    setEdits((e) => {
      const cur = e ?? baseline;
      return { ...cur, guide: mergeNoteIntoGuide(cur.guide, directionNote) };
    });
    setNoteEdit('');
    touch();
  };

  const save = useMutation({
    mutationFn: async () => {
      const built = buildProfileData(form, active.data?.data);
      if (Object.keys(built.localErrors).length > 0) {
        const err = new Error('local');
        (err as Error & { local?: typeof built.localErrors }).local = built.localErrors;
        throw err;
      }
      // Top-level keys the form does not own (autonomyMode, ...) are carried over as read; Path B defaults applied.
      const loaded = (active.data?.data ?? {}) as Record<string, unknown>;
      const owned = new Set(['offeredFormatKeys', 'script', 'storyTests', 'visual', 'audio', 'packaging', 'direction']);
      const carried = Object.fromEntries(Object.entries(loaded).filter(([k]) => !owned.has(k)));
      const data = withStudioDefaults({ ...carried, ...built.data }, { directionNote }) as typeof built.data;
      return createVersion.mutateAsync({ channelId: id, data });
    },
    onSuccess: async (row) => {
      setError(null);
      setFieldErrors({});
      setSavedNote(`Saved as v${row.version}`);
      setSaveWarnings((row as { warnings?: string[] }).warnings ?? []);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: trpc.channels.getActiveProfile.queryKey({ channelId: id }) }),
        queryClient.invalidateQueries({ queryKey: trpc.channels.listProfileVersions.queryKey({ channelId: id }) }),
      ]);
      setEdits(null);
      setNoteEdit(null);
      setSwitchToExplainer(false);
    },
    onError: (err) => {
      const local = (err as Error & { local?: Partial<Record<ProfileFieldKey, string>> }).local;
      if (local) {
        setFieldErrors(local);
        setError('Fix the highlighted fields.');
        revealError(local);
        return;
      }
      const parsed = parseServerProfileError(err instanceof Error ? err.message : 'Failed to save.');
      setFieldErrors(parsed.fields);
      revealError(parsed.fields);
      setError(parsed.general ?? (Object.keys(parsed.fields).length > 0 ? 'Fix the highlighted fields.' : 'Failed to save.'));
    },
  });

  const goBack = () => {
    if (dirty) setDiscardOpen(true);
    else router.back();
  };
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (dirty) {
        setDiscardOpen(true);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [dirty]);

  if (!channel) {
    return (
      <FormScreen variant="stack" title="Studio settings">
        <Text style={styles.body}>Channel not found.</Text>
      </FormScreen>
    );
  }

  const loading = active.isLoading;
  const subtitle = active.data ? `${channel.name} · v${active.data.version} active` : channel.name;
  const labelOf = (list: { value: string; label: string }[], v: string, fallback: string) =>
    list.find((o) => o.value === v)?.label ?? fallback;
  const mode = composerMode(form);
  const promptLabels = stylePromptLabels(mode);
  const retired = retiredSettings(form);

  const footer = (
    <BottomActionBar onHeight={setBarHeight}>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {savedNote ? <Text style={styles.saved}>{savedNote}</Text> : null}
      {saveWarnings.map((w) => (
        <Text key={w} style={styles.warn}>{w}</Text>
      ))}
      <PrimaryButton
        label={save.isPending ? 'Saving…' : dirty ? `Save as v${nextVersion}` : 'No changes to save'}
        onPress={() => save.mutate()}
        disabled={!dirty}
        loading={save.isPending}
      />
      <Text style={styles.helper}>Saving creates a new version; runs already started keep theirs.</Text>
    </BottomActionBar>
  );

  return (
    <FormScreen
      variant="stack"
      title="Studio settings"
      subtitle={subtitle}
      onBack={goBack}
      footer={footer}
      scrollRef={scrollRef}
      contentContainerStyle={[styles.pad, { paddingBottom: barHeight + space.xl }]}
    >
      {loading ? (
        <ActivityIndicator style={styles.loading} />
      ) : active.isError ? (
        <Text style={styles.error}>Couldn&apos;t load the profile. Go back and try again.</Text>
      ) : (
        <View ref={contentRef} collapsable={false} style={styles.content}>
          <Text style={styles.intro}>Applies to new videos on {channel.name}. Every field is optional.</Text>

          <Card>
            <Text style={styles.cardTitle}>Narrative style & tone guide</Text>
            <View style={styles.styleRow}>
              <Feather name="book-open" size={18} color={color.ink} />
              <View style={styles.flex}>
                <Text style={styles.styleName}>{explainer?.label ?? 'Explainer'}</Text>
                {explainer?.summary ? <Text style={styles.helper}>{explainer.summary}</Text> : null}
              </View>
            </View>
            {legacyPreset && !switchToExplainer ? (
              <View style={styles.notice}>
                <Text style={styles.noticeText}>
                  This channel still uses the retired “{legacyPresetLabel}” style. Saving any change switches it to Explainer.
                </Text>
                <Pressable onPress={() => { setSwitchToExplainer(true); touch(); }} accessibilityRole="button">
                  <Text style={styles.link}>Switch now</Text>
                </Pressable>
              </View>
            ) : null}
            <TextField
              fieldKey="guide"
              register={register}
              label="Tone & audience guide"
              note="who it's for, how it should sound"
              value={form.guide}
              error={fieldErrors.guide}
              multiline
              placeholder="e.g. Curious adults, no jargon without a picture, calm and precise, end on what it means for the viewer"
              onChange={(v) => set('guide', v)}
            />
            {directionNote.trim() ? (
              <View style={styles.notice}>
                <Text style={styles.noticeText}>Earlier direction note (still applied): “{directionNote.trim()}”</Text>
                <Pressable onPress={mergeNote} accessibilityRole="button">
                  <Text style={styles.link}>Merge into guide</Text>
                </Pressable>
              </View>
            ) : null}
          </Card>

          <Card>
            <Text style={styles.cardTitle}>Visual style</Text>
            <View ref={(n) => register('artStyle', n)} collapsable={false}>
              <VisualStyleComposer form={form} onChange={setForm} />
              <ErrorLine error={fieldErrors.visualSkin ?? fieldErrors.artStyle ?? fieldErrors.styleTwist} />
            </View>
            <SelectField fieldKey="defaultVoice" register={register} label="Narrator voice" value={labelOf(voices, form.defaultVoice, '')} error={fieldErrors.defaultVoice}
              onPress={() => setSheet('voice')} />
            <SelectField fieldKey="ttsModelTier" register={register} label="Narration quality (ElevenLabs)"
              value={labelOf(ttsModelTiers, form.ttsModelTier, 'Studio (default)')} error={fieldErrors.ttsModelTier}
              onPress={() => setSheet('ttsTier')} />
          </Card>

          <Card>
            <Text style={styles.cardTitle}>YouTube packaging</Text>
            <SelectField fieldKey="categoryId" register={register} label="Category" value={categoryLabel(categoriesQuery.data, form.categoryId)}
              error={fieldErrors.categoryId} onPress={() => setSheet('category')} />
            <TextField fieldKey="defaultLanguage" register={register} label="Language (e.g. en)" value={form.defaultLanguage} error={fieldErrors.defaultLanguage}
              onChange={(v) => set('defaultLanguage', v)} />
            <SwitchRow fieldKey="selfDeclaredMadeForKids" register={register} label="Made for kids" note="defaults to No" value={form.selfDeclaredMadeForKids === 'yes'}
              error={fieldErrors.selfDeclaredMadeForKids} onChange={(on) => set('selfDeclaredMadeForKids', on ? 'yes' : 'no')} />
            <SwitchRow
              fieldKey="generateThumbnails"
              register={register}
              label="AI thumbnails & title concepts"
              note="2–3 options at the final review; off by default to save image costs"
              value={form.generateThumbnails === 'yes'}
              error={fieldErrors.generateThumbnails}
              onChange={(on) => set('generateThumbnails', on ? 'yes' : 'no')}
            />
          </Card>

          <Card>
            <SectionHeader
              title="Advanced studio overrides"
              summary={sectionSummary(form, 'advanced')}
              open={advancedOpen}
              onPress={() => setAdvancedOpen((o) => !o)}
            />
            {advancedOpen ? (
              <View style={styles.sectionBody}>
                <Text style={styles.groupName}>Prompt overrides</Text>
                <TextField fieldKey="stylePrompt" register={register} label={promptLabels.style} note={promptLabels.note} value={form.stylePrompt}
                  error={fieldErrors.stylePrompt} multiline onChange={(v) => set('stylePrompt', v)} />
                <TextField fieldKey="negativePrompt" register={register} label={promptLabels.negative} value={form.negativePrompt}
                  error={fieldErrors.negativePrompt} multiline onChange={(v) => set('negativePrompt', v)} />

                <Text style={styles.groupName}>Script rules</Text>
                <SelectField fieldKey="factPolicy" register={register} label="Fact policy" value={labelOf(FACT_POLICIES, form.factPolicy, '')} error={fieldErrors.factPolicy}
                  onPress={() => setSheet('fact')} />
                <TextField fieldKey="bannedOpeners" register={register} label="Banned openers" note="one per line" value={form.bannedOpeners} error={fieldErrors.bannedOpeners}
                  multiline onChange={(v) => set('bannedOpeners', v)} />
                <TextField fieldKey="bannedEndings" register={register} label="Banned endings" note="one per line" value={form.bannedEndings} error={fieldErrors.bannedEndings}
                  multiline onChange={(v) => set('bannedEndings', v)} />
                <TextField fieldKey="readerPersona" register={register} label="Cold-reader persona" note="for the story tests; blank = neutral reader"
                  value={form.readerPersona} error={fieldErrors.readerPersona} multiline onChange={(v) => set('readerPersona', v)} />

                <Text style={styles.groupName}>Packaging text</Text>
                <TextField fieldKey="titleGuidance" register={register} label="Title guidance" value={form.titleGuidance} error={fieldErrors.titleGuidance} multiline
                  onChange={(v) => set('titleGuidance', v)} />
                <TextField fieldKey="descriptionTemplate" register={register} label="Description template" value={form.descriptionTemplate} error={fieldErrors.descriptionTemplate}
                  multiline placeholder="Supports {summary} {sources} {editor} {hashtags}" onChange={(v) => set('descriptionTemplate', v)} />
                <TextField fieldKey="hashtagsBase" register={register} label="Base hashtags" value={form.hashtagsBase} error={fieldErrors.hashtagsBase}
                  onChange={(v) => set('hashtagsBase', v)} />
                <SwitchRow fieldKey="editorCredit" register={register} label="Editor credit in description" value={form.editorCredit === 'yes'} error={fieldErrors.editorCredit}
                  onChange={(on) => set('editorCredit', on ? 'yes' : 'no')} />

                <Text style={styles.groupName}>Formats offered in New brief</Text>
                <View ref={(n) => register('offeredFormatKeys', n)} collapsable={false}>
                  {formatsQuery.isLoading ? <ActivityIndicator /> : null}
                  {formatsUnavailable ? <Text style={styles.fieldError} accessibilityRole="alert">Couldn&apos;t load the formats. Go back and try again.</Text> : null}
                  {allFormats.filter((x) => x.videoKind === 'long').map((x) => {
                    const on = form.offeredFormatKeys.includes(x.key);
                    return (
                      <Pressable key={x.key} style={styles.formatRow} onPress={() => toggleFormat(x.key)} accessibilityRole="checkbox"
                        accessibilityState={{ checked: on }} accessibilityLabel={x.label}>
                        <View style={[styles.box, on && styles.boxOn]}>{on ? <Feather name="check" size={15} color={color.onAccent} /> : null}</View>
                        <Text style={styles.formatLabel}>{x.label}</Text>
                        <Text style={styles.labelNote}>{formatLengthLabel(x.targetSeconds)}</Text>
                      </Pressable>
                    );
                  })}
                  <ErrorLine error={fieldErrors.offeredFormatKeys} />
                  <Text style={[styles.note, formatsNote(form.offeredFormatKeys.length).warn && styles.noteWarn]}>
                    {formatsNote(form.offeredFormatKeys.length).text}
                  </Text>
                </View>

                {retired.length > 0 ? (
                  <View style={styles.notice}>
                    <Text style={styles.noticeText}>
                      Retired settings kept from an older version: {retired.map((r) => `${r.label} (${r.value})`).join(', ')}. Path B explainers no longer use them.
                    </Text>
                    <Pressable onPress={() => setForm(clearRetiredSettings(form))} accessibilityRole="button">
                      <Text style={styles.link}>Clear</Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            ) : null}
          </Card>

          <Card>
            <Text style={styles.cardTitle}>Version history</Text>
            {versions.isLoading ? <ActivityIndicator /> : null}
            {versions.data?.length === 0 ? <Text style={styles.helper}>No versions yet.</Text> : null}
            {versions.data?.map((v) => (
              <View key={v.id} style={styles.versionRow}>
                <Text style={styles.versionNum}>v{v.version}</Text>
                <Text style={styles.versionMeta}>
                  {new Date(v.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ·{' '}
                  {v.createdByUserId === null ? 'system' : v.createdByUserId === userId ? 'you' : 'a teammate'}
                </Text>
              </View>
            ))}
          </Card>
        </View>
      )}

      <VoiceSheet
        visible={sheet === 'voice'}
        onClose={() => setSheet(null)}
        title="Narrator voice"
        defaultLabel="Leave blank (channel default)"
        selected={form.defaultVoice || null}
        onSelect={(v) => set('defaultVoice', v ?? '')}
      />
      <OptionSheet
        visible={sheet === 'ttsTier'}
        onClose={() => setSheet(null)}
        title="Narration quality"
        options={[{ value: '', label: 'Leave blank (Studio default)' }, ...ttsModelTiers]}
        selected={form.ttsModelTier}
        onSelect={(v) => set('ttsModelTier', v ?? '')}
      />
      <OptionSheet
        visible={sheet === 'category'}
        onClose={() => setSheet(null)}
        title="YouTube category"
        options={categoryOptions(categoriesQuery.data, form.categoryId)}
        selected={form.categoryId}
        onSelect={(v) => set('categoryId', v ?? '')}
      />
      <OptionSheet
        visible={sheet === 'fact'}
        onClose={() => setSheet(null)}
        title="Fact policy"
        options={[{ value: '', label: 'Leave blank (default)' }, ...FACT_POLICIES]}
        selected={form.factPolicy}
        onSelect={(v) => set('factPolicy', v ?? '')}
      />
      <ConfirmSheet
        visible={discardOpen}
        onClose={() => setDiscardOpen(false)}
        icon="alert-triangle"
        title="Discard changes?"
        body="Your unsaved edits to these settings will be lost."
        confirmLabel="Discard"
        destructive
        onConfirm={() => {
          setDiscardOpen(false);
          router.back();
        }}
      />
    </FormScreen>
  );
}

// Tappable section title with its folded summary ("4 of 5 set") and a chevron.
function SectionHeader({ title, summary, open, onPress }: { title: string; summary: string; open: boolean; onPress: () => void }) {
  return (
    <Pressable
      style={styles.sectionHeader}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${summary}`}
      accessibilityState={{ expanded: open }}
    >
      <Text style={styles.sectionTitle}>{title}</Text>
      <Text style={styles.labelNote}>{summary}</Text>
      <Feather name={open ? 'chevron-up' : 'chevron-down'} size={18} color={color.muted} />
    </Pressable>
  );
}

// "Label · leave blank to use the default" — the board's inline hint.
function FieldLabel({ label, note }: { label: string; note?: string }) {
  return (
    <Text style={styles.label}>
      {label} <Text style={styles.labelNote}>· {note ? `${note} · ` : ''}leave blank to use the default</Text>
    </Text>
  );
}

function ErrorLine({ error }: { error?: string }) {
  return error ? <Text style={styles.fieldError}>{error}</Text> : null;
}

function TextField({
  label,
  note,
  value,
  error,
  onChange,
  multiline,
  numeric,
  placeholder,
  fieldKey,
  register,
}: {
  fieldKey?: ProfileFieldKey;
  register?: (key: ProfileFieldKey, node: View | null) => void;
  label: string;
  note?: string;
  value: string;
  error?: string;
  onChange: (v: string) => void;
  multiline?: boolean;
  numeric?: boolean;
  placeholder?: string;
}) {
  return (
    <View ref={(n) => { if (fieldKey) register?.(fieldKey, n); }} collapsable={false} style={styles.field}>
      <FieldLabel label={label} note={note} />
      <TextInput
        selectionColor={color.accent}
        cursorColor={color.accent}
        style={[styles.input, multiline && styles.multiline, error ? styles.inputError : null]}
        value={value}
        onChangeText={onChange}
        multiline={multiline}
        scrollEnabled={multiline}
        keyboardType={numeric ? 'decimal-pad' : 'default'}
        autoCapitalize={numeric ? 'none' : 'sentences'}
        placeholder={placeholder}
        placeholderTextColor={color.muted}
      />
      <ErrorLine error={error} />
    </View>
  );
}

function SelectField({
  label,
  value,
  error,
  onPress,
  fieldKey,
  register,
}: {
  label: string;
  value: string;
  error?: string;
  onPress: () => void;
  fieldKey?: ProfileFieldKey;
  register?: (key: ProfileFieldKey, node: View | null) => void;
}) {
  return (
    <View ref={(n) => { if (fieldKey) register?.(fieldKey, n); }} collapsable={false} style={styles.field}>
      <FieldLabel label={label} />
      <Pressable style={[styles.input, styles.select, error ? styles.inputError : null]} onPress={onPress} accessibilityRole="button">
        <Text style={[styles.selectText, !value && styles.selectEmpty]} numberOfLines={1}>
          {value || 'Not set'}
        </Text>
        <Feather name="chevron-down" size={18} color={color.muted} />
      </Pressable>
      <ErrorLine error={error} />
    </View>
  );
}

function SwitchRow({
  label,
  note,
  value,
  error,
  onChange,
  fieldKey,
  register,
}: {
  fieldKey?: ProfileFieldKey;
  register?: (key: ProfileFieldKey, node: View | null) => void;
  label: string;
  note?: string;
  value: boolean;
  error?: string;
  onChange: (on: boolean) => void;
}) {
  return (
    <View ref={(n) => { if (fieldKey) register?.(fieldKey, n); }} collapsable={false}>
      <View style={styles.switchRow}>
        <Text style={styles.switchLabel}>
          {label}
          {note ? <Text style={styles.labelNote}> · {note}</Text> : null}
        </Text>
        <Switch value={value} onValueChange={onChange} trackColor={{ true: color.okText, false: color.future }} thumbColor={color.bg} />
      </View>
      <ErrorLine error={error} />
    </View>
  );
}

const styles = StyleSheet.create({
  pad: { padding: space.lg },
  content: { gap: space.md },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44 },
  sectionTitle: { flex: 1, fontFamily: font.black, fontSize: 15, color: color.ink },
  sectionBody: { gap: space.sm },
  groupName: { fontFamily: font.black, fontSize: 12, letterSpacing: 0.3, color: color.muted, paddingTop: space.sm, paddingBottom: space.xs },
  formatRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    minHeight: 44,
    borderTopWidth: 1,
    borderTopColor: color.border,
  },
  box: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: color.muted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { backgroundColor: color.accent, borderColor: color.accent },
  formatLabel: { flex: 1, fontFamily: font.semibold, fontSize: 14, color: color.ink },
  note: { ...type.meta, fontSize: 12, lineHeight: 17 },
  noteWarn: { color: color.warnText },
  loading: { marginTop: space.xxl },
  body: { ...type.body, color: color.ink },
  intro: { ...type.meta, fontSize: 13 },
  cardTitle: { fontFamily: font.black, fontSize: 15, color: color.ink },
  field: { gap: 4 },
  label: { fontFamily: font.bold, fontSize: 13, color: color.ink },
  labelNote: { fontFamily: font.regular, color: color.muted },
  helper: { ...type.meta, fontSize: 13, lineHeight: 19 },
  fieldError: { ...type.meta, fontSize: 12, color: color.danger },
  input: {
    minHeight: 44,
    borderWidth: 1.5,
    borderColor: color.inputBorder,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontFamily: font.regular,
    fontSize: 14,
    color: color.ink,
  },
  inputError: { borderColor: color.danger },
  multiline: { minHeight: 72, maxHeight: 200, textAlignVertical: 'top' },
  select: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  selectText: { flex: 1, fontFamily: font.regular, fontSize: 14, color: color.ink },
  selectEmpty: { color: color.muted },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  switchLabel: { flex: 1, fontFamily: font.semibold, fontSize: 14, color: color.ink },
  limits: { backgroundColor: color.surface2, borderWidth: 0 },
  limitRow: { fontFamily: font.regular, fontSize: 14, lineHeight: 20, color: color.muted },
  versionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 6,
    borderTopWidth: 1,
    borderTopColor: color.border,
  },
  versionNum: { fontFamily: font.bold, fontSize: 14, color: color.ink },
  versionMeta: { fontFamily: font.regular, fontSize: 14, color: color.muted },
  error: { ...type.body, color: color.danger },
  saved: { ...type.meta, color: color.okText },
  warn: { ...type.meta, color: color.warnText },
  flex: { flex: 1 },
  styleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  styleName: { fontFamily: font.bold, fontSize: 15, color: color.ink },
  notice: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.md, backgroundColor: color.warnSoft },
  noticeText: { flex: 1, ...type.meta, fontSize: 13, lineHeight: 18, color: color.ink },
  link: { fontFamily: font.black, fontSize: 13, color: color.accentText },
});
