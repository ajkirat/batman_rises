// What shopkeepers actually buy, sell and pay for, in five languages, plus the business-type templates that pick the right ones.
// Aliases are space-separated, romanised and native, lower-case. Spellings vary wildly in real life, so matching also folds spelling (text.ts).
import type { CategoryKind, Lang } from "./domain";
import { fold, normalize } from "./text";

export type CatalogItem = { slug: string; kind: CategoryKind; names: Record<Lang, string>; aliases: string };
/** An item is what a person actually says ("milk", "cups", "petrol"). It belongs to one category (a broad group): milk -> Groceries, cups -> Supplies. */
export type Item = CatalogItem & { group: string };

const I = (slug: string, kind: CategoryKind, en: string, hi: string, kn: string, te: string, ml: string, aliases: string): CatalogItem => ({
  slug,
  kind,
  names: { en, hi, kn, te, ml },
  aliases,
});

const RAW: CatalogItem[] = [
  // ---- Stock and ingredients (bought to sell or to make what is sold) ----
  I("milk", "STOCK", "Milk", "दूध", "ಹಾಲು", "పాలు", "പാൽ", "milk doodh dudh haal haalu halu paal paalu palu paalinu"),
  I("sugar", "STOCK", "Sugar", "चीनी", "ಸಕ್ಕರೆ", "చక్కెర", "പഞ്ചസാര", "sugar chini cheeni sakkare sakkar chakkera panchadara pancadara panchasara panjasara shakkar"),
  I("tea_powder", "STOCK", "Tea powder", "चाय पत्ती", "ಟೀ ಪುಡಿ", "టీ పొడి", "ചായപ്പൊടി", "tea-powder teapowder chai-patti chaipatti chaha-pudi tea-pudi teepudi tea-podi teepodi chaya-podi chayapodi tea-leaves"),
  I("coffee_powder", "STOCK", "Coffee powder", "कॉफी पाउडर", "ಕಾಫಿ ಪುಡಿ", "కాఫీ పొడి", "കാപ്പിപ്പൊടി", "coffee-powder coffeepowder coffee-pudi coffee-podi kaapi-podi"),
  I("flour", "STOCK", "Flour", "आटा / मैदा", "ಹಿಟ್ಟು / ಮೈದಾ", "పిండి / మైదా", "മാവ്", "flour maida atta aata hittu pindi maavu mavu wheat gehu gehun"),
  I("butter", "STOCK", "Butter", "मक्खन", "ಬೆಣ್ಣೆ", "వెన్న", "വെണ്ണ", "butter makkhan benne venna"),
  I("oil", "STOCK", "Cooking oil", "तेल", "ಎಣ್ಣೆ", "నూనె", "എണ്ണ", "oil tel enne nune ennai"),
  I("eggs", "STOCK", "Eggs", "अंडे", "ಮೊಟ್ಟೆ", "గుడ్లు", "മുട്ട", "egg eggs ande anda motte guddu guddulu mutta"),
  I("rice_dal", "STOCK", "Rice and dal", "चावल दाल", "ಅಕ್ಕಿ ಬೇಳೆ", "బియ్యం పప్పు", "അരി പരിപ്പ്", "rice chawal akki biyyam dal daal bele pappu paruppu groceries ration"),
  I("vegetables", "STOCK", "Vegetables", "सब्ज़ी", "ತರಕಾರಿ", "కూరగాయలు", "പച്ചക്കറി", "vegetable vegetables veg sabzi sabji tarakari tharakari kooragayalu pachakkari pachakari"),
  I("fruits", "STOCK", "Fruits", "फल", "ಹಣ್ಣು", "పండ్లు", "പഴം", "fruit fruits phal hannu pandlu pazham pazhangal"),
  I("chicken", "STOCK", "Chicken", "चिकन", "ಕೋಳಿ", "చికెన్", "കോഴി", "chicken murga murgi koli kodi kozhi broiler"),
  I("mutton", "STOCK", "Mutton", "मटन", "ಮಟನ್", "మటన్", "മട്ടൻ", "mutton gosht bakra kuri mamsam"),
  I("fish", "STOCK", "Fish", "मछली", "ಮೀನು", "చేప", "മീൻ", "fish machli machhi meenu meen chepa"),
  I("flowers_jasmine", "STOCK", "Jasmine", "चमेली", "ಮಲ್ಲಿಗೆ", "మల్లె", "മുല്ല", "jasmine chameli mallige malle mulla mallipoo"),
  I("flowers_marigold", "STOCK", "Marigold", "गेंदा", "ಚೆಂಡು ಹೂವು", "బంతి", "ചെണ്ടുമല്ലി", "marigold genda chendu banthi bantipoolu chenthumalli"),
  I("flowers_rose", "STOCK", "Rose", "गुलाब", "ಗುಲಾಬಿ", "గులాబీ", "റോസ്", "rose gulab gulabi roja roses"),
  I("flowers", "STOCK", "Flowers", "फूल", "ಹೂವು", "పువ్వులు", "പൂക്കൾ", "flower flowers phool hoovu puvvulu poovu pookkal"),
  I("paan_leaves", "STOCK", "Paan leaves", "पान के पत्ते", "ವೀಳ್ಯದೆಲೆ", "తమలపాకు", "വെറ്റില", "paan-leaves paan-patta betel velyada veelyada tamalapaku vettila"),
  I("supari", "STOCK", "Supari", "सुपारी", "ಅಡಿಕೆ", "వక్క", "അടയ്ക്ക", "supari adike vakka adakka areca"),
  I("cigarettes", "STOCK", "Cigarettes and bidi", "सिगरेट / बीड़ी", "ಸಿಗರೇಟ್ / ಬೀಡಿ", "సిగరెట్ / బీడీ", "സിഗരറ്റ് / ബീഡി", "cigarette cigarettes cigar ciggarette ciggarettes sigret sigaret bidi beedi bidis"),
  I("biscuits", "STOCK", "Biscuits", "बिस्कुट", "ಬಿಸ್ಕೆಟ್", "బిస్కెట్లు", "ബിസ്കറ്റ്", "biscuit biscuits biskut biskit cookies rusk"),
  I("tobacco", "STOCK", "Tobacco products", "तंबाकू", "ತಂಬಾಕು", "పొగాకు", "പുകയില", "tobacco tambaku gutka gutkha zarda khaini cigar"),
  I("cold_drinks", "STOCK", "Cold drinks", "कोल्ड ड्रिंक", "ಕೋಲ್ಡ್ ಡ್ರಿಂಕ್ಸ್", "కూల్ డ్రింక్స్", "കോൾഡ് ഡ്രിങ്ക്സ്", "cold-drink colddrink cold-drinks cooldrink soda thums coke pepsi juice"),
  I("snacks", "STOCK", "Snacks", "नाश्ता", "ತಿಂಡಿ", "స్నాక్స్", "പലഹാരം", "snack snacks namkeen tindi palaharam nashta"),
  I("bread_stock", "STOCK", "Bread and buns", "ब्रेड", "ಬ್ರೆಡ್", "బ్రెడ్", "ബ്രെഡ്", "bread buns pav"),
  I("cups", "STOCK", "Cups and plates", "कप", "ಕಪ್", "కప్పులు", "കപ്പ്", "cup cups glass glasses plates plate disposable paper-cup"),
  I("packaging", "STOCK", "Packaging", "पैकिंग", "ಪ್ಯಾಕಿಂಗ್", "ప్యాకింగ్", "പാക്കിംഗ്", "packaging packing packing-material cover covers carry-bag box boxes"),
  I("gas", "STOCK", "Gas", "गैस", "ಗ್ಯಾಸ್", "గ్యాస్", "ഗ്യാസ്", "gas lpg cylinder cylinders silinder"),
  I("spare_parts", "STOCK", "Spare parts", "स्पेयर पार्ट्स", "ಸ್ಪೇರ್ ಪಾರ್ಟ್ಸ್", "స్పేర్ పార్ట్స్", "സ്പെയർ പാർട്സ്", "spare spares spareparts parts part pistons filter bearing tyre tyres"),
  I("lubricants", "STOCK", "Oil and lubricants", "ऑयल", "ಆಯಿಲ್", "ఆయిల్", "ഓയിൽ", "lubricant lubricants engine-oil mobil grease coolant"),
  I("tools", "OPERATING", "Tools", "औज़ार", "ಉಪಕರಣ", "పనిముట్లు", "ഉപകരണങ്ങൾ", "tools tool spanner wrench hardware"),
  I("detergent", "STOCK", "Detergent and soap", "डिटर्जेंट", "ಡಿಟರ್ಜೆಂಟ್", "డిటర్జెంట్", "ഡിറ്റർജന്റ്", "detergent soap surf chemicals bleach starch"),
  I("water_cans", "STOCK", "Water cans", "पानी के कैन", "ನೀರಿನ ಕ್ಯಾನ್", "వాటర్ క్యాన్", "വെള്ളം ക്യാൻ", "can cans jar jars bottle bottles water-can"),
  I("scrap_material", "STOCK", "Scrap bought", "कबाड़ खरीद", "ಗುಜರಿ ಖರೀದಿ", "తుక్కు కొనుగోలు", "ആക്രി വാങ്ങൽ", "scrap kabad kabadi gujari tukku aakri iron paper plastic metal"),
  I("goods", "STOCK", "Purchases", "खरीद (माल)", "ಖರೀದಿ (ಸರಕು)", "కొనుగోళ్లు (సరుకు)", "വാങ്ങൽ (സാധനം)", "goods stock saman samaan saaman maal sarku saraku sarakku sadhanam sadanam inventory"),
  I("spices", "STOCK", "Spices", "मसाले", "ಮಸಾಲೆ", "మసాలాలు", "മസാല", "spice spices masala salt mirchi haldi jeera turmeric chilli masale"),
  I("stationery", "OPERATING", "Stationery", "स्टेशनरी", "ಸ್ಟೇಷನರಿ", "స్టేషనరీ", "സ്റ്റേഷനറി", "stationery stationary pen pens paper register billbook bill-book notebook diary printer-paper marker stapler"),
  I("tissue", "OPERATING", "Tissues and napkins", "टिशू / नैपकिन", "ಟಿಶ್ಯೂ / ನ್ಯಾಪ್ಕಿನ್", "టిష్యూ / న్యాప్కిన్", "ടിഷ്യൂ / നാപ്കിൻ", "tissue tissues napkin napkins paper-napkin gloves"),
  // ---- Running costs ----
  I("petrol", "OPERATING", "Petrol and fuel", "पेट्रोल", "ಪೆಟ್ರೋಲ್", "పెట్రోల్", "പെട്രോൾ", "petrol diesel fuel petroleum"),
  I("transport", "OPERATING", "Transport", "भाड़ा / ट्रांसपोर्ट", "ಸಾಗಣೆ", "రవాణా", "ഗതാഗതം", "transport transportation freight bhada bhaada auto tempo vahan delivery loading ravana ravaana vandi"),
  I("electricity", "OPERATING", "Electricity", "बिजली", "ವಿದ್ಯುತ್", "కరెంటు", "വൈദ്യുതി", "electricity electric bijli bijlee current karent karentu curent vidyut vidyuth power eb-bill"),
  I("rent", "OPERATING", "Rent", "रेंट", "ರೆಂಟ್", "రెంట్", "റെന്റ്", "rent kiraya kiraaya bhade bhaade bade badige adde vaadaka vadaka किराया ಬಾಡಿಗೆ అద్దె വാടക"),
  I("water_bill", "OPERATING", "Water bill", "पानी का बिल", "ನೀರಿನ ಬಿಲ್", "నీటి బిల్లు", "വെള്ളക്കരം", "water-bill borewell paani-bill"),
  I("phone_internet", "OPERATING", "Phone and internet", "फोन / इंटरनेट", "ಫೋನ್ / ಇಂಟರ್ನೆಟ್", "ఫోన్ / ఇంటర్నెట్", "ഫോൺ / ഇന്റർനെറ്റ്", "phone recharge internet wifi mobile-recharge broadband"),
  I("repairs", "OPERATING", "Repairs", "मरम्मत", "ದುರಸ್ತಿ", "మరమ్మతు", "അറ്റകുറ്റപ്പണി", "repair repairs maintenance marammat durasti rippair"),
  I("labour", "OPERATING", "Labour", "मज़दूरी", "ಕೂಲಿ", "కూలి", "കൂലി", "labour labor mazdoori majduri kooli coolie helper loading-labour"),
  I("cleaning", "OPERATING", "Cleaning", "सफाई", "ಸ್ವಚ್ಛತೆ", "శుభ్రత", "ശുചീകരണം", "cleaning safai swachata sweeper broom"),
  I("licence_tax", "OPERATING", "Licence and tax", "लाइसेंस / टैक्स", "ಪರವಾನಗಿ / ತೆರಿಗೆ", "లైసెన్స్ / పన్ను", "ലൈസൻസ് / നികുതി", "licence license tax gst fssai municipality trade-licence challan fine"),
  I("other_expense", "OPERATING", "Other expenses", "अन्य खर्च", "ಇತರ ಖರ್ಚು", "ఇతర ఖర్చులు", "മറ്റ് ചെലവുകൾ", "other misc miscellaneous others"),
  // ---- Income ----
  I("sales", "INCOME", "Sales", "बिक्री", "ಮಾರಾಟ", "అమ్మకాలు", "വിൽപ്പന", "sale sales sold becha bechi bikri bikree maarata marata maraata ammakam ammakalu vilpana vittu collection gallaa galla"),
  I("tea_sales", "INCOME", "Tea sales", "चाय बिक्री", "ಚಹಾ ಮಾರಾಟ", "టీ అమ్మకాలు", "ചായ വിൽപ്പന", "tea-sales chai-sales"),
  I("coffee_sales", "INCOME", "Coffee sales", "कॉफी बिक्री", "ಕಾಫಿ ಮಾರಾಟ", "కాఫీ అమ్మకాలు", "കാപ്പി വിൽപ്പന", "coffee-sales"),
  I("snack_sales", "INCOME", "Snacks sales", "नाश्ता बिक्री", "ತಿಂಡಿ ಮಾರಾಟ", "స్నాక్స్ అమ్మకాలు", "പലഹാര വിൽപ്പന", "snacks-sales snack-sales"),
  I("flower_sales", "INCOME", "Flower sales", "फूल बिक्री", "ಹೂವಿನ ಮಾರಾಟ", "పూల అమ్మకాలు", "പൂ വിൽപ്പന", "flower-sales"),
  I("garland_sales", "INCOME", "Garland sales", "माला बिक्री", "ಹಾರ ಮಾರಾಟ", "మాలల అమ్మకాలు", "മാല വിൽപ്പന", "garland garlands mala haara hara malalu maala"),
  I("decoration_orders", "INCOME", "Decoration orders", "सजावट ऑर्डर", "ಅಲಂಕಾರ ಆರ್ಡರ್", "డెకరేషన్ ఆర్డర్లు", "അലങ്കാര ഓർഡർ", "decoration decorations decor sajawat alankara"),
  I("paan_sales", "INCOME", "Paan sales", "पान बिक्री", "ಪಾನ್ ಮಾರಾಟ", "పాన్ అమ్మకాలు", "പാൻ വിൽപ്പന", "paan-sales"),
  I("cigarette_sales", "INCOME", "Cigarette sales", "सिगरेट बिक्री", "ಸಿಗರೇಟ್ ಮಾರಾಟ", "సిగరెట్ అమ్మకాలు", "സിഗരറ്റ് വിൽപ്പന", "cigarette-sales"),
  I("cold_drink_sales", "INCOME", "Cold drinks sales", "कोल्ड ड्रिंक बिक्री", "ಕೋಲ್ಡ್ ಡ್ರಿಂಕ್ ಮಾರಾಟ", "కూల్ డ్రింక్ అమ్మకాలు", "കോൾഡ് ഡ്രിങ്ക് വിൽപ്പന", "cold-drink-sales"),
  I("bakery_sales", "INCOME", "Bakery sales", "बेकरी बिक्री", "ಬೇಕರಿ ಮಾರಾಟ", "బేకరీ అమ్మకాలు", "ബേക്കറി വിൽപ്പന", "bakery-sales bakery-items"),
  I("bread_sales", "INCOME", "Bread sales", "ब्रेड बिक्री", "ಬ್ರೆಡ್ ಮಾರಾಟ", "బ్రెడ్ అమ్మకాలు", "ബ്രെഡ് വിൽപ്പന", "bread-sales"),
  I("cake_sales", "INCOME", "Cake sales", "केक बिक्री", "ಕೇಕ್ ಮಾರಾಟ", "కేక్ అమ్మకాలు", "കേക്ക് വിൽപ്പന", "cake cakes cake-sales"),
  I("pastry_sales", "INCOME", "Pastry sales", "पेस्ट्री बिक्री", "ಪೇಸ್ಟ್ರಿ ಮಾರಾಟ", "పేస్ట్రీ అమ్మకాలు", "പേസ്ട്രി വിൽപ്പന", "pastry pastries pastry-sales"),
  I("wholesale", "INCOME", "Wholesale orders", "थोक ऑर्डर", "ಸಗಟು ಆರ್ಡರ್", "హోల్‌సేల్ ఆర్డర్లు", "മൊത്ത ഓർഡർ", "wholesale thok sagatu holesale mothavyapara bulk"),
  I("repair_charges", "INCOME", "Repair charges", "मरम्मत शुल्क", "ದುರಸ್ತಿ ಶುಲ್ಕ", "మరమ్మతు ఛార్జీలు", "അറ്റകുറ്റപ്പണി ചാർജ്", "repair-charges service-charges service"),
  I("labour_charges", "INCOME", "Labour charges", "मज़दूरी शुल्क", "ಕೂಲಿ ಶುಲ್ಕ", "కూలి ఛార్జీలు", "കൂലി ചാർജ്", "labour-charges labor-charges"),
  I("parts_sales", "INCOME", "Spare parts sales", "पार्ट्स बिक्री", "ಪಾರ್ಟ್ಸ್ ಮಾರಾಟ", "పార్ట్స్ అమ్మకాలు", "പാർട്സ് വിൽപ്പന", "parts-sales"),
  I("other_income", "INCOME", "Other income", "अन्य आय", "ಇತರ ಆದಾಯ", "ఇతర ఆదాయం", "മറ്റ് വരുമാനം", "other-income misc-income"),
];

