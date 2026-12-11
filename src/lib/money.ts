// Money is integer paise. These helpers parse what people write and format what we show. No floating point arithmetic on totals.


/** Turn any Indic digits (Devanagari, Kannada, Telugu, Malayalam) into ASCII digits. */
export function asciiDigits(s: string): string {
  return s.replace(/[०-९೦-೯౦-౯൦-൯]/g, (ch) => {
    const c = ch.charCodeAt(0);
    if (c >= 0x0966 && c <= 0x096f) return String(c - 0x0966);
    if (c >= 0x0ce6 && c <= 0x0cef) return String(c - 0x0ce6);
    if (c >= 0x0c66 && c <= 0x0c6f) return String(c - 0x0c66);
    return String(c - 0x0d66);
  });
}

export const rupeesToMinor = (r: number): number => Math.round(r * 100);

const NF = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 0 });
const NF2 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 2 });

/** "₹2,500", "₹1,25,000", "₹450.50". Lakh grouping, paise only when there are some. Negative amounts keep their sign. */
export function formatINR(minor: number): string {
  const neg = minor < 0;
  const abs = Math.abs(minor);
  const s = abs % 100 === 0 ? NF.format(abs / 100) : NF2.format(abs / 100);
  return `${neg ? "-" : ""}₹${s}`;
}

/** Plain digits for spreadsheets: 2500.50 */
export const plainRupees = (minor: number): string => (minor / 100).toFixed(2);

// Magnitude words in the five languages, romanised and native. The number before the word is multiplied.
const MULTIPLIERS: [RegExp, number][] = [
  [/^(k|thousand|hazar|hazaar|hajar|sahasra|saavira|savira|sāvira|veyyi|veyi|aayiram|ayiram|हज़ार|हजार|ಸಾವಿರ|వెయ్యి|ആയിരം)$/i, 1_000],
  [/^(lakh|lakhs|lac|lacs|laksh|laksha|lakhsh|लाख|ಲಕ್ಷ|లక్ష|ലക്ഷം)$/i, 100_000],
  [/^(crore|cr|karod|koti|करोड़|ಕೋಟಿ|కోటి|കോടി)$/i, 10_000_000],
  [/^(sau|nooru|noru|vanda|nuru|nooraa|सौ|ನೂರು|వంద|നൂറ്)$/i, 100],
];

export type FoundAmount = { rupees: number; text: string; index: number };

/**
 * Find every amount written in a message: "1,500", "₹500", "Rs. 200", "500/-", "2k", "1.5 lakh", "२०० रुपये".
 * Returns rupees as numbers (decimals allowed), with where it was found. Never guesses: a bare word like "ten" is not an amount here.
 */
export function findAmounts(raw: string): FoundAmount[] {
  const text = asciiDigits(raw);
  const out: FoundAmount[] = [];
  const re = /(?:₹|rs\.?|inr|rupees?|रु\.?|रुपये|ರೂ\.?|రూ\.?|രൂ\.?)?\s*(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(?:\/-|\/=)?\s*([a-zA-Zऀ-ॿಀ-೿ఀ-౿ഀ-ൿ]+)?/giu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const num = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(num)) continue;
    let value = num;
    let consumed = m[0];
    const word = m[2];
    if (word) {
      const mult = MULTIPLIERS.find(([r]) => r.test(word));
      if (mult) value = num * mult[1];
      else consumed = consumed.slice(0, consumed.length - word.length);
    }
    // A number glued to a letter or inside a date/time/phone number is not an amount.
    const before = text[m.index - 1];
    if (before && /[\d./:-]/.test(before) && !/\s/.test(before) && m[0].trim() === m[1]) continue;
    const lead = m[0].length - m[0].trimStart().length;
    out.push({ rupees: Math.round(value * 100) / 100, text: consumed.trim(), index: m.index + lead });
  }
  return out;
}

const WORD_NUMBERS: Record<string, number> = {
  ek: 1, one: 1, do: 2, two: 2, teen: 3, three: 3, char: 4, four: 4, paanch: 5, panch: 5, five: 5, ten: 10, das: 10, dus: 10,
  hundred: 100, "sau": 100, "dedh sau": 150, "dhai sau": 250, "paanch sau": 500,
};
/** Spoken amounts a transcript might contain ("paanch sau", "five hundred"). Only used for voice, where digits are rare. */
export function spokenAmount(raw: string): number | null {
  const t = raw.toLowerCase().trim();
  if (WORD_NUMBERS[t] !== undefined && /\s/.test(t)) return WORD_NUMBERS[t];
  const m = /^(ek|one|do|two|teen|three|char|four|paanch|panch|five|das|dus|ten)\s+(sau|hundred|hazar|hazaar|thousand)$/.exec(t);
  if (!m) return null;
  return WORD_NUMBERS[m[1]] * (/sau|hundred/.test(m[2]) ? 100 : 1000);
}

/** The set of rupee values that appear in a message, used to check that an amount we extracted was really said. */
export const amountsIn = (raw: string): Set<number> => new Set(findAmounts(raw).map((a) => a.rupees));

export function pct(from: number, to: number): number | null {
  if (!from) return null;
  return Math.round(((to - from) / Math.abs(from)) * 100);
}

