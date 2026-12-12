// Deterministic interpreter. It understands the common ways shopkeepers write in the five languages and, just as importantly,
// refuses to guess: anything it cannot settle is marked ambiguous and the engine asks. The LLM interpreter produces the same shape.
import { productOf } from "./products";
import { CATEGORIES, ITEMS, ITEM_BY_SLUG, aliasesOf } from "../catalog";
import { CUES, cueIn, findPeriod, yesNo } from "../lang/cues";
import { detectLanguage } from "../lang/detect";
import { addDays, isValidDate, type DateStr } from "../dates";
import { findAmounts, type FoundAmount } from "../money";
import { fold, normalize, stems, tokens } from "../text";
import { LANGS, type Lang, type TxnType } from "../domain";
import { blankDraft, emptyInterpretation, type Draft, type Interpretation, type NluContext, type QuerySpec, type Target } from "./schema";

type CatRef = { slug: string; kind: "INCOME" | "STOCK" | "OPERATING"; item?: string };

const STOP = new Set(
  fold("a an the of for on in at to from by with i my me we our is was were am are be been it this that these those today yesterday tomorrow now and also only just some something worth total amount rupees rupee rs inr rupaye rupaiye rupay rupayi roopa roopayi roopayude roopaykku roopakku ka ki ke ko ne se mein me men par pe hai hain tha thi hua hui hue ge ku kke inda alli ni na lo ayyindi aaythu aytu ayitu undayi undu ide idhe aanu hogide ho gaya gayi gaye kiya kiye kar kara maadi madi chesanu cheythu aagide aagi ivattu ivala innu aaj kal ninne ninna innale anna akka sir bhaiya bhai madam chetta chechi garu amma appa boss out away spend please pls").split(/\s+/)
    .concat(["₹", "/-", "-"]),
);
const UNITS = new Set(["kg", "kgs", "g", "gm", "gms", "gram", "grams", "litre", "litres", "liter", "liters", "ltr", "l", "pcs", "pc", "piece", "pieces", "packet", "packets", "dozen", "nos", "bags", "bag", "boxes", "box", "cups", "units", "kilo"]);