// ---- Categories: a short list of broad groups, which is what budgets, reports and "change category" work with ----
const raw = new Map(RAW.map((i) => [i.slug, i]));
const G = (slug: string, kind: CategoryKind, en: string, hi: string, kn: string, te: string, ml: string, extraAliases = ""): CatalogItem =>
  I(slug, kind, en, hi, kn, te, ml, `${raw.get(slug)?.aliases ?? ""} ${extraAliases}`.trim());

export const GROUPS: CatalogItem[] = [
  G("groceries", "STOCK", "Groceries & Ingredients", "किराना और सामग्री", "ದಿನಸಿ ಮತ್ತು ಸಾಮಗ್ರಿ", "కిరాణా & సామగ్రి", "പലചരക്ക് & സാധനങ്ങൾ", "groceries grocery ingredients provisions"),
  G("goods", "STOCK", "Stock & raw materials", "माल और कच्चा सामान", "ಸರಕು ಮತ್ತು ಕಚ್ಚಾ ವಸ್ತು", "సరుకు & ముడి సామగ్రి", "സാധനങ്ങളും അസംസ്കൃത വസ്തുക്കളും", "raw-material raw-materials"),
  G("supplies", "OPERATING", "Supplies & Stationery", "सप्लाई और स्टेशनरी", "ಸಪ್ಲೈಸ್ ಮತ್ತು ಸ್ಟೇಷನರಿ", "సప్లైలు & స్టేషనరీ", "സപ്ലൈസ് & സ്റ്റേഷനറി", "supplies consumables office"),
  G("fuel", "OPERATING", "Fuel & Gas", "ईंधन और गैस", "ಇಂಧನ ಮತ್ತು ಗ್ಯಾಸ್", "ఇంధనం & గ్యాస్", "ഇന്ധനവും ഗ്യാസും", "fuel-gas"),
  G("transport", "OPERATING", "Transport", "भाड़ा / ट्रांसपोर्ट", "ಸಾಗಣೆ", "రవాణా", "ഗതാഗതം"),
  G("rent", "OPERATING", "Rent", "रेंट", "ರೆಂಟ್", "రెంట్", "റെന്റ്", "किराया ಬಾಡಿಗೆ అద్దె വാടക"),
  G("utilities", "OPERATING", "Utilities", "बिजली, पानी, फोन", "ವಿದ್ಯುತ್, ನೀರು, ಫೋನ್", "కరెంటు, నీరు, ఫోన్", "വൈദ്യുതി, വെള്ളം, ഫോൺ", "utilities utility bills"),
  G("repairs", "OPERATING", "Repairs & Maintenance", "मरम्मत और रखरखाव", "ದುರಸ್ತಿ ಮತ್ತು ನಿರ್ವಹಣೆ", "మరమ్మతు & నిర్వహణ", "അറ്റകുറ്റപ്പണി & പരിപാലനം"),
  G("labour", "OPERATING", "Labour", "मज़दूरी", "ಕೂಲಿ", "కూలి", "കൂലി"),
  G("licence_tax", "OPERATING", "Licences & Taxes", "लाइसेंस / टैक्स", "ಪರವಾನಗಿ / ತೆರಿಗೆ", "లైసెన్స్ / పన్ను", "ലൈസൻസ് / നികുതി"),
  G("other_expense", "OPERATING", "Other expenses", "अन्य खर्च", "ಇತರ ಖರ್ಚು", "ఇతర ఖర్చులు", "മറ്റ് ചെലവുകൾ"),
];
export const GROUP_SLUGS = new Set(GROUPS.map((g) => g.slug));

