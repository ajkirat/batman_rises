import { itemMatchLen } from "../catalog";
import { fold, normalize } from "../text";
import type { Draft, Interpretation } from "./schema";

// Things a shop SELLS rather than buys. Said on their own ("veg puff 30") they are always a sale, whatever kind of shop this is: a flower shop
// that sells a veg puff still sold it. Ingredients and supplies (milk, flour, cups) are not here: they are expenses.
// `income` is the sales lines to prefer, best first ("a|b"); `shop` is the kind of shop that sells it, used to learn what a shop is.
type Product = { name: string; income: string; aliases: string; shop?: string };
const P = (name: string, income: string, aliases: string, shop?: string): Product => ({ name, income, aliases, shop });

export const PRODUCTS: Product[] = [
  P("Veg puff", "bakery_sales|snack_sales", "veg puff|vegetable puff|veg puffs|veg-puff", "bakery"),
  P("Egg puff", "bakery_sales|snack_sales", "egg puff|egg puffs", "bakery"),
  P("Chicken puff", "bakery_sales|snack_sales", "chicken puff|chicken puffs", "bakery"),
  P("Paneer puff", "bakery_sales|snack_sales", "paneer puff|paneer puffs", "bakery"),
  P("Puff", "bakery_sales|snack_sales", "puff|puffs|पफ|ಪಫ್|పఫ్|പഫ്സ്", "bakery"),
  P("Samosa", "snack_sales", "samosa|samosas|samose|समोसा|ಸಮೋಸ|సమోసా|സമോസ"),
  P("Vada", "snack_sales", "vada|vade|vadai|wada|medu vada|वड़ा|ವಡೆ|వడ|വട"),
  P("Bonda", "snack_sales", "bonda|bondas|bonde|బోండా|ಬೋಂಡಾ"),
  P("Bajji / Pakoda", "snack_sales", "bajji|bhajji|bajjis|pakoda|pakora|pakoras|pakode|पकोड़ा|ಬಜ್ಜಿ|బజ్జీ"),
  P("Sandwich", "snack_sales", "sandwich|sandwiches|सैंडविच"),
  P("Burger", "snack_sales", "burger|burgers|बर्गर"),
  P("Idli", "snack_sales", "idli|idlis|idly|इडली|ಇಡ್ಲಿ|ఇడ్లీ|ഇഡ്ഡലി"),
  P("Dosa", "snack_sales", "dosa|dosas|dose|dosai|डोसा|ದೋಸೆ|దోశ|ദോശ"),
  P("Pav bhaji", "snack_sales", "pav bhaji|pavbhaji"),
  P("Pani puri", "snack_sales", "pani puri|panipuri|golgappa|gol gappa|पानी पूरी"),
  P("Cutlet", "snack_sales", "cutlet|cutlets|कटलेट"),
  P("Momos", "snack_sales", "momo|momos|मोमो"),
  P("Roll", "snack_sales", "kathi roll|egg roll|chicken roll|veg roll"),
  P("Cake", "cake_sales", "cake|cakes|केक|ಕೇಕ್|కేక్|കേക്ക്", "bakery"),
  P("Pastry", "pastry_sales", "pastry|pastries|पेस्ट्री|ಪೇಸ್ಟ್ರಿ|పేస్ట్రీ|പേസ്ട്രി", "bakery"),
  P("Tea", "tea_sales", "tea|chai|chaya|chaha|चाय|ಚಹಾ|ಟೀ|టీ|ചായ", "tea_shop"),
  P("Coffee", "coffee_sales", "coffee|kaapi|kapi|कॉफी|ಕಾಫಿ|కాఫీ|കാപ്പി", "tea_shop"),
  P("Juice", "sales", "juice|lassi|milkshake|lime soda|soda|जूस|लस्सी|ಜ್ಯೂಸ್|జ్యూస్|ജ്യൂസ്"),
  P("Ice cream", "sales", "ice cream|icecream|आइसक्रीम"),
];

const INDEX = PRODUCTS.flatMap((p) => p.aliases.split("|").map((a) => ({ p, key: normalize(a).split(" ").map(fold).join(" "), n: normalize(a).split(" ").length })));

/** The sales line this shop has for a product: its first preferred line the shop keeps, else plain Sales. */
export function incomeFor(p: Product, have: Set<string>): string {
  return p.income.split("|").find((x) => have.has(x)) ?? "sales";
}

/** A shop of unknown type that keeps selling things only one kind of shop sells (puffs, cakes: bakery; tea, coffee: tea shop) is that kind of shop. */
export function inferFromSales(descriptions: string[]): string | null {
  const score = new Map<string, number>();
  for (const d of descriptions) { const s = productOf(d)?.shop; if (s) score.set(s, (score.get(s) ?? 0) + 1); }
  const [top, next] = [...score.entries()].sort((a, b) => b[1] - a[1]);
  return top && top[1] >= 2 && (!next || next[1] < top[1]) ? top[0] : null;
}

/** The sellable thing named in some words, preferring the longest match ("veg puff" over "puff"). Null when the words name an ingredient ("tea powder"). */
export function productOf(text: string): Product | null {
  const words = normalize(text).split(" ").map(fold).filter(Boolean);
  if (!words.length || words.length > 6) return null;
  const keys = new Set<string>();
  for (let n = 1; n <= words.length; n++) for (let i = 0; i + n <= words.length; i++) keys.add(words.slice(i, i + n).join(" "));
  let best: { p: Product; n: number } | null = null;
  for (const e of INDEX) if (keys.has(e.key) && (!best || e.n > best.n)) best = { p: e.p, n: e.n };
  // a known stock or supply item that spans as many words ("tea powder" vs "tea") is bought, not sold
  return best && itemMatchLen(text) < best.n ? best.p : null;
}

// Saying they bought or paid for it turns the same words into an expense: "bought tea for the office 200"
const BUY = /\b(bought|buy|buying|purchase|purchased|paid|pay|spent|spend|kharcha|kharch|kharida|kharidi|kharid|order|ordered|expense|expenses)\b|खरीद|खर्च|ಖರೀದಿ|ಖರ್ಚು|కొన్న|ఖర్చు|വാങ്ങി|ചെലവ്/iu;

/** Entries that are only a product and an amount are sales, recorded at once; the person can flip one with a tap if it was not. */
export function applyProducts(i: Interpretation, text: string, cats: { slug: string }[]): Interpretation {
  if (i.intent !== "record" || BUY.test(text)) return i;
  const have = new Set(cats.map((c) => c.slug));
  let changed = false;
  const drafts = i.drafts.map((d): Draft => {
    if (d.party || (d.type !== null && d.type !== "EXPENSE" && d.type !== "PURCHASE" && d.type !== "INCOME")) return d;
    const whole = i.drafts.length === 1 ? productOf(text.replace(/[\d,.₹]+/g, " ")) : null;
    const prod = whole ?? (d.description ? productOf(d.description) : null);
    if (!prod) return d;
    changed = true;
    return { ...d, type: "INCOME", category: incomeFor(prod, have), description: prod.name, ambiguity: null, confidence: Math.max(d.confidence, 0.85) };
  });
  return changed ? { ...i, drafts } : i;
}
