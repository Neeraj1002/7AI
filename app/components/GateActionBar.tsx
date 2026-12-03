import React, { useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { BottomSheet } from './BottomSheet';
import { ConfirmSheet } from './ConfirmSheet';
import { PublishExtrasSheet, type PublishExtrasDraft } from './PublishExtrasCard';
import { ScriptEditorModal, type ScriptEditorReviewNote } from './ScriptEditorModal';
import type { ChapterBounds } from '../lib/chapter-bounds';
import { PrimaryButton, SecondaryButton } from './Buttons';
import { flags } from '../lib/feature-flags';
import { color, font, radius, space, type } from '../lib/theme';

export type Privacy = 'private' | 'unlisted' | 'public';
type Mode = 'reject' | 'edit' | null;

const PRIVACY_OPTIONS: { value: Privacy; label: string }[] = [
  { value: 'private', label: 'Private' },
  { value: 'unlisted', label: 'Unlisted' },
  { value: 'public', label: 'Public' },
];
const PRIVACY_HINT: Record<Privacy, string> = {
  private: 'Only you can see it on YouTube.',
  unlisted: 'Anyone with the link can watch it.',
  public: 'Goes live for everyone as soon as it uploads.',
};

// Approve / Reject / Edit-or-Revise for either gate. Reject and Edit/Revise
// open a bottom sheet for text entry (rises above the keyboard). Used by Run
// detail (inside a BottomActionBar) and by the Inbox.
export function GateActionBar(props: {
  gate: 1 | 2;
  isSubmitting: boolean;
  disabled?: boolean;
  initialEditText?: string;
  defaultPrivacy?: Privacy;
  playlists?: { id: string; title: string }[];
  playlistsScopeMissing?: boolean;
  publishExtras?: PublishExtrasDraft;
  onChangePublishExtras?: (next: PublishExtrasDraft) => void;
  onApprove: (privacy?: Privacy, publishExtras?: PublishExtrasDraft) => void;
  onReject: (reason: string) => void;
  onEditOrRevise: (text: string) => void;
  // Bugs Task 12 (R2): at the manual Revise cap the button stays visible but disabled, with this sentence under it.
  reviseDisabledReason?: string;
  // Long script edit: the sheet stays open while the edit is sent, and a server rejection of the chapters (its own message) shows
  // inside it. The parent clears the error with onEditOpen when the sheet is opened again.
  keepEditOpen?: boolean;
  editError?: string | null;
  onEditOpen?: () => void;
  // Sprint 5 Task 7 R7: the Gate 1 edit opens as a full-screen editor; a long script is also checked for its chapters
  // while typing, and its length is shown against the target.
  isLongScript?: boolean;
  /** Chapter limits from the server (`runs.get.chapterBounds`), or null. */
  chapterBounds?: ChapterBounds | null;
  /** Sprint 7 Task 9: active review notes for the ScriptEditorModal collapsible drawer, and programmatic patched text. */
  reviewNotes?: ScriptEditorReviewNote[];
  patchedEditor?: { text: string; banner: string; reviewNotes?: ScriptEditorReviewNote[]; seq: number } | null;
  onPatchedEditorClose?: () => void;
}) {
  const [mode, setMode] = useState<Mode>(null);
  const [privacy, setPrivacy] = useState<Privacy>(props.defaultPrivacy ?? 'private');
  const [confirmPublic, setConfirmPublic] = useState(false);
  const [extrasOpen, setExtrasOpen] = useState(false);
  const showVisibility = props.gate === 2 && flags.gate2Visibility;
  const effective: Privacy = showVisibility ? privacy : 'private';
  const extras = props.publishExtras ?? {};
  const extrasSummary = [
    extras.playlistId ? `Playlist: ${extras.playlistTitle || extras.playlistId}` : null,
    extras.firstCommentText ? 'First comment' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  if (props.isSubmitting && !(props.keepEditOpen && (mode === 'edit' || Boolean(props.patchedEditor)))) {
    return (
      <View style={styles.submitting}>
        <ActivityIndicator />
        <Text style={styles.submittingText}>Submitting decision…</Text>
      </View>
    );
  }

  const approveLabel =
    props.gate === 1
      ? 'Approve'
      : effective === 'public'
        ? 'Approve & publish publicly'
        : `Approve & upload as ${effective}`;

  const handleApprove = () => {
    if (props.gate === 2 && effective === 'public') setConfirmPublic(true);
    else props.onApprove(showVisibility ? effective : undefined, props.gate === 2 ? extras : undefined);
  };

  return (
    <View style={styles.wrap}>
      {showVisibility ? (
        <View style={styles.visibility}>
          <Text style={styles.visibilityLabel}>YouTube visibility</Text>
          <View style={styles.segment}>
            {PRIVACY_OPTIONS.map((o) => (
              <Pressable
                key={o.value}
                onPress={() => setPrivacy(o.value)}
                style={[styles.segmentItem, privacy === o.value && styles.segmentItemActive]}
                accessibilityRole="radio"
                accessibilityState={{ selected: privacy === o.value }}
              >
                <Text style={[styles.segmentText, privacy === o.value && styles.segmentTextActive]}>{o.label}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={[styles.hint, privacy === 'public' && styles.hintWarn]}>{PRIVACY_HINT[privacy]}</Text>
        </View>
      ) : null}

      {props.gate === 2 && props.onChangePublishExtras ? (
        <Pressable
          onPress={() => setExtrasOpen(true)}
          accessibilityRole="button"
          style={styles.extrasRow}
        >
          <View style={styles.flex}>
            <Text style={styles.extrasTitle}>Distribution extras (optional)</Text>
            <Text style={styles.hint} numberOfLines={1}>
              {extrasSummary || 'None selected'}
            </Text>
          </View>
          <Feather name="chevron-right" size={16} color={color.muted} />
        </Pressable>
      ) : null}

      {/* Standard action bar (NEXT 1 Gate 1 board): Reject and Edit/Revise side by side, Approve full width below. */}
      <View style={styles.row}>
        <SecondaryButton label={props.gate === 1 ? "Reject and stop run" : "Reject"} icon="x" disabled={props.disabled} onPress={() => setMode('reject')} style={[styles.flex, props.gate === 1 && styles.gate1Secondary]} />
        <SecondaryButton
          label={props.gate === 1 ? 'Edit script' : 'Revise'}
          icon={props.gate === 1 ? 'edit-2' : 'rotate-cw'}
          disabled={props.disabled || (props.gate === 2 && Boolean(props.reviseDisabledReason))}
          onPress={() => {
            props.onEditOpen?.();
            setMode('edit');
          }}
          style={[styles.flex, props.gate === 1 && styles.gate1Secondary]}
        />
      </View>
      {props.gate === 2 && props.reviseDisabledReason ? <Text style={styles.hint}>{props.reviseDisabledReason}</Text> : null}
      <PrimaryButton label={approveLabel} disabled={props.disabled} icon={props.gate === 1 ? 'check' : 'arrow-up'} onPress={handleApprove} />

      {props.gate === 1 ? (
        <ScriptEditorModal
          visible={mode === 'edit' || Boolean(props.patchedEditor)}
          editorKey={props.patchedEditor ? `patch-${props.patchedEditor.seq}` : 'manual'}
          initialText={props.patchedEditor ? props.patchedEditor.text : (props.initialEditText ?? '')}
          patchBanner={props.patchedEditor ? props.patchedEditor.banner : null}
          reviewNotes={props.patchedEditor ? props.patchedEditor.reviewNotes : props.reviewNotes}
          isLong={Boolean(props.isLongScript)}
          bounds={props.chapterBounds ?? null}
          pending={Boolean(props.keepEditOpen && props.isSubmitting)}
          error={props.keepEditOpen ? (props.editError ?? null) : null}
          onClose={() => {
            setMode(null);
            props.onPatchedEditorClose?.();
          }}
          onSave={(text) => {
            if (!props.keepEditOpen) {
              setMode(null);
              props.onPatchedEditorClose?.();
            }
            props.onEditOrRevise(text);
          }}
        />
      ) : null}

      <TextEntrySheet
        visible={mode === 'reject' || (mode === 'edit' && props.gate === 2)}
        title={
          mode === 'reject' ? 'Reason for rejection' : props.gate === 1 ? 'Edited script text' : 'Revision notes'
        }
        initialText={mode === 'edit' && props.gate === 1 ? (props.initialEditText ?? '') : ''}
        placeholder={mode === 'reject' ? 'Why is this being rejected?' : 'Enter text…'}
        submitLabel={mode === 'reject' ? (props.gate === 1 ? 'Reject and stop run' : 'Reject') : props.gate === 1 ? 'Save edit' : 'Send revision'}
        pending={Boolean(props.keepEditOpen && mode === 'edit' && props.isSubmitting)}
        error={props.keepEditOpen && mode === 'edit' ? (props.editError ?? null) : null}
        onClose={() => setMode(null)}
        onSubmit={(text) => {
          const m = mode;
          if (!(props.keepEditOpen && m === 'edit')) setMode(null);
          if (m === 'reject') props.onReject(text);
          else props.onEditOrRevise(text);
        }}
      />

      <ConfirmSheet
        visible={confirmPublic}
        onClose={() => setConfirmPublic(false)}
        icon="arrow-up"
        title="Publish publicly?"
        body="It goes live on the channel for everyone as soon as it uploads."
        confirmLabel="Publish"
        onConfirm={() => {
          setConfirmPublic(false);
          props.onApprove('public', extras);
        }}
      />

      {props.gate === 2 && props.onChangePublishExtras ? (
        <PublishExtrasSheet
          visible={extrasOpen}
          onClose={() => setExtrasOpen(false)}
          draft={extras}
          playlists={props.playlists ?? []}
          scopeMissing={props.playlistsScopeMissing}
          onSave={props.onChangePublishExtras}
        />
      ) : null}
    </View>
  );
}

function TextEntrySheet(props: {
  visible: boolean;
  title: string;
  initialText: string;
  placeholder: string;
  submitLabel: string;
  pending?: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit: (text: string) => void;
}) {
  return (
    <BottomSheet visible={props.visible} onClose={props.onClose}>
      {/* remounted per open so the initial text is re-applied */}
      {props.visible ? <TextEntryBody {...props} /> : null}
    </BottomSheet>
  );
}

function TextEntryBody({ title, initialText, placeholder, submitLabel, pending, error, onClose, onSubmit }: Parameters<typeof TextEntrySheet>[0]) {
  const [text, setText] = useState(initialText);
  return (
    <>
      <Text style={styles.sheetTitle}>{title}</Text>
      <TextInput
        selectionColor={color.accent}
        cursorColor={color.accent}
        style={styles.sheetInput}
        value={text}
        onChangeText={setText}
        multiline
        scrollEnabled
        autoFocus
        placeholder={placeholder}
        placeholderTextColor={color.muted}
      />
      {error ? <Text style={styles.sheetError}>{error}</Text> : null}
      <View style={styles.row}>
        <SecondaryButton label="Cancel" onPress={onClose} style={styles.flex} />
        <PrimaryButton
          label={submitLabel}
          loading={pending}
          disabled={!text.trim()}
          onPress={() => onSubmit(text.trim())}
          style={styles.flex}
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.sm },
  row: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  flex: { flex: 1 },
  gate1Secondary: { height: 'auto', minHeight: 54, paddingVertical: 10, paddingHorizontal: 12 },
  submitting: { flexDirection: 'row', alignItems: 'center', gap: space.sm, justifyContent: 'center', padding: space.md },
  submittingText: { ...type.meta },
  visibility: { gap: 6 },
  extrasRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: radius.md,
    backgroundColor: color.surface2,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  extrasTitle: { fontFamily: font.semibold, fontSize: 13, color: color.ink },
  visibilityLabel: { fontFamily: font.bold, fontSize: 12, color: color.muted, textTransform: 'uppercase' },
  segment: { flexDirection: 'row', backgroundColor: color.surface2, borderRadius: radius.md, padding: 3 },
  segmentItem: { flex: 1, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm },
  segmentItemActive: { backgroundColor: color.bg },
  segmentText: { fontFamily: font.semibold, fontSize: 14, color: color.muted },
  segmentTextActive: { color: color.ink },
  hint: { ...type.meta, fontSize: 12 },
  hintWarn: { color: color.warnText },
  sheetError: { ...type.body, color: color.danger },
  sheetTitle: { ...type.stackTitle, color: color.ink },
  sheetInput: {
    borderWidth: 2,
    borderColor: color.inputBorder,
    borderRadius: radius.lg,
    padding: space.md,
    minHeight: 120,
    maxHeight: 220,
    textAlignVertical: 'top',
    ...type.body,
    color: color.ink,
  },
});