// Which category each item belongs to. This is the single place that decides "milk is Groceries, cups are Supplies".
const GROUP_OF: Record<string, string> = {
  milk: "groceries", sugar: "groceries", tea_powder: "groceries", coffee_powder: "groceries", flour: "groceries", butter: "groceries", oil: "groceries", eggs: "groceries",
  rice_dal: "groceries", vegetables: "groceries", fruits: "groceries", chicken: "groceries", mutton: "groceries", fish: "groceries", snacks: "groceries", bread_stock: "groceries", spices: "groceries",
  flowers_jasmine: "goods", flowers_marigold: "goods", flowers_rose: "goods", flowers: "goods", paan_leaves: "goods", supari: "goods", tobacco: "goods", cigarettes: "goods", biscuits: "goods", cold_drinks: "goods",
  spare_parts: "goods", lubricants: "goods", water_cans: "goods", scrap_material: "goods",
  cups: "supplies", packaging: "supplies", detergent: "supplies", cleaning: "supplies", stationery: "supplies", tissue: "supplies",
  petrol: "fuel", gas: "fuel", electricity: "utilities", water_bill: "utilities", phone_internet: "utilities", tools: "repairs",
};

export const ITEMS: Item[] = RAW.filter((i) => GROUP_OF[i.slug]).map((i) => ({ ...i, group: GROUP_OF[i.slug] }));
export const ITEM_BY_SLUG = new Map(ITEMS.map((i) => [i.slug, i]));
/** Categories: the groups, plus the income lines (tea sales, repair charges...). */
export const CATEGORIES: CatalogItem[] = [...GROUPS, ...RAW.filter((i) => i.kind === "INCOME")];
export const CATEGORY_BY_SLUG = new Map(CATEGORIES.map((c) => [c.slug, c]));

