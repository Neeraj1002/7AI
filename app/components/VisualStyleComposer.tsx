import React, { useMemo, useState } from 'react';
import { View, Text, TextInput, Pressable, ScrollView, StyleSheet, ActivityIndicator } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { useTRPCClient } from '../lib/trpc';
import { useDebouncedValue } from '../lib/use-debounced-value';
import type { ProfileForm } from '../lib/profile-form';
import {
  CUSTOM_ART_STYLE,
  LEGACY_STYLE_NOTE,
  applyRecipe,
  compileInputOf,
  composerMode,
  effectiveSkin,
  matchingRecipe,
  stylePromptLabels,
  type VisualPresets,
} from '../lib/visual-style';
import { color, font, radius, space, type } from '../lib/theme';

type FeatherName = React.ComponentProps<typeof Feather>['name'];
// Presentation only: an icon per medium card. Unknown keys fall back to a generic pen.
const MEDIUM_ICON: Record<string, FeatherName> = {
  'field-diagram-ink': 'edit-3',
  'stickman-ink': 'user',
  'technical-blueprint': 'grid',
  'editorial-zine': 'scissors',
  'vintage-engraving': 'feather',
  'cutout-papercraft': 'layers',
  custom: 'type',
};

// Path B P4-T3: the 2-axis Visual Style Composer. Axis 1 = VisualSkin swatches (paper + palette), axis 2 = Art Medium
// cards, plus starter recipes, an optional one-line twist and a live plain-English preview compiled by the server. Custom
// unlocks raw prompt editing. Everything it edits lives in the Content profile form; the screen saves it.
export function VisualStyleComposer({
  form,
  onChange,
}: {
  form: ProfileForm;
  onChange: (next: ProfileForm) => void;
}) {
  const trpcClient = useTRPCClient();
  const presetsQuery = useQuery({
    queryKey: ['channels', 'visualPresets'],
    queryFn: () => trpcClient.channels.visualPresets.query(),
    staleTime: Infinity,
  });
  const presets: VisualPresets | undefined = presetsQuery.data;
  const mode = composerMode(form);
  const skinKey = effectiveSkin(form, presets);
  const recipe = matchingRecipe(presets, form);
  const compileInput = useDebouncedValue(useMemo(() => compileInputOf(form), [form]), 350);
  const preview = useQuery({
    queryKey: ['channels', 'compileVisualStyle', compileInput],
    enabled: compileInput !== null,
    queryFn: () => trpcClient.channels.compileVisualStyle.query(compileInput!),
    placeholderData: (prev) => prev,
  });
  const [showPrompt, setShowPrompt] = useState(false);
  const labels = stylePromptLabels(mode);

  if (presetsQuery.isLoading) return <ActivityIndicator />;
  if (presetsQuery.isError || !presets) {
    return <Text style={styles.error} accessibilityRole="alert">Couldn&apos;t load the visual styles. Go back and try again.</Text>;
  }

  return (
    <View style={styles.root}>
      <Text style={styles.groupName}>Starter recipes</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.recipeRow}>
        {presets.recipes.map((r) => {
          const on = recipe?.key === r.key;
          const swatch = presets.skins.find((s) => s.key === r.visualSkin)?.swatch;
          return (
            <Pressable
              key={r.key}
              onPress={() => onChange(applyRecipe(form, r))}
              style={[styles.recipe, on && styles.selected]}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${r.label}. ${r.summary}`}
            >
              <View style={[styles.recipeChip, { backgroundColor: swatch?.bg ?? color.surface2, borderColor: swatch?.accent ?? color.border }]}>
                <Feather name={MEDIUM_ICON[r.artStyle] ?? 'edit-3'} size={16} color={swatch?.text ?? color.ink} />
              </View>
              <Text style={styles.cardTitle}>{r.label}</Text>
              <Text style={styles.cardNote} numberOfLines={3}>{r.summary}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <Text style={styles.groupName}>1 · Skin (paper & palette)</Text>
      <View style={styles.grid}>
        {presets.skins.map((s) => {
          const on = skinKey === s.key;
          return (
            <Pressable
              key={s.key}
              onPress={() => onChange({ ...form, visualSkin: s.key })}
              style={[styles.skin, on && styles.selected]}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${s.label}: ${s.paper}, ${s.accentName} accent`}
            >
              <View style={[styles.swatch, { backgroundColor: s.swatch.bg }]}>
                <View style={[styles.swatchBar, { backgroundColor: s.swatch.text }]} />
                <View style={[styles.swatchDot, { backgroundColor: s.swatch.accent }]} />
                <View style={[styles.swatchDot, { backgroundColor: s.swatch.highlight }]} />
              </View>
              <Text style={styles.cardTitle} numberOfLines={2}>{s.label}</Text>
            </Pressable>
          );
        })}
      </View>

      <Text style={styles.groupName}>2 · Art medium</Text>
      <View style={styles.grid}>
        {presets.artStyles.map((a) => {
          const on = form.artStyle === a.key;
          return (
            <Pressable
              key={a.key}
              onPress={() => onChange({ ...form, artStyle: a.key, visualSkin: form.visualSkin || skinKey })}
              style={[styles.medium, on && styles.selected]}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${a.label}. ${a.summary}`}
            >
              <Feather name={MEDIUM_ICON[a.key] ?? 'edit-3'} size={18} color={on ? color.accent : color.ink} />
              <Text style={styles.cardTitle}>{a.label}</Text>
              <Text style={styles.cardNote} numberOfLines={3}>{a.summary}</Text>
            </Pressable>
          );
        })}
      </View>

      {mode === 'legacy' ? <Text style={styles.note}>{LEGACY_STYLE_NOTE}</Text> : null}

      <Text style={styles.label}>
        Setting or era twist <Text style={styles.labelNote}>· optional, one line</Text>
      </Text>
      <TextInput
        selectionColor={color.accent}
        cursorColor={color.accent}
        style={styles.input}
        value={form.styleTwist}
        maxLength={presets.styleTwistMax}
        onChangeText={(v) => onChange({ ...form, styleTwist: v })}
        placeholder="e.g. 1970s newsroom, or a busy container port"
        placeholderTextColor={color.muted}
      />

      {mode === 'custom' ? (
        <View style={styles.customBox}>
          <Text style={styles.label}>{labels.style}</Text>
          <TextInput
            selectionColor={color.accent}
            cursorColor={color.accent}
            style={[styles.input, styles.multiline]}
            value={form.stylePrompt}
            onChangeText={(v) => onChange({ ...form, stylePrompt: v })}
            multiline
            placeholder="Describe how generated images and clips should be drawn"
            placeholderTextColor={color.muted}
          />
          <Text style={styles.label}>{labels.negative}</Text>
          <TextInput
            selectionColor={color.accent}
            cursorColor={color.accent}
            style={[styles.input, styles.multiline]}
            value={form.negativePrompt}
            onChangeText={(v) => onChange({ ...form, negativePrompt: v })}
            multiline
            placeholderTextColor={color.muted}
          />
          <Text style={styles.note}>{labels.note}</Text>
        </View>
      ) : null}

      <View style={styles.preview}>
        <Text style={styles.groupName}>Resulting look</Text>
        {compileInputOf(form) === null ? (
          <Text style={styles.cardNote}>
            {mode === 'legacy' ? 'Your existing style prompt, used as written.' : 'Pick a recipe or a medium to see the look.'}
          </Text>
        ) : preview.isError ? (
          <Text style={styles.error}>Couldn&apos;t build the preview. Your choice is still saved with the profile.</Text>
        ) : preview.data ? (
          <>
            <Text style={styles.previewText}>{preview.data.summary}</Text>
            <Pressable onPress={() => setShowPrompt((v) => !v)} accessibilityRole="button" style={styles.disclosure}>
              <Text style={styles.disclosureText}>{showPrompt ? 'Hide the prompt' : 'Show the prompt the models read'}</Text>
              <Feather name={showPrompt ? 'chevron-up' : 'chevron-down'} size={16} color={color.muted} />
            </Pressable>
            {showPrompt ? (
              <>
                <Text style={styles.mono} selectable>{preview.data.stylePrompt}</Text>
                <Text style={styles.mono} selectable>Avoid: {preview.data.negativePrompt}</Text>
              </>
            ) : null}
          </>
        ) : (
          <ActivityIndicator />
        )}
      </View>

      {form.artStyle && form.artStyle !== CUSTOM_ART_STYLE ? (
        <Text style={styles.note}>Need full control? Pick Custom, or add extra notes under Advanced studio overrides.</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: space.sm },
  groupName: { fontFamily: font.black, fontSize: 12, letterSpacing: 0.3, color: color.muted, paddingTop: space.sm },
  recipeRow: { gap: space.sm, paddingVertical: space.xs },
  recipe: { width: 150, padding: space.sm, gap: 4, borderWidth: 1.5, borderColor: color.border, borderRadius: radius.md },
  recipeChip: { width: 32, height: 32, borderRadius: 8, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  selected: { borderColor: color.accent, backgroundColor: color.accentSoft },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  skin: { width: '31%', minWidth: 96, padding: space.sm, gap: 6, borderWidth: 1.5, borderColor: color.border, borderRadius: radius.md },
  swatch: { height: 44, borderRadius: 8, padding: 6, flexDirection: 'row', alignItems: 'flex-end', gap: 4, borderWidth: 1, borderColor: color.border },
  swatchBar: { flex: 1, height: 4, borderRadius: 2 },
  swatchDot: { width: 12, height: 12, borderRadius: 6 },
  medium: { width: '48%', minWidth: 140, padding: space.sm, gap: 4, borderWidth: 1.5, borderColor: color.border, borderRadius: radius.md },
  cardTitle: { fontFamily: font.bold, fontSize: 13, color: color.ink },
  cardNote: { ...type.meta, fontSize: 12, lineHeight: 16 },
  label: { fontFamily: font.bold, fontSize: 13, color: color.ink, marginTop: space.xs },
  labelNote: { fontFamily: font.regular, color: color.muted },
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
  multiline: { minHeight: 72, maxHeight: 200, textAlignVertical: 'top' },
  customBox: { gap: 4 },
  preview: { gap: 4, padding: space.md, borderRadius: radius.md, backgroundColor: color.surface2 },
  previewText: { ...type.bodyStrong, color: color.ink },
  disclosure: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32 },
  disclosureText: { fontFamily: font.semibold, fontSize: 13, color: color.muted },
  mono: { fontFamily: font.regular, fontSize: 12, lineHeight: 17, color: color.ink },
  note: { ...type.meta, fontSize: 12, lineHeight: 17 },
  error: { ...type.meta, color: color.danger },
});
