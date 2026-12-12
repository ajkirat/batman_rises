import { addDays, type DateStr } from "../dates";
import { normalize } from "../text";

// People send one detail at a time: "milk 300", then "upi", then "from ramesh", then "yesterday". Each short message that only adds a detail
// belongs to the entry they just made. This reads such a message; the engine applies it to the last entry. Latin-script words and the
// everyday Hinglish ones; anything else (or anything with another meaning left over) is not a follow-up and is read as a new message.

export type FollowUp = { mode: "CASH" | "UPI" | "CARD" | "BANK" | null; date: DateStr | null; partyText: string | null };

const MODES: [RegExp, NonNullable<FollowUp["mode"]>][] = [
  [/\b(upi|gpay|g pay|google pay|phonepe|phone pe|paytm|bhim)\b/, "UPI"],
  [/\b(card|debit card|swipe|swiped)\b/, "CARD"],
  [/\b(cash|nagad|naqad)\b/, "CASH"],
  [/\b(bank|neft|imps|transfer|cheque)\b/, "BANK"],
];
const DATES: [RegExp, number][] = [[/\b(day before yesterday|parso)\b/, -2], [/\b(yesterday|kal)\b/, -1], [/\b(today|aaj)\b/, 0]];
const FILLER = /\b(paid|pay|payment|by|via|through|thru|on|in|with|using|it|was|were|that|this|the|a|an|from|to|se|ko|ke|mode|done|i|me|my|also|actually|sorry|only|and|bought|taken|no|nope|nahi|nahin|meant|oops)\b/g;

export function readFollowUp(text: string, today: DateStr): FollowUp | null {
  if (/\d/.test(text)) return null;
  let s = normalize(text);
  if (!s || s.split(" ").length > 7) return null;
  let mode: FollowUp["mode"] = null, date: DateStr | null = null;
  for (const [re, m] of MODES) if (re.test(s)) { mode = m; s = s.replace(re, " "); break; }
  for (const [re, d] of DATES) if (re.test(s)) { date = addDays(today, d); s = s.replace(re, " "); break; }
  const left = s.replace(FILLER, " ").replace(/\s+/g, " ").trim();
  if (!mode && !date && !left) return null;
  // a bare name ("ramesh") opens that person's statement; it is a detail of the last entry only with a pointer word ("from ramesh", "ramesh ko")
  if (!mode && !date && !/\b(from|to|se|ko|by|for)\b/.test(normalize(text))) return null;
  if (left && (left.split(" ").length > 3 || !/^[a-z ]+$/.test(left))) return null;
  return { mode, date, partyText: left || null };
}
