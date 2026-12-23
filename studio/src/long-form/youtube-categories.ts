// Path B P4-T3: the human names for the YouTube category ids a creator is offered in channel settings. The profile still
// stores the numeric id as a string (`packaging.categoryId`, sent as `snippet.categoryId` on upload); this list only
// gives the settings screen a typed picker instead of a raw number box. Any other id YouTube accepts stays valid in the
// profile and is shown as a custom id.

export type YoutubeCategory = { id: string; label: string };

export const YOUTUBE_CATEGORIES: readonly YoutubeCategory[] = [
  { id: '27', label: 'Education' },
  { id: '28', label: 'Science & Technology' },
  { id: '22', label: 'People & Blogs' },
  { id: '24', label: 'Entertainment' },
  { id: '25', label: 'News & Politics' },
];

// YouTube category 27 = Education; used when the channel profile sets none.
export const DEFAULT_YOUTUBE_CATEGORY_ID = '27';

export function youtubeCategoryLabel(id: string | null | undefined): string | null {
  if (!id) return null;
  return YOUTUBE_CATEGORIES.find((c) => c.id === id)?.label ?? null;
}
