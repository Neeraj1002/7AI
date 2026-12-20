const ONES_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
] as const;

const TENS_WORDS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'] as const;

function underThousandToWords(n: number): string {
  const parts: string[] = [];
  if (n >= 100) {
    parts.push(`${ONES_WORDS[Math.floor(n / 100)]} hundred`);
    n %= 100;
  }
  if (n >= 20) {
    const tens = TENS_WORDS[Math.floor(n / 10)];
    const rem = n % 10;
    parts.push(rem > 0 ? `${tens}-${ONES_WORDS[rem]}` : tens);
  } else if (n > 0) {
    parts.push(ONES_WORDS[n]);
  }
  return parts.join(' ');
}

/**
 * Deterministic cardinal-English expansion for integer tokens (e.g. `'1,836'` -> `'one thousand eight hundred thirty-six'`).
 */
export function numberTokenToSpokenEnglish(raw: string): string | null {
  const normalized = raw.replace(/,/g, '').trim();
  if (!/^\d{1,12}$/.test(normalized)) return null;
  if (normalized.length > 1 && normalized.startsWith('0')) return null;
  const value = Number(normalized);
  if (!Number.isSafeInteger(value) || value < 0) return null;
  if (value === 0) return 'zero';

  const scales: Array<[number, string]> = [
    [1_000_000_000, 'billion'],
    [1_000_000, 'million'],
    [1_000, 'thousand'],
  ];
  const parts: string[] = [];
  let rem = value;
  for (const [divisor, label] of scales) {
    if (rem >= divisor) {
      parts.push(`${underThousandToWords(Math.floor(rem / divisor))} ${label}`);
      rem %= divisor;
    }
  }
  if (rem > 0) {
    parts.push(underThousandToWords(rem));
  }
  return parts.join(' ');
}

const COMMA_GROUPED_INT_RE = /\b(\d{1,3}(?:,\d{3})+)\b/g;

/**
 * Expands comma-grouped 4+ digit cardinal numbers (`1,836`, `2,000`, `1,250,000`) into spoken
 * English words prior to initial TTS synthesis so TTS pronounces multi-thousand counts reliably,
 * while leaving ungrouped 4-digit calendar years (`1953`, `1986`, `1997`) untouched.
 */
export function expandCommaGroupedNumbersForTts(text: string): string {
  return text.replace(COMMA_GROUPED_INT_RE, (match, token: string, offset: number, full: string) => {
    const prevChar = offset > 0 ? full[offset - 1] : '';
    const tail = full.slice(offset + match.length);
    if (prevChar === '.' || /^\.\d/.test(tail)) {
      return match;
    }
    return numberTokenToSpokenEnglish(token) ?? match;
  });
}
