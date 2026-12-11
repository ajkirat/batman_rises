// Language detection for one WhatsApp message: native scripts by Unicode block, romanised text by marker words.
// Words that belong to a single language weigh more than words several languages share. Item words (milk, petrol, sales) never vote:
// shopkeepers use English item words in every language.
import type { Lang } from "../domain";
import { fold, tokens } from "../text";

export type Detected = { lang: Lang | null; script: "native" | "roman" | "none"; confidence: number; scores: Record<Lang, number> };

const BLOCKS: [Lang, RegExp][] = [
  ["hi", /[ऀ-ॿ]/g],
  ["kn", /[ಀ-೿]/g],
  ["te", /[ఀ-౿]/g],
  ["ml", /[ഀ-ൿ]/g],
];

const words = (s: string, w: number): Record<string, number> => Object.fromEntries(s.split(/\s+/).filter(Boolean).map((x) => [fold(x), w]));

const MARKERS: Record<Lang, Record<string, number>> = {
  en: {
    ...words("the is are was were for spent paid bought sold sell today yesterday tomorrow how much many did what which who whom owe owes owed my me i we you have has had this last week month year compare show list from with and to of on all above below total", 1),
    ...words("spent paid bought sold how did much show compare owe", 1.5),
  },
  hi: {
    ...words("aaj aj kal ka ki ke ko ne hai hain tha thi hua hui hue liya liye kharida kharide becha bechi bechna mein me se par pe rupaye rupaiye rupay kitna kitne kitni mera meri mere maine humne diya diye gaye gayi nahi lekin saman samaan maal udhaar udhar baki baaki pichle pichhle is iss mahine hafte hisaab kharcha kharch", 2),
    ...words("aur", 1),
  },
  kn: {
    ...words("ivattu ivatu indu ninne nenne haalu halu sakkare tagonde tagondu tagondevu aaythu aytu ayitu aayitu kotte kottenu kottevu mattu yeshtu estu nanna nanage beku idhe ide alli bandide bandithu maarata maratha hanna bele beda inda dinna tingalu tinglu kharchu hogide khaali bakki", 2.5),
  },
  te: {
    ...words("ivala ivvala roju ninna konnanu konnaanu konnamu vachayi vachindi vacchindi vachchayi ayyindi ayindi ayyayi ichanu ichchanu ichchaanu mariyu entha naa naaku undi ledu ammakam ammanu adigaa nela vaaram pettanu vasthe pappu", 2.5),
  },
  ml: {
    ...words("innu innale vaangi vangi chilavaayi chilavayi chilavu undayi undaayi roopa roopayude roopaykku roopakku ethra enikku ente ningal aanu alla cheythu kitti kodutthu koduthu kadam maasam aazhcha vilpana vittu", 2.5),
  },
};

export function detectLanguage(text: string): Detected {
  const scores: Record<Lang, number> = { en: 0, hi: 0, kn: 0, te: 0, ml: 0 };
  let nativeTotal = 0;
  for (const [lang, re] of BLOCKS) {
    const n = (text.match(re) ?? []).length;
    scores[lang] += n;
    nativeTotal += n;
  }
  if (nativeTotal >= 2) {
    const top = (Object.entries(scores) as [Lang, number][]).sort((a, b) => b[1] - a[1])[0];
    return { lang: top[0], script: "native", confidence: Math.min(1, top[1] / nativeTotal + 0.1), scores };
  }

  const toks = tokens(text).filter((t) => !/^[\d.,₹/-]+$/.test(t));
  if (!toks.length) return { lang: null, script: "none", confidence: 0, scores };
  for (const t of toks) {
    const f = fold(t);
    for (const lang of ["en", "hi", "kn", "te", "ml"] as Lang[]) scores[lang] += MARKERS[lang][f] ?? 0;
  }
  const ranked = (Object.entries(scores) as [Lang, number][]).sort((a, b) => b[1] - a[1]);
  const [lang, top] = ranked[0];
  const second = ranked[1][1];
  if (top < 1) return { lang: null, script: "roman", confidence: 0, scores };
  // A near tie means we do not know; the caller falls back to the person's earlier language.
  if (top - second < 0.75) return { lang: null, script: "roman", confidence: 0.2, scores };
  const confidence = Math.max(0, Math.min(1, (top - second) / top + (top >= 4 ? 0.2 : 0)));
  return { lang, script: "roman", confidence, scores };
}

/** How the person likes to be addressed, if they used a respectful word: "Anna, ..." / "bhaiya". Echoed back so the reply feels local. */
const ADDRESS = ["anna", "annaya", "akka", "chetta", "chechi", "bhaiya", "bhai", "bhaisahab", "sir", "madam", "saar", "saheb", "sahab", "maam", "amma", "appa", "garu", "boss", "didi", "dada"];
export function addressTerm(text: string): string | null {
  const t = tokens(text);
  for (const w of t.slice(0, 2).concat(t.slice(-2))) if (ADDRESS.includes(w)) return w;
  return null;
}
