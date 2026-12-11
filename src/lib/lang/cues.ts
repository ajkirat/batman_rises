// Words that tell us what a clause means, in all five languages, romanised and native. Spelling is folded when matched (text.ts), so
// "kharch", "kharcha" and "karch" are one word. These are cues, not a dictionary: the LLM handles everything this misses.
import { fold } from "../text";
import type { PeriodName } from "../dates";

const set = (s: string): Set<string> => new Set(s.split(/\s+/).filter(Boolean).map(fold));

export const CUES = {
  sale: set("sale sales sold sell selling becha bechi beche bechna bikri bik bika vikray vikri collection maarata marata ammakam ammanu ammakalu ammesanu vilpana vittu vilpanna बिक्री बेचा बेची बिका ಮಾರಾಟ ಮಾರಿದೆ అమ్మకం అమ్మకాలు అమ్మాను വിൽപ്പന വിറ്റു income earned earning kamayi kamai kamaya कमाई ಆದಾಯ ఆదాయం വരുമാനം galla gallaa"),
  spend: set("spent spend spending expense expenses kharch kharcha kharche kharchu kharchi खर्च खर्चा ಖರ್ಚು ఖర్చు chilavu chilavaayi chilavayi chelavu ചെലവ് ചിലവ് gaye gayi lage laga"),
  gave: set("paid pay paying gave give given diya diye dia di dediya kotte kottenu kottevu kodu ichanu ichchanu ichchaanu ichchi kodutthu koduthu kodutu bheja दिया दिए दी ಕೊಟ್ಟೆ ಕೊಟ್ಟೆವು ఇచ్చాను ఇచ్చా കൊടുത്തു"),
  buy: set("bought buy buying purchase purchased purchasing kharida kharide kharidi khareeda liya liye lia le tagonde tagondu tagondevu tagonda tagondidde konnanu konnamu konna konnaanu koni vangi vaangi vaangiyathu vangiyathu khareedi खरीदा खरीदी लिया लिए ಖರೀದಿ ತಗೊಂಡೆ ತಗೊಂಡೆವು ತೆಗೆದುಕೊಂಡೆ కొన్నాను కొన్నా కొన్నాం വാങ്ങി വാങ്ങിച്ചു"),
  received: set("received receive got mila mili mile aaya aayi aaye vasool wasool vachindi vachayi vachchindi vachchayi bandide bandithu bantu kitti kittiyi labhichu मिला मिली आया आए ಬಂದಿದೆ ಬಂತು వచ్చింది వచ్చాయి കിട്ടി ലഭിച്ചു"),
  advance: set("advance adv peshgi agrim अग्रिम पेशगी ಅಡ್ವಾನ್ಸ್ అడ్వాన్స్ അഡ്വാൻസ്"),
  salary: set("salary salaries wages wage tankhwah tankhwa tankha vetan pagar pagaar jeeta jeetha jeetham jitham sambala sambalam shambalam तनख्वाह वेतन पगार ಸಂಬಳ జీతం ശമ്പളം"),
  credit: set("udhaar udhar udhari uddhar udri baki baaki baqi bakaya credit kadam kadan appu उधार उधारी बाकी ಉದ್ರಿ అప్పు കടം"),
  loan: set("loan karz karja karza emi kist installment लोन कर्ज सावकार"),
  repaid: set("repaid repay repayment chukaya chukai chukaye returned-loan"),
  withdraw: set("withdrew withdraw withdrawal withdrawn nikala nikale nikali निकाला निकाले drawings took take"),
  ownerWords: set("personal home house ghar gharke ghar-ke family myself own owner mane maneg mane-ge ಮನೆ ಮನೆಗೆ घर घरके personal-use"),
  invest: set("invested invest investment capital daala dala dalaa put-in brought-in"),
  deposit: set("deposited deposit jama jamaa transferred transfer"),
  waste: set("waste wastage wasted spoiled spoilt rotten expired kharab kharaab phenka phek fek nasht nashtam chedipoyindi chedi kettu keduvu kettupoyi haalaytu खराब फेंका ಹಾಳಾಯ್ತು పాడైంది കേടായി"),
  refund: set("refund refunded wapas vapas wapsi waapas return returned वापस रिफंड ರಿಫಂಡ್ రీఫండ్ റീഫണ്ട്"),
  cashWord: set("cash nagad nagdi galla gallaa drawer till"),
  bankWord: set("bank account acct atm"),
  upi: set("upi gpay googlepay phonepe paytm bhim qr scan online"),
  card: set("card debit credit-card swipe pos"),
  cheque: set("cheque check neft imps rtgs"),
  customer: set("customer customers grahak customer-ge"),
  supplier: set("supplier suppliers vendor wholesaler"),
  employee: set("employee employees staff worker workers helper naukar karmachari"),
  all: set("all every sab sabhi"),
};