/** The name to show someone in their language. Custom categories keep the name they were given. */
export function categoryLabel(slug: string, name: string, lang: Lang): string {
  return CATEGORY_BY_SLUG.get(slug)?.names[lang] ?? ITEM_BY_SLUG.get(slug)?.names[lang] ?? name;
}

const ITEM_BY_NAME = new Map(ITEMS.map((i) => [normalize(i.names.en), i]));
/** An item as the person should see it: "Milk" shown in their language; anything we do not know is shown as they said it. */
export function itemLabel(description: string, lang: Lang): string {
  return ITEM_BY_NAME.get(normalize(description))?.names[lang] ?? description;
}

/** The category (group) for something a person said, from the built-in item list; null if unknown. */
export function groupOfWords(text: string): { group: string; item: Item } | null {
  const words = normalize(text).split(" ").map(fold);
  const keys = new Set(words);
  for (let n = 2; n <= words.length; n++) for (let i = 0; i + n <= words.length; i++) keys.add(words.slice(i, i + n).join(" "));
  for (const it of ITEMS) if (aliasesOf(it).some((a) => keys.has(foldKey(a)))) return { group: it.group, item: it };
  return null;
}

/** How many words the best-matching known item alias spans in some text (0 when none): lets "veg puff" (2) beat "veg" (1). */
export function itemMatchLen(text: string): number {
  const words = normalize(text).split(" ").map(fold);
  const keys = new Set<string>();
  for (let n = 1; n <= words.length; n++) for (let i = 0; i + n <= words.length; i++) keys.add(words.slice(i, i + n).join(" "));
  let best = 0;
  for (const it of ITEMS) for (const a of aliasesOf(it)) { const k = foldKey(a); if (keys.has(k)) best = Math.max(best, k.split(" ").length); }
  return best;
}

