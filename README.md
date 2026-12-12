# Namma Paisa

Bookkeeping for small Indian businesses, done in WhatsApp. A shopkeeper types or says what happened, in Hindi, English, Kannada, Telugu or Malayalam (native script or Roman, mixed freely), and Namma Paisa keeps a proper double-entry ledger, answers questions about it, and shows it on a web dashboard.

> Anna, ivattu 2500 sales aaythu, 600 milk, 200 sugar, 150 petrol kharchu.
>
> Recorded, Anna! Sales ₹2,500 · Milk ₹600 · Sugar ₹200 · Petrol ₹150 · Total expenses ₹950 · Net difference ₹1,550 (an estimate, not profit)

## How it is built

```
WhatsApp ──► channels/whatsapp.ts ─┐                     (the only code that knows about Meta)
 voice  ──► voice/stt.ts           ├─► engine/conversation.ts  handleMessage(Inbound) → OutMsg[]
 photo  ──► vision/receipt.ts      ┘        │
                                            ├─ nlu/       message → Interpretation   (rules parser; Claude for messy text)
                                            ├─ engine/validate.ts   decides: record / confirm / ask   (pure, no AI)
                                            ├─ engine/ledger.ts     postings, reversal, audit         (Postgres)
                                            └─ engine/respond.ts    numbers → replies in 5 languages  (templates, no AI)
Dashboard (Next.js) reads the same ledger through the same tenant-scoped client.
```

The rules that matter:

* **The AI never writes to the books and never writes a reply.** It only turns a message into a structured `Interpretation`. A deterministic validator then decides whether it is ready, needs a yes/no, or needs a question. Every number in every reply comes from SQL/integer maths; wording comes from fixed five-language templates.
* **It asks instead of guessing.** "Paid Ramesh 3000" asks whether that is a supplier payment, an advance or a salary. A payment against nothing owed asks. An amount that does not appear in what the person typed is confirmed, never saved silently. Low confidence, future/very old dates, unusual amounts and probable duplicates are all confirmed first.
* **After the first message, everything is a tap.** Recorded replies carry Undo / Change category / Menu buttons; questions offer your own categories and known people as lists; "hi" opens a menu (today's spending, this week, this month, biggest expenses, who I owe, cash, undo, dashboard, language). Typing is only needed for a new amount or a new name. **Udhaar** has its own tap flow (Menu → Udhaar): who owes you and whom you owe, a statement per person, Got payment (full is two taps; part asks for a number), Give more, "It was UPI", and **reminders**: the list shows how long each udhaar has been open; "Send reminder" asks for the customer's number once (stored encrypted), then gives a tap-to-send `wa.me` link with the message pre-written, so you press Send from your own number (no Meta template needed). "Remind all overdue" does this for everyone 15+ days overdue who was not reminded in the last 7 days. Reminders are logged in the audit trail.
* **Half-sentences get follow-ups, not "I did not understand".** "paid 500" asks what it was for (tap one of the shop's own categories, most used first, or "Other expense"); "paid", "bought", "udhaar", "salary", "borrowed" alone ask for the amount and then what is missing; a known person's name alone opens their statement; a name with an amount and no action offers "I gave credit / Payment received / Supplier payment / I took on credit"; one unfamiliar word is taken as the thing spent on and the amount is asked. Nothing is recorded until the missing piece is answered.
* **Soft coaching that learns the person (all in WhatsApp, nothing to switch off).** After an entry that needed a question, one short "small tip, only if useful" shows how to say it in one go, using their own item, amount or name. The bot then watches what happens: if the question is no longer needed for five entries in a row, that tip is retired for good; if it is still needed, the tip returns later at widening gaps (3, 7, 14, 30 days) and then stops. "Did you know?" feature tips (bill photo, voice note, udhaar, budgets) are chosen to fit what the person does (someone who gives credit hears about udhaar first; someone who keeps buying the same thing hears about budgets), skip anything they already use, and are repeated at most once, two weeks later. The minimum gap between any two tips adapts: it doubles (up to 14 days) when tips seem ignored and halves when a tip leads to the feature being used or the question being learned. Two Undos within an hour bring a kind offer of examples (spaced 3 and 10 days apart, at most three times). A new shop is offered a 30-second, three-tap tour that records a ₹10 sample and has them undo it. What someone has seen is kept as counts and dates on their member record, never message content (see `src/lib/engine/coach.ts`).
* **Budgets and monthly repeats** (Menu → Budgets & repeats). A budget is a monthly limit for one category or for all spending, set by tapping a category and typing only the amount. You get one warning at 80% and one when it is passed, each once per month, in the reply to the entry that crossed it. A **monthly repeat** (rent, etc.) never records by itself: from its day onward the bot asks "Record it / Different amount / Skip this month" on your next message (at most once a day), so it needs no Meta template. Both are owner-only; staff entries do not trigger warnings in the staff member's chat.
* **Clear items are saved immediately**, even if another item in the same message needs an answer.
* **Corrections are reversal + replacement.** Nothing is overwritten or deleted. "No, that was 450 not 500" shows the change, asks, then writes a reversing entry and the corrected one, linked. Large or old changes also need a PIN (5 tries, then 15 minutes locked).
* **Money is integer paise.** Every confirmed transaction has balanced postings (CASH, BANK, RECEIVABLE, PAYABLE, EMPLOYEE_ADVANCE, LOAN, OWNER_EQUITY, SALES, SALES_RETURNS, PURCHASES, OPERATING_EXPENSE, SALARY, WASTAGE). Postgres enforces it: a deferred trigger rejects unbalanced entries, postings are immutable, the audit log is append-only.
* **Honest reporting.** The headline figure is "Net difference (an estimate)". It is never called profit, and reports say when data looks incomplete (for example spending but no sales).

### Accounting semantics

| You say | Recorded as | Affects results? |
|---|---|---|
| sold 2000 (cash / UPI) | Dr Cash or Bank, Cr Sales | sales |
| milk 300 | Dr Purchases, Cr Cash | spending (stock) |
| petrol 150, rent 3000 | Dr Operating expense, Cr Cash | spending |
| gave Ramesh 1500 on credit | Dr Receivable, Cr Sales | sales (money not yet in hand) |
| Ramesh paid 500 | Dr Cash, Cr Receivable | no (settlement) |
| bought stock on credit from Kumar | Dr Purchases, Cr Payable | spending |
| paid Kumar 2000 | Dr Payable, Cr Cash | no (settlement) |
| took 2000 for home | Dr Owner equity, Cr Cash | no (not an expense) |
| loan received / repaid | Cash ↔ Loan | no |
| advance to employee | Dr Employee advance, Cr Cash | no until it is salary |
| bank ↔ cash transfer | Cash ↔ Bank | no |
| spoiled stock | Dr Wastage, Cr Purchases | shown as loss, profit-neutral |

### Security

* **Tenant isolation:** every query goes through `forBusiness(id)`, a Prisma extension that forces `businessId` on reads and writes and throws `TenantViolation` on any attempt to touch another tenant's row. The raw client is used only for pre-tenant work (webhook dedupe, phone lookup, sign-in).
* **Encryption:** phone numbers and message text are AES-256-GCM encrypted at rest; lookup uses an HMAC of the number. Message text is purged after 90 days (`/api/cron/maintenance`). PINs are scrypt-hashed. PIN replies are never logged.
* **Webhook:** `x-hub-signature-256` is checked in constant time over the raw body, before parsing; with no app secret configured every request is refused. Message ids are claimed once in `WebhookEvent`, so Meta's retries cannot double-record (the ledger is also idempotent per message line). 40 messages/minute per sender.
* **Roles:** OWNER, MANAGER, ACCOUNTANT, STAFF (`engine/permissions.ts`). Staff can record and see today only; owner-money entries are owner-only; reversing someone else's entry needs manager+.
* **Not phone-only:** large/old changes need the PIN; dashboard sign-in needs a one-time WhatsApp code or link (single-use, 10 min, rate-limited; link GET shows a button so link previewers cannot burn it); sessions are re-checked against the database on every request.
* **Your data:** the owner can download everything as JSON or delete the business from Settings. Deletion cascades through the ledger via the only path the database allows and leaves a `DeletionLog` row with no business data.
* Export files neutralise spreadsheet-formula text in names and notes.

## Running it

```bash
npm install
cp .env.example .env            # fill in DATABASE_URL and AUTH_SECRET at least
npm run db:migrate              # applies prisma/migrations (includes the integrity triggers)
npm run db:seed                 # optional demo shop with a few days of entries
npm run dev
```

Without any API keys it still works: the rule-based interpreter handles all five languages for the common phrases, and replies are templates. Add `ANTHROPIC_API_KEY` for messier sentences and bill photos, `SARVAM_API_KEY` for voice notes, and the `WHATSAPP_*` values to connect a number.

**WhatsApp setup:** in Meta's developer console set the webhook to `https://<your-host>/api/whatsapp/webhook` with your verify token, and subscribe to `messages`. Schedule these (Authorization: `Bearer $CRON_SECRET`): `/api/cron/summaries?kind=DAILY` (evening), `WEEKLY`, `MONTHLY`, `UDHAAR` (weekly nudge to the owner listing overdue customers, with a Remind-all button; sent only when someone is overdue), and `/api/cron/maintenance` daily. Summaries are sent once per period even if the job runs twice.

### Tests

```bash
createdb namma_test && DATABASE_URL=postgresql://localhost/namma_test npx prisma migrate deploy
TEST_DATABASE_URL=postgresql://localhost/namma_test npm test
```

Database tests use real Postgres (the integrity triggers and tenant isolation are the point). They skip, with a notice, if no database is reachable. `npm run lint` type-checks.

## What is verified, and what is not

Verified by automated tests against a real database: the five-language rule parser on the spec's example phrases, validation and clarification rules, balanced postings for all 16 transaction types, reversal/replacement history, DB-level immutability, tenant isolation, the conversation flows (multi-item messages, questions, corrections, undo, PIN lockout, duplicate detection, voice-off, roles, onboarding), webhook signature/dedupe/parsing, sign-in link/OTP rules, cron idempotency, retention, export, account deletion. `next build` passes and the dashboard, sign-in, webhook and exports were exercised on a running server.

**Not verified against live services:** the WhatsApp Cloud API send path, Sarvam speech-to-text, and Claude (message interpretation and bill reading) were exercised only against stubs of their documented request/response shapes. Check model names (`SARVAM_STT_MODEL`, `ANTHROPIC_MODEL`) and Meta message-template rules (messages outside WhatsApp's 24-hour window need approved templates, which scheduled summaries will need) with real credentials before launch. The native-script reply templates (Hindi, Kannada, Telugu, Malayalam) were written without a native-speaker review: have one read them.

## Not built yet

Inventory tracking, multiple branches and supplier reconciliation (phase 3); approved WhatsApp template messages for out-of-window summaries; a UI for editing categories on the web (add by chat works: "add category Packaging"); charts beyond the daily bars and ranked lists.

## Items vs categories

People say **items** ("milk", "cups", "petrol"); the app decides the broad **category** ("Groceries & Ingredients", "Supplies & Stationery", "Fuel & Gas"). The item is kept as the entry's description and shown beside its category ("Milk (Groceries & Ingredients)"). Questions, edits and undo can name either: "spend on milk" filters by item, "spend on groceries" covers the whole group. An unknown word is classified into one of the business's own categories, and a correction teaches the app. Migration `20261213100000_items_and_categories` moves existing entries from old item-level categories to their groups (item names kept) and merges budgets/repeats accordingly.

## No "what is your business?" question

A new number gets a business immediately (type `other`, with the broad expense categories and Sales). After a few recorded purchases the app quietly infers the kind of shop from the items (e.g. flour, butter, eggs → bakery), saves it as a hint and adds that kind's sales lines (`inferBusinessType` in `catalog.ts`; needs ≥3 telling purchases and a clear winner, so mixed shops like tea + biscuits + cigarettes stay generic or pick the clearest). Cigarettes/bidi and biscuits are stock items under "Stock & raw materials".

## Adding people from WhatsApp

Owner-only: Menu → "Budgets, repeats, team" → **Add / manage people**. Tap **Add a person**, pick a role (Staff / Accountant / Manager, with one line on what each can do), then type `Ravi 9876543210`. The person is added at once and the owner gets a tap-to-send `wa.me` invite link (no Meta template needed); the helper only has to send "hi" once to the shop's number. Tapping a person offers **Change role** and **Remove** (removal keeps their old entries; they can be added back). The owner cannot be removed or changed, and nobody can promote themselves. Set `WHATSAPP_DISPLAY_NUMBER` (the shop-facing number, e.g. 9198xxxxxxxx) so the invite text includes a link to the bot.

## Dashboard: paper-ledger, phone-first

The dashboard is a khata book in the phone: faint ruled pages, a red margin line, pen-blue ink, a kraft cover and bookmark tabs at the thumb (Hisaab · Entries · Udhaar · Aur) with a floating **✎ Likho** button. Every screen is designed for a phone first and scales up to a centred page on larger screens.

It is interactive for everything WhatsApp can do, because it talks to the **same engine** (`runEngine` server action → `handleMessage`): the Likho page is a chat (type entries or questions in any language, tap the replies), and buttons on Entries (change category, mark UPI, undo), Udhaar (remind via WhatsApp link, got payment, I paid, new udhaar, remind all overdue, statement) and Aur (budgets, monthly repeats, team add/change/remove, language, undo last) open the same flows in a bottom sheet. Roles, PIN step-up, validation and the audit trail are the engine's, so the web can never do more than WhatsApp can. Photos of bills and voice notes remain WhatsApp-only. Web requests are rate-limited per member.

## Scheduled summaries (Vercel Cron)

`vercel.json` runs **one** job, `/api/cron/daily`, every evening at 21:00 IST (15:30 UTC). It sends whatever is due that day to each owner: the **daily** summary (only if something was recorded), the **weekly** one on Sunday, the **udhaar nudge** on Saturday (only if someone is overdue) and the **monthly** one on the 1st; then runs housekeeping. Each summary is sent at most once per period, so retries and double runs are safe. Vercel authenticates the call with `Authorization: Bearer $CRON_SECRET`, so set `CRON_SECRET` (any long random string) in the project's environment variables. One job keeps it within Vercel's free-plan cron limit. The older `/api/cron/summaries?kind=` and `/api/cron/maintenance` routes still work for manual runs. Messages only reach an owner who wrote to the bot in the last 24 hours until Meta templates are approved.

**On-demand summary:** Settings → "Summary on WhatsApp" (also under Aur → "Send me a summary on WhatsApp") sends today's, the last 7 days' or last month's summary to the signed-in person's own WhatsApp now (owner, manager, accountant; 6 per hour). If WhatsApp refuses because they have not written to the bot in 24 hours, the page says so.

## Sales or expense? Told apart, recorded first

A word and an amount is settled before anything is asked. Things a shop **sells** (veg puff, puff, samosa, vada, dosa, cake, tea, coffee, juice...) are always a **sale**, whatever kind of shop it is (`nlu/products.ts`): "veg puff 30" in a flower shop is a sale, filed under the shop's matching sales line (Snacks sales, Tea sales, or plain Sales) and kept as the item. Ingredients and supplies (milk, flour, cups, "tea powder") stay expenses. Saying "bought/paid/kharcha" turns the same words into an expense. For a word the app does not know, the model decides sale vs expense (and the category) when it is available; otherwise it is recorded as an expense. Either way the entry is **recorded straight away**; if the guess was wrong, the reply carries one tap, **"It was a sale" / "It was an expense"** (`a:flip:`), and the old entry stays in the history. Changing an entry's category between a sales line and an expense category also switches its type.

**Each shop teaches its own words and prices** (`nlu/memory.ts`, nothing extra stored): the app reads the shop's own live entries back. A word the shop has decided before (a flip, a category change counts three times an untouched entry) is filed the same way next time, before the built-in lists or the model are asked, so "puff" can be an expense in one shop and a sale in another. Every item also has a typical price (median of at least 3 earlier entries, sales and expenses kept apart); an amount six times above or below it, and at least ₹50 away, gets a single "Veg puff is usually about ₹34, but this is ₹300. Record it?" instead of landing in the books. Entries with a quantity ("10 veg puff 300") are not questioned.

**Words nobody knows are asked, not guessed.** An item with an amount that is not built in, not learned by this shop, and that the model is not sure about, gets one plain question: "I do not know 'newspaper' yet (₹30). Is it something you sell to customers, or something you buy for the shop?" with **I sell it / I buy it**. Nothing is saved until answered, and the answer counts as a correction, so the word is not asked again. After the first such question a **one-time tip** suggests sending ONE voice note naming everything the shop sells and buys ("I sell tea, veg puff. I buy milk, sugar."). That note (`nlu/teach.ts`: rules for verb-first and verb-last languages, model when available) is stored on the business (`settings.vocab`), so those items are never asked about.

**Selling bakery things teaches the app it is a bakery.** Puffs, cakes and pastries carry a shop hint (tea and coffee point to a tea shop). A shop that never said what it is becomes a bakery after two such sales, gets the bakery sales lines, and files puffs under **Bakery sales** from then on; a bakery does so from the first puff.

**It talks like a person** (`nlu/dialogue.ts`, `nlu/followup.ts`). Messages are read against what was just said: "no, 350", "350 not 300", "I meant sugar" fix the entry just made (own entry, within 10 minutes); "oops" offers undo; "again", "one more", "milk again" repeat an entry dated today; "sugar 100 same" keeps the person and way of paying of the entry before; "and yesterday?", "what about milk?", "and sales?" re-ask the question just answered with one thing changed. Big or old changes still need the PIN. **Habits are asked, never applied silently**: if an item is nearly always bought from the same supplier or paid the same non-cash way (at least 3–4 entries in 90 days), a new entry gets "Same as usual (Ramesh, upi)?"; No records the plain version. These cue words are English/Hinglish only for now.

**Speed.** The reply is sent first; logging (incoming and outgoing messages, language bookkeeping) finishes after it (`Deps.after`). The webhook claim and rate limit run together. What a shop has learned from its own history (item decisions, typical prices, habits, category averages) is cached per business for 60 seconds (`engine/context.ts`) and cleared immediately by an edit, undo or any answer to a question. Voice notes, photos and documents get an instant "🎧 Listening… / 🧾 Reading it…". Every message logs one JSON line, `{"evt":"wa_timing", ms_total, ms_member, ms_context, ms_engine, ms_send, ms_stt…}`, searchable in Vercel logs.

**Smarter daily summary** (`respond.ts` `dailyExtras`, `analytics.ts` `vsUsualDay`/`bestSeller`). After the usual numbers, up to four short lines: today's sales against this shop's own usual for the same weekday (last 8 weeks; only with 3+ comparable days and a gap of 15% and ₹100), the best seller of the day (only when two items can be compared), what customers owe in all (and how many have waited over 15 days), what the shop owes suppliers, and one existing insight. Nothing is said when the history is too thin, and it never calls the net "profit".

**Receipt-style summary picture** (`summary-image.tsx`, `engine/summary-card.ts`). Daily, weekly and monthly summaries go out as a JPEG drawn like a till receipt (Namma Paisa logo, shop name, dashed lines, barcode, torn edge), followed by the full text. Drawn with satori (`next/og`) and the bundled DejaVu Sans Mono; the picture is English/Latin only, so names in other scripts are left off it. If drawing or uploading fails, the text still goes out. About 150 ms per picture.

**Bill photos know sale from expense** (`documents.ts` `billDirection`). A photographed bill is added up as evidence: the reader's view, the bill showing the shop's own name (sale) or a known supplier (expense), what the shop has taught about each line item, and words in the caption ("sold", "bought"). The answer is always shown with a button to flip it (Yes / It was a sale or spending / No). Voice notes are transcribed and then follow exactly the same sale-or-expense logic as typed messages.

**Ask for a summary, get the receipt.** "summary", "summary this week", "aaj ka summary" reply with the same receipt-style picture (for any period, not just the evening ones), then the text. Questions about one item, category or person ("milk summary") stay text. The web dashboard shows the text only.

**Automatic udhaar reminders** (`cron.ts` `autoRemind`, off until the owner says "auto reminders on"). Needs an approved WhatsApp **utility template** (WhatsApp only lets a business start a chat with one) named in `WHATSAPP_UDHAAR_TEMPLATE`; without it the owner is told the feature is not available yet and manual reminders carry on. Suggested template body (3 variables): *"Hello {{1}}, a gentle reminder from {{2}}: {{3}} is pending. Please pay when you can. Reply STOP to stop reminders."* Rules: only customers who owe money for 15+ days, have a number the owner entered, and have not said STOP; at most once a week and 3 times in 30 days each, 20 a day per shop; the owner gets one line saying who was reminded. A customer's reply STOP ends their reminders (`Party.remindOptOut`); any other reply gets a short explanation and never signs them up as a shop (only START does). Each reminder is in the audit trail (`via: auto`). Runs from the daily cron.

**Fewer things to type after the first message.** "How much?" for an item the shop has bought or sold before offers up to three of its usual amounts as buttons (not when a quantity is known, since a total would be a guess); typing an amount still works beside them. Answers to questions carry one-tap follow-ups ("Yesterday", "This week", "This month", "Today") that re-ask the same question for another period. Part payment from a customer offers ¼, ½ and ¾ of what is owed. The cash figure carries "Matches books" (records a matching count in one tap) and "It is different" (asks for the counted amount). The PIN, new names and the first message stay typed.

**More taps (second round).** The recorded reply's middle button is now **Change…**, a list: Category, Amount (tap, then send the number), How it was paid (Cash / UPI / Card / Bank), Date (Today / Yesterday / 2 days ago), Person (from the book), and "It was a sale / spending" where it applies. Every change keeps the reversal-plus-replacement history and the PIN rules for big or old entries. A new budget offers the shop's own usual monthly figure (last 3 full months, rounded) with a little less and a little more as buttons; a new monthly repeat offers last time's amount. Anywhere the bot asks for a phone number (a customer to remind, a person to add), WhatsApp's **share contact** works as well as typing; the card is read exactly like "name number".

**Bulk fixes, cash forecast, and things noticed before you ask.** "Move all milk to supplies", "mark all milk from yesterday as UPI", "change all tea powder this month to groceries" find the entries (up to 50, your own, or anyone's for an owner or manager), say how many and the total, and change them only after one Yes; every one keeps the reversal-plus-replacement history, and anything big or old that needs the PIN is refused as a bulk and left to be changed one by one. "Will my cash last?" / "cash forecast" gives money in hand, monthly payments still to come, the pace of the last 14 days, and an estimated month end ("an estimate, not profit"); with less than a week of entries it asks for more instead of guessing. The daily summary now also points at a monthly payment that is due but not recorded, and at a cash count in the last week that came up ₹100 or more short. Cue words are English/Hinglish only.

## Language rules (same as Neravu)

The regional text follows Neravu's `docs/LOCALISATION.md`: everyday code-mixed language, not a textbook translation. Everyday English business words stay as everyday words **written in the regional script** (Payment → पेमेंट / ಪೇಮೆಂಟ್ / పేమెంట్ / പേയ്മെന്റ്; Rent → रेंट / ರೆಂಟ್ / రెంట్ / റെന്റ്; Staff → स्टाफ़ / ಸ್ಟಾಫ್ / స్టాఫ్ / സ്റ്റാഫ്; PIN, UPI and WhatsApp likewise), never formal words (भुगतान, किराया, ಪಾವತಿ, ಬಾಡಿಗೆ, చెల్లింపు, అద్దె...). Friendly "you" form, one word used the same way everywhere. Commands a person must type (`undo`, `cash 4500`, `cancel`) stay in Latin letters. Malayalam, which Neravu does not have, follows the same style. `messages.test.ts` fails if a formal word or Latin-script PIN/UPI/WhatsApp comes back. Still needed: a native speaker for each language to read the screens once.