export const cueIn = (cue: keyof typeof CUES, folded: string[]): boolean => folded.some((w) => CUES[cue].has(w));

const YES = ["yes", "y", "yeah", "yep", "yup", "ok", "okay", "sure", "confirm", "confirmed", "correct", "right", "done", "haan", "han", "ha", "haa", "ji", "haanji", "haan ji", "theek", "thik", "sahi", "houdu", "hoo", "avunu", "avnu", "sari", "sheri", "athe", "aam", "ಹೌದು", "ಸರಿ", "అవును", "సరే", "हाँ", "हां", "ठीक", "सही", "അതെ", "ശരി", "✅", "👍"];
const NO = ["no", "n", "nope", "nahi", "nahin", "na", "mat", "cancel", "stop", "wrong", "nako", "beda", "illa", "vaddu", "ledu", "venda", "alla", "ಇಲ್ಲ", "ಬೇಡ", "వద్దు", "లేదు", "नहीं", "नही", "ना", "വേണ്ട", "അല്ല", "❌", "👎"];
const strip = (s: string) => s.toLowerCase().replace(/[.!,?]/g, " ").replace(/\s+/g, " ").trim();
export function yesNo(text: string): "yes" | "no" | null {
  const t = strip(text);
  if (!t) return null;
  if (YES.includes(t)) return "yes";
  if (NO.includes(t)) return "no";
  return null;
}

/** Phrases for time periods in all five languages. Longer phrases first so "last month" wins over "month". */
export const PERIOD_PHRASES: [PeriodName, string[]][] = [
  ["last_month", ["last month", "previous month", "pichla month", "pichle mahine", "pichhle mahine", "pichle maheene", "hindina tingalu", "hindina tinglu", "gata nela", "kazhinja maasam", "kazhinja masam", "पिछले महीने", "ಕಳೆದ ತಿಂಗಳು", "ಹಿಂದಿನ ತಿಂಗಳು", "గత నెల", "കഴിഞ്ഞ മാസം"]],
  ["last_week", ["last week", "previous week", "pichle hafte", "pichhle hafte", "hindina vaara", "gata vaaram", "gata varam", "kazhinja aazhcha", "पिछले हफ्ते", "ಕಳೆದ ವಾರ", "గత వారం", "കഴിഞ്ഞ ആഴ്ച"]],
  ["this_month", ["this month", "ee month", "e month", "is month", "is mahine", "iss mahine", "is maheene", "ee tingalu", "ee thingalu", "ee nela", "ee masam", "ee maasam", "इस महीने", "ಈ ತಿಂಗಳು", "ఈ నెల", "ഈ മാസം", "monthly"]],
  ["this_week", ["this week", "ee week", "is week", "is hafte", "iss hafte", "ee vaara", "ee vaaram", "ee varam", "ee aazhcha", "इस हफ्ते", "ಈ ವಾರ", "ఈ వారం", "ഈ ആഴ്ച", "weekly"]],
  ["last_7_days", ["last 7 days", "past week", "last seven days", "pichle 7 din", "pichhle 7 din"]],
  ["last_30_days", ["last 30 days", "past month", "pichle 30 din"]],
  ["this_year", ["this year", "is saal", "iss saal", "ee varsha", "ee savatsara", "ee samvatsaram", "ee varsham", "इस साल"]],
  ["yesterday", ["yesterday", "kal", "ninne", "nenne", "ninna", "innale", "कल", "ನಿನ್ನೆ", "నిన్న", "ഇന്നലെ"]],
  ["today", ["today", "aaj", "ivattu", "ivatu", "indu", "ivala", "ivvala", "ee roju", "innu", "आज", "ಇವತ್ತು", "ಇಂದು", "ఇవాళ", "ఈరోజు", "ఈ రోజు", "ഇന്ന്", "now"]],
];

export function findPeriod(text: string): PeriodName | null {
  const t = ` ${text.toLowerCase().replace(/[^\p{L}\p{M}\p{N} ]+/gu, " ").replace(/\s+/g, " ")} `;
  for (const [name, phrases] of PERIOD_PHRASES) if (phrases.some((p) => t.includes(` ${p} `))) return name;
  return null;
}