export type BusinessType = { key: string; names: Record<Lang, string>; aliases: string; income: string[]; expenses: string[] };
const B = (key: string, en: string, hi: string, kn: string, te: string, ml: string, aliases: string, income: string[], expenses: string[]): BusinessType => ({ key, names: { en, hi, kn, te, ml }, aliases, income, expenses });

const COMMON = ["rent", "electricity", "transport", "repairs", "phone_internet", "licence_tax", "other_expense"];

export const BUSINESS_TYPES: BusinessType[] = [
  B("tea_shop", "Tea shop", "चाय की दुकान", "ಚಹಾ ಅಂಗಡಿ", "టీ దుకాణం", "ചായക്കട", "tea chai tea-stall tea-shop chaiwala tea-stall canteen", ["tea_sales", "coffee_sales", "snack_sales", "sales"], ["milk", "tea_powder", "sugar", "gas", "cups", "snacks", "labour", ...COMMON]),
  B("flower_shop", "Flower shop", "फूल की दुकान", "ಹೂವಿನ ಅಂಗಡಿ", "పూల దుకాణం", "പൂക്കട", "flower flowers florist phool-wala hoovina", ["flower_sales", "garland_sales", "decoration_orders", "sales"], ["flowers_jasmine", "flowers_marigold", "flowers_rose", "flowers", "transport", "labour", "packaging", ...COMMON]),
  B("paan_shop", "Paan shop", "पान की दुकान", "ಪಾನ್ ಅಂಗಡಿ", "పాన్ షాప్", "പാൻ കട", "paan pan paan-shop pan-shop beeda", ["paan_sales", "cigarette_sales", "snack_sales", "cold_drink_sales", "sales"], ["tobacco", "paan_leaves", "supari", "packaging", "cold_drinks", ...COMMON]),
  B("bakery", "Bakery", "बेकरी", "ಬೇಕರಿ", "బేకరీ", "ബേക്കറി", "bakery bake cake-shop sweets", ["bakery_sales", "bread_sales", "cake_sales", "pastry_sales", "wholesale", "sales"], ["flour", "sugar", "butter", "milk", "eggs", "packaging", "gas", "labour", ...COMMON]),
  B("garage", "Garage / repair shop", "गैराज", "ಗ್ಯಾರೇಜ್", "గ్యారేజ్", "ഗാരേജ്", "garage workshop mechanic automobile auto-repair bike-repair", ["repair_charges", "labour_charges", "parts_sales", "sales"], ["spare_parts", "labour", "tools", "lubricants", ...COMMON]),
  B("kirana", "Kirana / grocery store", "किराना दुकान", "ಕಿರಾಣಿ ಅಂಗಡಿ", "కిరాణా దుకాణం", "പലചരക്ക് കട", "kirana grocery provision general-store store", ["sales", "wholesale"], ["goods", "rice_dal", "oil", "packaging", "labour", ...COMMON]),
  B("vegetable_fruit", "Vegetable and fruit seller", "सब्ज़ी फल विक्रेता", "ತರಕಾರಿ ಹಣ್ಣು ವ್ಯಾಪಾರಿ", "కూరగాయలు పండ్ల వ్యాపారి", "പച്ചക്കറി പഴക്കട", "vegetable vegetables fruit fruits sabzi-wala thela", ["sales"], ["vegetables", "fruits", "labour", "packaging", ...COMMON]),
  B("meat_shop", "Chicken and meat shop", "चिकन मटन दुकान", "ಕೋಳಿ ಮಾಂಸದ ಅಂಗಡಿ", "చికెన్ మటన్ షాప్", "ഇറച്ചിക്കട", "chicken meat mutton butcher fish-shop poultry", ["sales"], ["chicken", "mutton", "fish", "labour", "packaging", ...COMMON]),
  B("restaurant", "Restaurant / darshini", "रेस्टोरेंट / दर्शिनी", "ಹೋಟೆಲ್ / ದರ್ಶಿನಿ", "హోటల్ / దర్శిని", "ഹോട്ടൽ", "restaurant hotel darshini mess canteen eatery dhaba", ["sales", "snack_sales", "tea_sales"], ["rice_dal", "vegetables", "oil", "milk", "gas", "labour", "packaging", ...COMMON]),
  B("laundry", "Laundry", "लॉन्ड्री", "ಲಾಂಡ್ರಿ", "లాండ్రీ", "അലക്ക്", "laundry dhobi iron ironing dry-clean", ["sales"], ["detergent", "gas", "labour", "packaging", ...COMMON]),
  B("water_supplier", "Water supplier", "पानी सप्लायर", "ನೀರು ಪೂರೈಕೆ", "నీటి సరఫరా", "വെള്ള വിതരണം", "water can cans tanker supplier", ["sales"], ["water_cans", "petrol", "labour", "packaging", ...COMMON]),
  B("catering", "Catering", "कैटरिंग", "ಕ್ಯಾಟರಿಂಗ್", "క్యాటరింగ్", "കാറ്ററിംഗ്", "catering caterer cook events", ["sales", "decoration_orders"], ["rice_dal", "vegetables", "chicken", "oil", "gas", "labour", "cups", ...COMMON]),
  B("scrap_dealer", "Scrap dealer", "कबाड़ी", "ಗುಜರಿ ವ್ಯಾಪಾರಿ", "తుక్కు వ్యాపారి", "ആക്രിക്കട", "scrap kabadi kabadiwala recycling", ["sales"], ["scrap_material", "labour", "petrol", ...COMMON]),
  B("distributor", "Local distributor", "वितरक", "ವಿತರಕ", "డిస్ట్రిబ్యూటర్", "വിതരണക്കാരൻ", "distributor distribution wholesaler agency dealer", ["sales", "wholesale"], ["goods", "petrol", "labour", "packaging", ...COMMON]),
  B("other", "Other business", "अन्य व्यापार", "ಇತರ ವ್ಯಾಪಾರ", "ఇతర వ్యాపారం", "മറ്റ് ബിസിനസ്", "other shop business general", ["sales", "other_income"], ["goods", "labour", "packaging", ...COMMON]),
];
export const BUSINESS_TYPE_BY_KEY = new Map(BUSINESS_TYPES.map((b) => [b.key, b]));

