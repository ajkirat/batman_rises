// Text normalisation shared by language detection, the rule parser and entity matching.
import { asciiDigits } from "./money";

/** Lower-case, NFC, Indic digits to ASCII, no zero-width characters, collapsed spaces. */
export function normalize(s: string): string {
  return asciiDigits(s.normalize("NFC").replace(/[​-‍﻿]/g, ""))
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Words of a message, keeping native scripts together and dropping punctuation. */
export function tokens(s: string): string[] {
  return normalize(s)
    .replace(/[^\p{L}\p{M}\p{N}.₹\/-]+/gu, " ")
    .split(" ")
    .map((t) => t.replace(/^[.\-/]+|[.\-/]+$/g, ""))
    .filter(Boolean);
}

/**
 * A spelling-tolerant key for romanised Indian languages: people write "kharch", "kharcha", "karch", "aaythu", "aythu", "paalu" and "palu" for the same word.
 * Doubled letters collapse, long vowels shorten, v/w and silent h merge. Native script is returned unchanged.
 */
export function fold(word: string): string {
  if (/[^\u0000-ɏ]/.test(word)) return word;
  return word
    .toLowerCase()
    .replace(/w/g, "v")
    .replace(/([kgcjtdpb])h/g, "$1")
    .replace(/z/g, "j")
    .replace(/(.)\1+/g, "$1")
    .replace(/[aeiou]+/g, (v) => v[0]);
}

/** Edit distance, capped. Used to forgive one typo in words of five letters or more. */
export function editDistance(a: string, b: string, cap = 2): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let cur = [i];
    let min = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      min = Math.min(min, cur[j]);
    }
    if (min > cap) return cap + 1;
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
    cur = [];
  }
  return prev[b.length];
}

/** Common case endings that stick to a word: "petrolinu" (ml), "petrol ge" (kn), "doodhka". We try the word with and without them. */
const SUFFIXES = ["inu", "ilekku", "ile", "yude", "ude", "ku", "ge", "ki", "ke", "ko", "nu", "ni", "na", "ka", "ki", "ne", "il", "ina", "ina", "ലെ", "ന്", "ക്ക്", "ಗೆ", "ಕ್ಕೆ", "కి", "కు", "ను"];
export function stems(word: string): string[] {
  const out = [word];
  for (const s of SUFFIXES) if (word.length > s.length + 2 && word.endsWith(s)) out.push(word.slice(0, -s.length));
  return out;
}

export const isNative = (s: string): boolean => /[ऀ-ൿ]/.test(s);
