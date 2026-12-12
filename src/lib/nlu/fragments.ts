import { fold, normalize, tokens } from "../text";
import { blankDraft, type Draft } from "./schema";

// Half-sentences people really send: "paid", "bought", "udhaar", "salary", "petrol", "ramesh". The rule parser needs an amount or a known item,
// so these used to get "I did not understand". Here they become a draft with what is known, and the validator asks for what is missing.

type Family = "paid" | "bought" | "credit" | "borrowed" | "salary" | "withdrew";

const CUES: Record<Family, string[]> = {
  paid: ["paid", "pay", "payed", "diya", "diye", "dia", "bhara", "bhugtan", "kottidde", "kotte", "koduthu", "ichanu", "ichaanu", "दिया", "भरा", "ಕೊಟ್ಟೆ", "ఇచ్చాను", "കൊടുത്തു"],
  bought: ["bought", "buy", "purchase", "purchased", "kharida", "kharidi", "kharid", "kondenu", "konde", "konnanu", "vaangi", "vangi", "खरीदा", "खरीदी", "ಖರೀದಿ", "కొన్నాను", "വാങ്ങി"],
  credit: ["udhaar", "udhar", "uddhar", "credit", "baaki", "baki", "khata", "uddari", "appu", "kadam", "उधार", "बाकी", "ಉದ್ರಿ", "అప్పు", "കടം"],
  borrowed: ["borrowed", "loan", "karz", "कर्ज", "लोन", "ಸಾಲ", "లోన్", "ലോൺ"],
  salary: ["salary", "tankhwah", "tankhah", "sambala", "sambalam", "jeetham", "jeetam", "सैलरी", "तनख्वाह", "ಸಂಬಳ", "జీతం", "ശമ്പളം"],
  withdrew: ["withdrew", "withdraw", "withdrawal", "nikala", "nikale", "निकाला"],
};

const FOLDED: [Family, Set<string>][] = (Object.keys(CUES) as Family[]).map((f) => [f, new Set(CUES[f].map((w) => fold(normalize(w))))]);

// Words that are chat, not bookkeeping: never turned into an item
const CHAT = new Set(["thanks", "thank", "thx", "ok", "okay", "hmm", "hm", "test", "testing", "bye", "good", "nice", "great", "wow", "lol", "namaste", "namaskar", "dhanyavad", "shukriya", "sorry", "please", "what", "why", "how", "who", "when", "where", "help", "hello", "hi", "hey", "yes", "no", "haan", "nahi", "illa", "avunu", "aam", "alla", "sari", "theek", "thik", "accha", "acha", "cool"]);

export type Fragment = { kind: "draft"; draft: Draft } | { kind: "known_party"; partyId: string } | { kind: "item_word"; word: string };

/** A fragment of 1–3 words with no amount in it. Returns null for anything that is a full sentence or plain chat. */
export function interpretFragment(text: string, ctx: { parties: { id?: string; name: string; aliases: string[] }[] }): Fragment | null {
  const words = tokens(text);
  if (!words.length || words.length > 3 || words.some((w) => /\d/.test(w))) return null;
  const folded = words.map((w) => fold(w));

  for (const [family, set] of FOLDED) {
    if (!folded.some((w) => set.has(w))) continue;
    const base = { ...blankDraft(), confidence: 0.8 };
    switch (family) {
      case "paid": return { kind: "draft", draft: { ...base, type: "EXPENSE" } };
      case "bought": return { kind: "draft", draft: { ...base, type: "PURCHASE" } };
      case "credit": return { kind: "draft", draft: { ...base, type: null, ambiguity: "direction" } };
      case "borrowed": return { kind: "draft", draft: { ...base, type: "LOAN_RECEIVED" } };
      case "salary": {
        // "salary ramu": the other word is who it is for
        const rest = words.filter((w, i) => !set.has(folded[i]) && !["to", "ko", "for", "of"].includes(w.toLowerCase()) && w.length >= 3);
        return { kind: "draft", draft: { ...base, type: "EMPLOYEE_SALARY", partyKind: "EMPLOYEE", ...(rest.length === 1 ? { party: rest[0].charAt(0).toUpperCase() + rest[0].slice(1) } : {}) } };
      }
      case "withdrew": return { kind: "draft", draft: { ...base, type: "OWNER_WITHDRAWAL", ambiguity: "type" } };
    }
  }

  // A person already in the book: show their statement
  const name = folded.join(" ");
  const known = ctx.parties.find((p) => fold(normalize(p.name)) === name || p.aliases.some((a) => fold(normalize(a)) === name) || fold(normalize(p.name)).split(" ")[0] === name);
  if (known?.id) return { kind: "known_party", partyId: known.id };

  // One unfamiliar word: most likely the thing they spent on ("petrol", "chai")
  if (words.length === 1 && /^\p{L}[\p{L}\p{M}]{2,}$/u.test(words[0]) && !CHAT.has(words[0])) return { kind: "item_word", word: words[0] };
  return null;
}