/** What kind of business buys these items? Needs at least 3 telling purchases and a clear winner, otherwise stays unknown. */
export function inferBusinessType(itemSlugs: string[]): string | null {
  const common = new Set(COMMON);
  const scores = BUSINESS_TYPES.filter((b) => b.key !== "other" && b.key !== "distributor").map((b) => {
    const mine = new Set(b.expenses.filter((e) => !common.has(e) && e !== "goods"));
    return [b.key, itemSlugs.filter((x) => mine.has(x)).length, new Set(itemSlugs.filter((x) => mine.has(x))).size] as const;
  }).sort((a, b) => b[1] - a[1] || b[2] - a[2]);
  const [top, next] = scores;
  if (!top || top[1] < 3 || top[2] < 2) return null;
  if (next && next[1] >= top[1] && next[2] >= top[2]) return null;
  return top[0];
}

/** What the owner said their business is ("chai ki dukaan", "bakery") to one of our types. */
export function guessBusinessType(text: string): string | null {
  const t = normalize(text);
  let best: [string, number] | null = null;
  for (const b of BUSINESS_TYPES) {
    if (b.key === "other") continue;
    const words = [...b.aliases.split(" "), ...Object.values(b.names).map((n) => normalize(n))];
    const score = words.reduce((s, w) => s + (w && t.includes(w) ? w.length : 0), 0);
    if (score && (!best || score > best[1])) best = [b.key, score];
  }
  return best?.[0] ?? null;
}

