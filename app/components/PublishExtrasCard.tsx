import React, { useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { BottomSheet } from './BottomSheet';
import { OptionSheet } from './OptionSheet';
import { PrimaryButton, SecondaryButton } from './Buttons';
import { Card } from './Card';
import { StatusChip } from './StatusChip';
import { color, font, radius, space, type } from '../lib/theme';

export type PublishExtrasDraft = {
  playlistId?: string;
  playlistTitle?: string;
  firstCommentText?: string;
};

export type PublishExtraStatus = 'done' | 'skipped' | 'needs_reconnect_or_manual' | 'failed';

export type PublishExtrasResult = {
  playlistAdded?: {
    status: PublishExtraStatus;
    playlistId?: string;
    detail?: string;
  };
  commentPosted?: {
    status: PublishExtraStatus;
    commentId?: string;
    founderPinHandover?: boolean;
    pinUrl?: string;
    detail?: string;
  };
  companionLinkSet?: {
    status: 'done' | 'skipped';
    url?: string;
  };
};

const COMMENT_MAX = 1000;

export function PublishExtrasSheet(props: {
  visible: boolean;
  onClose: () => void;
  draft: PublishExtrasDraft;
  playlists: { id: string; title: string }[];
  scopeMissing?: boolean;
  onSave: (next: PublishExtrasDraft) => void;
}) {
  return (
    <BottomSheet visible={props.visible} onClose={props.onClose}>
      {props.visible ? <PublishExtrasSheetBody {...props} /> : null}
    </BottomSheet>
  );
}

function PublishExtrasSheetBody(props: Parameters<typeof PublishExtrasSheet>[0]) {
  const [playlistId, setPlaylistId] = useState(props.draft.playlistId ?? '');
  const [playlistTitle, setPlaylistTitle] = useState(props.draft.playlistTitle ?? '');
  const [comment, setComment] = useState(props.draft.firstCommentText ?? '');
  const [pickerOpen, setPickerOpen] = useState(false);

  const selectedLabel =
    playlistTitle ||
    props.playlists.find((p) => p.id === playlistId)?.title ||
    (playlistId ? playlistId : 'None');

  const commit = () => {
    const trimmedPlaylist = playlistId.trim();
    const trimmedComment = comment.trim().slice(0, COMMENT_MAX);
    props.onSave({
      ...(trimmedPlaylist ? { playlistId: trimmedPlaylist, ...(playlistTitle ? { playlistTitle } : {}) } : {}),
      ...(trimmedComment ? { firstCommentText: trimmedComment } : {}),
    });
    props.onClose();
  };

  return (
    <>
      <Text style={styles.sheetTitle}>Distribution extras</Text>

      <Text style={styles.fieldLabel}>Add to playlist</Text>
      {props.playlists.length > 0 && !props.scopeMissing ? (
        <Pressable
          onPress={() => setPickerOpen(true)}
          accessibilityRole="button"
          style={styles.selectBox}
        >
          <Text style={playlistId ? styles.selectValue : styles.selectPlaceholder} numberOfLines={1}>
            {selectedLabel}
          </Text>
          <Feather name="chevron-down" size={16} color={color.muted} />
        </Pressable>
      ) : (
        <>
          <TextInput
            value={playlistId}
            onChangeText={(v) => {
              setPlaylistId(v);
              setPlaylistTitle('');
            }}
            placeholder="Optional YouTube playlist ID"
            placeholderTextColor={color.muted}
            style={styles.singleInput}
            selectionColor={color.accent}
            cursorColor={color.accent}
          />
          {props.scopeMissing ? (
            <Text style={styles.helper}>
              Playlist list unavailable — reconnect YouTube in Channel settings or paste a playlist ID.
            </Text>
          ) : null}
        </>
      )}

      <Text style={styles.fieldLabel}>First comment (posted after upload)</Text>
      <TextInput
        value={comment}
        onChangeText={(v) => setComment(v.slice(0, COMMENT_MAX))}
        multiline
        placeholder="Ask viewers a question or share a note…"
        placeholderTextColor={color.muted}
        style={styles.commentInput}
        selectionColor={color.accent}
        cursorColor={color.accent}
      />
      <Text style={styles.helper}>
        {comment.length} / {COMMENT_MAX} characters
      </Text>

      <View style={styles.row}>
        <SecondaryButton
          label="Clear"
          onPress={() => {
            props.onSave({});
            props.onClose();
          }}
          style={styles.flex}
        />
        <PrimaryButton label="Done" onPress={commit} style={styles.flex} />
      </View>

      <OptionSheet
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title="Add to playlist"
        options={[
          { value: '', label: 'None' },
          ...props.playlists.map((p) => ({ value: p.id, label: p.title })),
        ]}
        selected={playlistId}
        onSelect={(val) => {
          const picked = props.playlists.find((p) => p.id === val);
          setPlaylistId(val ?? '');
          setPlaylistTitle(picked?.title ?? '');
        }}
      />
    </>
  );
}

function statusChipProps(status: PublishExtraStatus, doneLabel: string): { kind: 'ok' | 'attention' | 'neutral' | 'error'; label: string } {
  if (status === 'done') return { kind: 'ok', label: doneLabel };
  if (status === 'needs_reconnect_or_manual') return { kind: 'attention', label: 'Reconnect YouTube' };
  if (status === 'skipped') return { kind: 'neutral', label: 'Skipped' };
  return { kind: 'error', label: 'Failed' };
}

export function PostPublishExtrasCard({ extras }: { extras: PublishExtrasResult }) {
  if (!extras.playlistAdded && !extras.commentPosted && !extras.companionLinkSet) return null;

  return (
    <Card>
      <Text style={styles.cardTitle}>Post-publish extras</Text>
      {extras.playlistAdded ? (
        <View style={styles.statusRow}>
          <Text style={styles.statusName}>Playlist</Text>
          <StatusChip {...statusChipProps(extras.playlistAdded.status, 'Added')} />
        </View>
      ) : null}
      {extras.commentPosted ? (
        <View style={styles.statusRow}>
          <Text style={styles.statusName}>First comment</Text>
          <StatusChip {...statusChipProps(extras.commentPosted.status, 'Posted')} />
        </View>
      ) : null}
      {extras.playlistAdded?.status === 'needs_reconnect_or_manual' ||
      extras.commentPosted?.status === 'needs_reconnect_or_manual' ? (
        <Text style={styles.helper}>
          Reconnect YouTube in Channel settings to grant playlist/comment permissions.
        </Text>
      ) : null}
      {extras.commentPosted?.founderPinHandover && extras.commentPosted.pinUrl ? (
        <View style={styles.pinWrap}>
          <Text style={styles.helper}>YouTube API does not allow auto-pinning comments:</Text>
          <SecondaryButton
            label="Pin comment on YouTube"
            icon="external-link"
            onPress={() => void Linking.openURL(extras.commentPosted!.pinUrl!)}
          />
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  sheetTitle: { ...type.stackTitle, color: color.ink },
  fieldLabel: { fontFamily: font.bold, fontSize: 12, color: color.muted, textTransform: 'uppercase', marginTop: space.xs },
  selectBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 2,
    borderColor: color.inputBorder,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    backgroundColor: color.surface,
  },
  selectValue: { ...type.body, color: color.ink, flex: 1, marginRight: space.sm },
  selectPlaceholder: { ...type.body, color: color.muted, flex: 1, marginRight: space.sm },
  singleInput: {
    borderWidth: 2,
    borderColor: color.inputBorder,
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    ...type.body,
    color: color.ink,
  },
  commentInput: {
    borderWidth: 2,
    borderColor: color.inputBorder,
    borderRadius: radius.lg,
    padding: space.md,
    minHeight: 100,
    maxHeight: 180,
    textAlignVertical: 'top',
    ...type.body,
    color: color.ink,
  },
  helper: { ...type.meta, fontSize: 12 },
  row: { flexDirection: 'row', gap: space.sm, alignItems: 'center', marginTop: space.xs },
  flex: { flex: 1 },
  cardTitle: { ...type.sectionTitle, color: color.ink },
  statusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.xs },
  statusName: { ...type.body, color: color.ink },
  pinWrap: { gap: space.xs, marginTop: space.xs },
});