/** The date a message talks about, if it says one. Relative words in all five languages, or dd/mm. */
export function findDate(text: string, today: DateStr): DateStr | null {
  const p = findPeriod(text);
  if (p === "today") return today;
  if (p === "yesterday") return addDays(today, -1);
  const m = /\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/.exec(normalize(text));
  if (m) {
    const day = Number(m[1]);
    const mon = Number(m[2]);
    let year = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
    if (year < 100) year += 2000;
    const d = `${year}-${String(mon).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (isValidDate(d)) return d;
  }
  return null;
}

type Index = { alias: string; ref: CatRef }[];
const itemOfRef = (r: CatRef): string | null => (r.item ? ITEM_BY_SLUG.get(r.item)?.names.en ?? null : null);

function buildCatIndex(ctx: NluContext): Map<string, CatRef> {
  const idx = new Map<string, CatRef>();
  const add = (alias: string, ref: CatRef) => {
    const k = normalize(alias).split(" ").map(fold).join(" ");
    if (k && !idx.has(k)) idx.set(k, ref);
  };
  for (const c of ctx.categories) {
    add(c.name, c);
    add(c.slug.replace(/_/g, " "), c);
    for (const a of c.aliases) add(a, c);
  }
  // Standard vocabulary the business has not used yet (milk in a garage) still resolves; the ledger creates the category on first use.
  // Items resolve to the category (group) they belong to, remembering which item was said: "milk" is the item, Groceries its category.
  const kindOf = new Map(CATEGORIES.map((c) => [c.slug, c.kind]));
  for (const it of ITEMS) for (const a of aliasesOf(it)) add(a, { slug: it.group, kind: kindOf.get(it.group) ?? it.kind, item: it.slug });
  for (const c of CATEGORIES) for (const a of aliasesOf(c)) add(a, { slug: c.slug, kind: c.kind });
  return idx;
}

function matchCategory(folded: string[], idx: Map<string, CatRef>): { ref: CatRef; used: number[] } | null {
  // Exact spellings first across the whole sentence; only then words with a case ending stuck on ("petrolinu").
  for (const useStems of [false, true]) {
    for (let n = 3; n >= 1; n--) {
      for (let i = 0; i + n <= folded.length; i++) {
        const gram = folded.slice(i, i + n);
        const keys = n === 1 ? (useStems ? stems(gram[0]).slice(1).filter((k) => k.length >= 5).map(fold) : [gram[0]]) : useStems ? [] : [gram.join(" ")];
        for (const k of keys) {
          const ref = idx.get(k);
          if (ref) return { ref, used: Array.from({ length: n }, (_, j) => i + j) };
        }
      }
    }
  }
  return null;
}

function matchParty(folded: string[], raw: string[], ctx: NluContext): { name: string; kind: Draft["partyKind"]; used: number[]; known: boolean } | null {
  for (const p of ctx.parties) {
    for (const nm of [p.name, ...p.aliases]) {
      const parts = normalize(nm).split(" ").map(fold);
      for (let i = 0; i + parts.length <= folded.length; i++) {
        if (parts.every((w, j) => folded[i + j] === w || stems(folded[i + j]).map(fold).includes(w))) return { name: p.name, kind: p.kind, used: parts.map((_, j) => i + j), known: true };
      }
    }
  }
  // An unknown name: capitalised word that is not the first word, or the word before ko / ge / ku / ki.
  const POST = new Set(["ko", "ge", "ku", "ke", "ki", "ni", "inu", "ne"]);
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i];
    if (STOP.has(folded[i]) || cueAny(folded[i]) || /^\d/.test(w)) continue;
    const cap = /^\p{Lu}/u.test(w) && i > 0;
    const before = i + 1 < raw.length && POST.has(folded[i + 1]) && /^\p{L}/u.test(w);
    if ((cap || before) && !ITEM_WORDS.has(folded[i])) return { name: w.replace(/^./u, (c) => c.toUpperCase()), kind: null, used: [i], known: false };
  }
  return null;
}
const ITEM_WORDS = new Set([...ITEMS, ...CATEGORIES].flatMap((it) => aliasesOf(it).flatMap((a) => normalize(a).split(" ").map(fold))));
const cueAny = (w: string) => Object.values(CUES).some((s) => s.has(w));

function pickAmount(found: FoundAmount[], normText: string): { amount: number | null; quantity: number | null; ambiguous: boolean } {
  const money: FoundAmount[] = [];
  let quantity: number | null = null;
  for (const a of found) {
    const after = normText.slice(a.index + a.text.length).trimStart().split(/\s+/)[0] ?? "";
    if (UNITS.has(after.replace(/[^a-z]/g, ""))) quantity = a.rupees;
    else money.push(a);
  }
  if (money.length === 1) return { amount: money[0].rupees, quantity, ambiguous: false };
  if (money.length === 0) return { amount: null, quantity, ambiguous: false };
  // Several figures: trust one only if it is explicitly marked as money.
  const marked = money.filter((a) => /^(₹|rs|inr|rupee|रु|ರೂ|రూ|രൂ)/i.test(a.text) || /(\/-|rupees?|rupaye|roopa)$/i.test(a.text));
  if (marked.length === 1) return { amount: marked[0].rupees, quantity, ambiguous: false };
  return { amount: null, quantity, ambiguous: true };
}

function paymentMode(folded: string[]): Draft["paymentMode"] {
  if (cueIn("upi", folded)) return "UPI";
  if (cueIn("card", folded)) return "CARD";
  if (cueIn("cheque", folded)) return "BANK";
  if (cueIn("cashWord", folded)) return "CASH";
  return null;
}

const CLAUSE_SPLIT = /\s*(?:(?<!\d),|,(?!\d)|[;\n]|\.(?=\s|$)|\s&\s|\s(?:and|aur|mattu|mariyu|tatha|pinne)\s)\s*/i;

function parseClause(clause: string, ctx: NluContext, idx: Map<string, CatRef>, dateDefault: DateStr | null, prev: Draft | null): Draft | null {
  const found = findAmounts(clause);
  if (!found.length) return null;
  const nt = normalize(clause);
  const raw = clause.match(/[\p{L}\p{M}][\p{L}\p{M}\p{N}'.-]*|\d[\d,./]*/gu) ?? [];
  const folded = raw.map((w) => fold(normalize(w)));
  const d = blankDraft();
  const amt = pickAmount(found, nt);
  d.amount = amt.amount;
  d.quantity = amt.quantity;
  if (amt.ambiguous) d.ambiguity = "amount";
  d.date = findDate(clause, ctx.today) ?? dateDefault;
  d.paymentMode = paymentMode(folded);

  // a sellable product ("veg puff") is not the ingredient word inside it ("veg"): leave it as a plain item for the product rule
  const prod = productOf(clause.replace(/[\d,.₹]+/g, " "));
  const cat = prod ? null : matchCategory(folded, idx);
  const party = matchParty(folded, raw, ctx);
  const has = (c: keyof typeof CUES) => cueIn(c, folded);

  // "Suresh ne 500 diye": the person before "ne" is the giver, so we received it.
  const partyIdx = party?.used[0] ?? -1;
  const neGiver = partyIdx >= 0 && folded[partyIdx + 1] === "ne";
  const received = has("received") || neGiver;
  const gave = has("gave") && !neGiver;

  if (party) {
    d.party = party.name;
    d.partyKind = party.kind;
  }
  d.category = cat?.ref.slug ?? null;
  const kind = cat?.ref.kind ?? null;

  let type: TxnType | null = null;
  let conf = 0.9;
  const bankish = has("bankWord");
  const ownerish = has("ownerWords");

  if (has("waste")) type = "WASTAGE";
  else if (has("refund") && !has("received") && !has("loan")) {
    type = "REFUND";
    if (cueIn("customer", folded)) d.refundFrom = "CUSTOMER";
    else if (cueIn("supplier", folded)) d.refundFrom = "SUPPLIER";
    else d.ambiguity = "direction";
  } else if (has("withdraw") && bankish && !ownerish) {
    type = "TRANSFER";
    d.transfer = { from: "BANK", to: "CASH" };
  } else if ((has("deposit") || has("withdraw")) && !ownerish && (bankish || cueIn("cashWord", folded)) && has("deposit")) {
    type = "TRANSFER";
    d.transfer = { from: "CASH", to: "BANK" };
  } else if (ownerish && kind && (has("spend") || has("buy") || has("gave"))) {
    // Groceries "for home": the owner's own spending, or the shop's? Only the owner can say.
    type = kind === "STOCK" ? "PURCHASE" : "EXPENSE";
    d.ambiguity = "personal";
    conf = 0.5;
  } else if (has("withdraw") || (ownerish && !kind)) {
    type = "OWNER_WITHDRAWAL";
    if (!ownerish) {
      d.ambiguity = "type";
      conf = 0.5;
    }
  } else if (has("invest")) type = "OWNER_INVESTMENT";
  else if (has("salary")) {
    type = "EMPLOYEE_SALARY";
    d.partyKind = d.partyKind ?? "EMPLOYEE";
    if (!d.party) {
      // "salary ramu 12000": the one leftover word that is not a cue, an item or a joining word is the person
      const NOT_NAME = new Set(["to", "ko", "ka", "ke", "ki", "ne", "for", "of", "the", "paid", "pay", "gave", "give", "diya", "diye", "salary", "advance"]);
      const left = raw.filter((w, i) => /^\p{L}/u.test(w) && w.length >= 3 && !cueAny(folded[i]) && !ITEM_WORDS.has(folded[i]) && !NOT_NAME.has(folded[i]));
      if (left.length === 1) { d.party = left[0].charAt(0).toUpperCase() + left[0].slice(1); d.partyKind = "EMPLOYEE"; }
      else conf = 0.7;
    }
  } else if (has("advance")) {
    type = "EMPLOYEE_ADVANCE";
    if (party?.kind === "EMPLOYEE") d.partyKind = "EMPLOYEE";
    else {
      d.ambiguity = "payee_role";
      conf = 0.55;
    }
  } else if (has("loan") && !has("credit")) {
    if (has("repaid") || (gave && !received)) type = "LOAN_REPAYMENT";
    else if (received || has("buy") || has("gave") === false) type = "LOAN_RECEIVED";
    d.partyKind = "LENDER";
  } else if (has("credit")) {
    if (gave || has("sale")) {
      type = "CREDIT_GIVEN";
      d.partyKind = d.partyKind ?? "CUSTOMER";
    } else if (has("buy") || received) {
      type = "CREDIT_RECEIVED";
      d.partyKind = d.partyKind ?? "SUPPLIER";
      d.costKind = kind === "OPERATING" ? "OPERATING" : "STOCK";
    } else {
      type = null;
      d.ambiguity = "direction";
    }
    d.paymentMode = "CREDIT";
  } else if (has("sale")) {
    type = "INCOME";
    if (kind !== "INCOME") d.category = d.category && kind !== "STOCK" ? d.category : "sales";
  } else if (received && !has("buy")) {
    if (party && !neGiver && !has("sale")) {
      type = "CUSTOMER_PAYMENT";
      d.partyKind = "CUSTOMER";
    } else if (neGiver || party) {
      type = "CUSTOMER_PAYMENT";
      d.partyKind = "CUSTOMER";
    } else {
      type = "INCOME";
      conf = kind === "INCOME" ? 0.9 : 0.6;
      if (kind !== "INCOME") d.category = d.category && kind === "OPERATING" ? null : "sales";
    }
  } else if (has("buy")) type = kind === "OPERATING" ? "EXPENSE" : "PURCHASE";
  else if (has("spend")) type = kind === "STOCK" ? "PURCHASE" : "EXPENSE";
  else if (gave) {
    if (cat && kind !== "INCOME") type = kind === "STOCK" ? "PURCHASE" : "EXPENSE";
    else if (party) {
      // "I paid Ramesh 3000": we cannot know why. Ask.
      type = null;
      d.ambiguity = "payee_role";
      conf = 0.4;
    } else type = "EXPENSE";
  } else if (kind) {
    type = kind === "INCOME" ? "INCOME" : kind === "STOCK" ? "PURCHASE" : "EXPENSE";
    conf = 0.8;
  } else if (prev?.type && !party) {
    // A bare "150 sugar"-style continuation inherits the sentence's drift only when nothing else says otherwise.
    type = prev.type === "INCOME" ? null : prev.type;
    conf = 0.7;
  }

  // Item wins over drift: "sales aaythu, 600 milk" - milk is bought even though the clause before it was a sale.
  if (!type && !d.ambiguity) d.ambiguity = "type";
  if (type === "EXPENSE" && kind === "STOCK") type = "PURCHASE";
  if (type === "PURCHASE" && kind === "OPERATING") type = "EXPENSE";
  d.type = type;
  if ((type === "EXPENSE" || type === "PURCHASE") && !d.category) {
    d.category = has("buy") && !party ? "goods" : null;
    conf = Math.min(conf, 0.75);
  }
  if (type === "EXPENSE" || type === "PURCHASE" || type === "INCOME") {
    if (d.paymentMode === null && (has("credit") || has("buy") && false)) d.paymentMode = "CREDIT";
  }

  // Leftover words describe it, so unknown items are never lost.
  const used = new Set<number>([...(cat?.used ?? []), ...(party?.used ?? [])]);
  const rest = raw.filter((w, i) => !used.has(i) && !STOP.has(folded[i]) && !cueAny(folded[i]) && !/^\d/.test(w) && !UNITS.has(w.toLowerCase()));
  // What was said is the item; the category is its broad group. A known item is named in English (shown in the person's language later).
  const itemName = cat?.ref.item ? ITEM_BY_SLUG.get(cat.ref.item)?.names.en ?? null : null;
  if (itemName) d.description = itemName;
  else if (rest.length && !(party && !cat && rest.length === 0)) d.description = rest.join(" ").slice(0, 120) || null;
  if (prod && !d.description && !party) d.description = prod.name;
  if (!cat && rest.length === 0 && d.type === null && !party && !prod) d.ambiguity = d.ambiguity ?? "type";
  d.confidence = amt.ambiguous || d.ambiguity ? Math.min(conf, 0.5) : conf;
  return d;
}

const QUESTION = fold("how much kitna kitne kitni kitna-hua yeshtu eshtu estu entha entha ethra which who whom what show list compare kaun kisko kiska kisne kya kyun tell give-me").split(/\s+/);
const WORDS = {
  list: new Set(["show", "list", "dikhao", "dikha", "toorisu", "chupinchu", "kaanikku"].map(fold)),
  owe: new Set(["owe", "owed", "dena", "dene", "baaki", "baki", "balance", "due", "pending", "dues", "kodabeku", "ivvali", "tharanam"].map(fold)),
  top: new Set(["biggest", "highest", "largest", "most", "sabse", "zyada", "jyada", "top", "heccu", "ekkuva", "kooduthal"].map(fold)),
  compare: new Set(["compare", "comparison", "versus", "vs", "tulna", "compared", "increased", "increase", "badhe", "badha", "jasti"].map(fold)),
  save: new Set(["save", "saved", "saving", "savings", "bachat", "bacha", "uliyitaya", "migulu"].map(fold)),
  cash: new Set(["drawer", "galla", "gallaa", "till", "hand", "cash-balance"].map(fold)),
  notpaid: new Set(["unpaid", "not-paid", "nahi", "udhaar", "udhar", "baki", "pending"].map(fold)),
  supplierWord: new Set(["supplier", "suppliers", "vendor", "vendors"].map(fold)),
  income: new Set(["earn", "earned", "earning", "income", "sales", "sale", "kamaya", "kamai", "kamaye", "bikri", "revenue", "collection", "ammakam", "vilpana"].map(fold)),
  spend: new Set(["spend", "spent", "spending", "expense", "expenses", "kharch", "kharcha", "kharchu", "chilavu", "kharche", "paid", "pay"].map(fold)),
  salary: new Set(["salary", "salaries", "wages", "tankhwah", "vetan", "sambala", "jeetham", "sambalam", "pagar"].map(fold)),
  summary: new Set(["summary", "report", "hisab", "hisaab", "lekha", "kanakku", "overview", "status"].map(fold)),
  cashbal: new Set(["balance", "bachi", "bacha", "left", "remaining", "should", "chahiye"].map(fold)),
};

function interpretQuery(text: string, ctx: NluContext, idx: Map<string, CatRef>): QuerySpec | null {
  const nt = normalize(text);
  const toks = tokens(text);
  const f = toks.map(fold);
  const raw = text.match(/[\p{L}\p{M}][\p{L}\p{M}\p{N}'.-]*/gu) ?? [];
  const rawF = raw.map((w) => fold(normalize(w)));
  const has = (s: Set<string>) => f.some((w) => s.has(w));
  const isQ = /\?\s*$/.test(text) || f.some((w) => QUESTION.includes(w)) || has(WORDS.list) || has(WORDS.compare) || has(WORDS.summary);
  if (!isQ) return null;

  const base: QuerySpec = { metric: "summary", period: findPeriod(text), from: null, to: null, category: null, item: null, party: null, minAmount: null, maxAmount: null, breakdown: /\b(breakdown|detail|details|list|show)\b/.test(nt) || has(WORDS.list), limit: null };
  const cat = matchCategory(rawF, idx);
  const party = matchParty(rawF, raw, ctx);
  const known = party?.known ? party : null;
  // An item named ("milk") narrows to that item; a broad category named ("groceries") covers the whole group.
  const itemOf = (c: { ref: CatRef } | null) => (c?.ref.item ? ITEM_BY_SLUG.get(c.ref.item)?.names.en ?? null : null);
  if (cat && cat.ref.slug !== "sales") {
    const it = itemOf(cat);
    if (it) base.item = it;
    else if (cat.ref.slug !== "goods") base.category = cat.ref.slug;
  }
  if (known) base.party = known.name;
  const above = /(?:above|over|more than|greater than|zyada|jyada|se zyada|>\s*)\s*₹?\s*([\d,]+)/.exec(nt);
  const below = /(?:below|under|less than|kam|<\s*)\s*₹?\s*([\d,]+)/.exec(nt);
  if (above) base.minAmount = Number(above[1].replace(/,/g, ""));
  if (below) base.maxAmount = Number(below[1].replace(/,/g, ""));

  if (base.minAmount !== null || base.maxAmount !== null) return { ...base, metric: "list", breakdown: true, period: base.period };
  if (has(WORDS.compare) && /compared|increase|badh|jasti/.test(nt)) return { ...base, metric: "category_increase", period: base.period ?? "this_month" };
  if (has(WORDS.compare)) return { ...base, metric: "compare", period: base.period ?? "this_month" };
  if (has(WORDS.save)) return { ...base, metric: "savings", period: base.period ?? "this_month" };
  if (has(WORDS.salary)) return { ...base, metric: "salary_paid", period: base.period ?? "this_month" };
  if (has(WORDS.owe) && known) return { ...base, metric: /\bowe me\b|\bme owe\b|mujhe|nanage|enikku/.test(nt) || known.kind === "CUSTOMER" ? "owed_by_party" : /\bi owe\b|\bmaine\b|mujhe dena|dena hai|nanu|njan/.test(nt) || known.kind === "SUPPLIER" ? "owed_to_party" : "owed_to_party" };
  if (/(who|kaun|kisne|yaar|evaru|evaru|aaru).*(not paid|unpaid|nahi diya|nahi diye|baki|pending|owe)|not paid me|who owes me|has not paid/.test(nt)) return { ...base, metric: "receivables" };
  if (/(whom|who|kisko|kisse).*(i owe|dena)|\bi owe\b|supplier dues|payables/.test(nt) && !known) return { ...base, metric: "payables" };
  if (/\b(drawer|galla|gallaa)\b|cash (should|in hand|balance|left)|how much cash|kitna cash|cash kitna/.test(nt)) return { ...base, metric: "cash_balance", period: null };
  if (has(WORDS.supplierWord) && has(WORDS.top)) return { ...base, metric: "top_suppliers", period: base.period ?? "this_month" };
  if (has(WORDS.top) && (has(WORDS.spend) || /expense/.test(nt))) return { ...base, metric: "top_expenses", limit: 5, period: base.period ?? "today" };
  if (has(WORDS.income) && !has(WORDS.spend)) return { ...base, metric: "income", period: base.period ?? "today" };
  if (has(WORDS.spend) || /expense|kharch/.test(nt)) return { ...base, metric: "spend", period: base.period ?? "today" };
  if (has(WORDS.summary) || has(WORDS.list)) return { ...base, metric: base.category ? "spend" : "summary", period: base.period ?? "today" };
  return null;
}

const setLang = (text: string): Interpretation["setLanguage"] => {
  const nt = normalize(text);
  if (!/(reply|speak|talk|answer|language|bhasha|bhashe|baashe|bhasa|bolo|baat|maatadu|maatlaadu|matladu|parayu|mathrubhasha|in)\b/.test(nt)) return null;
  const names: [string, NonNullable<Interpretation["setLanguage"]>][] = [["english", "en"], ["hindi", "hi"], ["kannada", "kn"], ["telugu", "te"], ["malayalam", "ml"], ["हिंदी", "hi"], ["ಕನ್ನಡ", "kn"], ["తెలుగు", "te"], ["മലയാളം", "ml"], ["auto", "auto"]];
  const hit = names.find(([n]) => nt.includes(n));
  if (!hit) return null;
  return /\b(reply|speak|talk|answer|language|bolo|baat|in)\b|bhasha|bhashe|maatadu|parayu/.test(nt) && nt.split(" ").length <= 6 ? hit[1] : null;
};

function interpretEdit(text: string, ctx: NluContext, idx: Map<string, CatRef>, today: DateStr): Interpretation | null {
  const nt = normalize(text);
  const editCue = /\b(change|edit|correct|correction|update|modify|badlo|badal|badlo|sudhar|maaru|maari|marchu|mari|make it)\b/.test(nt);
  const neg = /^(no|nahi|nahin|illa|alla|ledu|venda|wrong|galat|actually)\b[, ]/.test(nt);
  const amts = findAmounts(text).map((a) => a.rupees);
  let from: number | null = null;
  let to: number | null = null;
  let m = /from\s*₹?\s*([\d,.]+)\s*to\s*₹?\s*([\d,.]+)/.exec(nt);
  if (m) [from, to] = [Number(m[1].replace(/,/g, "")), Number(m[2].replace(/,/g, ""))];
  else if ((m = /₹?\s*([\d,.]+)\s*(?:,|\.)?\s*not\s*₹?\s*([\d,.]+)/.exec(nt))) [to, from] = [Number(m[1].replace(/,/g, "")), Number(m[2].replace(/,/g, ""))];
  else if ((m = /₹?\s*([\d,.]+)\s*(?:nahi|nahin|alla|kaadu|illa|ledu)\s*,?\s*₹?\s*([\d,.]+)/.exec(nt))) [from, to] = [Number(m[1].replace(/,/g, "")), Number(m[2].replace(/,/g, ""))];
  else if (editCue && amts.length === 2) [from, to] = [amts[0], amts[1]];
  else if ((editCue || neg) && amts.length === 1) to = amts[0];
  if (!(editCue || neg) || to === null) return null;
  const toks = tokens(text);
  const rawW = text.match(/[\p{L}\p{M}][\p{L}\p{M}\p{N}'.-]*/gu) ?? [];
  const cat = matchCategory(rawW.map((w) => fold(normalize(w))), idx);
  const target: Target = {
    which: !cat && !findDate(text, today) ? "last" : null,
    category: cat && cat.ref.slug !== "sales" && !cat.ref.item ? cat.ref.slug : null,
    item: cat?.ref.item ? ITEM_BY_SLUG.get(cat.ref.item)?.names.en ?? null : null,
    party: null,
    date: findDate(text, today),
    amount: from,
    type: null,
  };
  if (toks.includes("that") || toks.includes("last") || toks.includes("it")) target.which = target.category || target.item ? null : "last";
  const i = emptyInterpretation("edit");
  i.edit = { target, change: { amount: to, category: null, party: null, date: null, description: null } };
  return i;
}

const UNDO = new Set(["undo", "cancel", "delete", "remove", "hatao", "hata", "hatado", "radd", "raddu", "tegedu", "teesey", "teeseyi", "mayikku", "neekku", "ಅಳಿಸು", "हटाओ", "रद्द"].map(fold));
const LAST = new Set(["last", "previous", "latest", "pichla", "pichhla", "aakhri", "akhri", "kone", "kadaisi", "kadeya", "ಕೊನೆಯ", "अंतिम", "entry", "transaction", "txn"].map(fold));

export function interpretByRules(text: string, ctx: NluContext): Interpretation {
  const nt = normalize(text);
  const det = detectLanguage(text);
  const finish = (i: Interpretation): Interpretation => ({ ...i, language: det.lang, source: "rules" });
  const yn = yesNo(text);
  if (yn) return finish(emptyInterpretation(yn));
  if (!nt) return finish(emptyInterpretation("unknown"));

  const f = tokens(text).map(fold);
  if (/^(hi|hello|hey|namaste|namaskara|namaskar|vanakkam|namaskaram|hii+|helo|good (morning|evening|afternoon)|नमस्ते|ನಮಸ್ಕಾರ|నమస్కారం|നമസ്കാരം)\b/.test(nt) && !findAmounts(text).length) return finish(emptyInterpretation("greeting"));
  if (/^(help|menu|madad|sahayata|sahaya|sahayam|\?|how to use|kaise)\b/.test(nt)) return finish(emptyInterpretation("help"));
  if (/\b(dashboard|login|web ?site|report link|pdf|excel|csv|export)\b/.test(nt) && !findAmounts(text).length) return finish(emptyInterpretation(/export|excel|csv/.test(nt) ? "export" : "dashboard"));
  if (/\b(set|change|new)\s+(my\s+)?pin\b|\bpin\s+(set|change)\b/.test(nt)) return finish(emptyInterpretation("set_pin"));

  const sl = setLang(text);
  if (sl) {
    const i = emptyInterpretation("set_language");
    i.setLanguage = sl;
    return finish(i);
  }
  const cm = /(?:add|new|create|naya|hosa|kotta|puthiya)\s+(?:a\s+)?(?:category|vibhag|vibhaga)\s*[:\-]?\s*(.+)$/i.exec(text.trim());
  if (cm) {
    const i = emptyInterpretation("add_category");
    const name = cm[1].replace(/\s+(under|in|as)\s+.*/i, "").trim().slice(0, 60);
    const sub = /\bunder\s+(.+)$/i.exec(cm[1]);
    i.addCategory = { name, kind: /income|sales/i.test(cm[1]) ? "INCOME" : /purchase|stock/i.test(cm[1]) ? "STOCK" : "OPERATING", parent: sub ? sub[1].trim() : null };
    return finish(i);
  }

  const cc = /(?:cash\s*(?:in\s*)?(?:hand|drawer|galla|count)|drawer|galla|gallaa|counted|cash\s*count|nagad)[^\d]{0,24}(\d[\d,.]*)|(\d[\d,.]*)\s*(?:cash\s*)?(?:in\s*(?:the\s*)?(?:drawer|galla)|counted|cash\s*hai|galle\s*mein)/.exec(nt);
  if (cc && !/\b(spent|paid|bought|sold|kharch|kharida|becha)\b/.test(nt)) {
    const i = emptyInterpretation("cash_count");
    i.cashCount = Number((cc[1] ?? cc[2]).replace(/,/g, ""));
    if (Number.isFinite(i.cashCount)) return finish(i);
  }
  const idx = buildCatIndex(ctx);
  // "change that to snacks", "last one should be cups": move the last entry to another category
  const rc = /^(?:please\s+)?(?:(?:change|make|set|move|put)\s+(?:the\s+)?(?:that|this|it|last(?:\s+(?:one|entry|expense|item))?|previous(?:\s+(?:one|entry))?)\s+(?:to|as|into|in|under)|(?:that|this|it|last(?:\s+(?:one|entry|expense|item))?|previous(?:\s+(?:one|entry))?)\s+(?:should\s+be|is|was))\s+(.{2,40}?)\s*[.!]?$/i.exec(text.trim());
  if (rc && !findAmounts(text).length) {
    const words = (rc[1].match(/[\p{L}\p{M}][\p{L}\p{M}\p{N}'.-]*/gu) ?? []).map((w) => fold(normalize(w)));
    const cat = matchCategory(words, idx);
    const i = emptyInterpretation("edit");
    i.edit = { target: { which: "last", category: null, item: null, party: null, date: null, amount: null, type: null }, change: { amount: null, category: cat?.ref.slug ?? rc[1].trim(), party: null, date: null, description: null } };
    return finish(i);
  }
  const edit = interpretEdit(text, ctx, idx, ctx.today);
  if (edit) return finish(edit);

  if (f.some((w) => UNDO.has(w)) && (f.some((w) => LAST.has(w)) || f.length <= 3) && findAmounts(text).length <= 1) {
    const i = emptyInterpretation("undo");
    const rawW = text.match(/[\p{L}\p{M}][\p{L}\p{M}\p{N}'.-]*/gu) ?? [];
    const cat = matchCategory(rawW.map((w) => fold(normalize(w))), idx);
    const undoItem = cat?.ref.item ? ITEM_BY_SLUG.get(cat.ref.item)?.names.en ?? null : null;
    i.undo = { target: { which: cat ? null : "last", category: undoItem ? null : cat?.ref.slug ?? null, item: undoItem, party: null, date: null, amount: findAmounts(text)[0]?.rupees ?? null, type: null } };
    return finish(i);
  }

  const q = interpretQuery(text, ctx, idx);
  // A sentence with an amount and a verb is a record even if it contains a question word.
  if (q && !(findAmounts(text).length && !/\?\s*$/.test(text) && !(q.minAmount ?? q.maxAmount))) {
    const i = emptyInterpretation("query");
    i.query = q;
    return finish(i);
  }

  // Record: split into clauses, find the date once for the whole message, then read each clause.
  const messageDate = findDate(text, ctx.today) ?? null;
  const clauses = text.split(CLAUSE_SPLIT).map((c) => c.trim()).filter(Boolean);
  const drafts: Draft[] = [];
  for (const c of clauses) {
    const d = parseClause(c, ctx, idx, messageDate, drafts[drafts.length - 1] ?? null);
    if (d) drafts.push(d);
  }
  if (!drafts.length) {
    // "milk" on its own: an item with no amount. Never guess the amount; the validator asks for it.
    const words = (text.match(/[\p{L}\p{M}][\p{L}\p{M}\p{N}'.-]*/gu) ?? []).map((w) => fold(normalize(w)));
    const cat = !findAmounts(text).length && words.length > 0 && words.length <= 3 ? matchCategory(words, idx) : null;
    const info = cat ? ctx.categories.find((c) => c.slug === cat.ref.slug) : null;
    if (!cat || !info) return finish(emptyInterpretation("unknown"));
    const r = emptyInterpretation("record");
    r.drafts = [{ ...blankDraft(), type: info.kind === "INCOME" ? "INCOME" : info.kind === "STOCK" ? "PURCHASE" : "EXPENSE", category: info.slug, description: itemOfRef(cat.ref), confidence: 0.8 }];
    return finish(r);
  }
  const i = emptyInterpretation("record");
  i.drafts = drafts;
  return finish(i);
}

export { LANGS };
export type { Lang };