/** Aliases for one catalog item, with native names and folded spellings included. */
export function aliasesOf(item: CatalogItem): string[] {
  const set = new Set<string>();
  for (const a of item.aliases.split(/\s+/)) if (a) set.add(a.replace(/-/g, " "));
  for (const n of Object.values(item.names)) for (const part of n.split("/")) set.add(normalize(part));
  set.add(item.slug.replace(/_/g, " "));
  return [...set];
}

/** The category rows a new business of this type starts with: the broad expense groups, and the income lines that fit this kind of business. */
export function seedCategories(typeKey: string): { slug: string; name: string; kind: CategoryKind; aliases: string[] }[] {
  const bt = BUSINESS_TYPE_BY_KEY.get(typeKey) ?? BUSINESS_TYPE_BY_KEY.get("other")!;
  const slugs = [...new Set([...GROUPS.map((g) => g.slug), ...bt.income, "other_income"])];
  return slugs.flatMap((s) => {
    const c = CATEGORY_BY_SLUG.get(s);
    return c ? [{ slug: c.slug, name: c.names.en, kind: c.kind, aliases: aliasesOf(c) }] : [];
  });
}

export const slugify = (s: string): string =>
  normalize(s)
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "custom";

export const foldKey = (s: string): string => normalize(s).split(" ").map(fold).join(" ");
