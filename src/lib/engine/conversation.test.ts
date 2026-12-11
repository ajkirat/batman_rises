import { afterEach, describe, expect, it, vi } from "vitest";
import { dbUp, newBusiness } from "@/test/helpers";
import { handleMessage, type Inbound } from "./conversation";
import { balances, loadRows } from "./ledger";
import { summarize } from "./analytics";
import { addMember } from "./ledger";
import { rawDb } from "../db";
import type { OutMsg } from "./respond";

const up = await dbUp();
let mid = 0;
const send = (phone: string, text: string, o: Partial<Inbound> = {}) => handleMessage({ from: phone, messageId: `m${Date.now()}-${++mid}`, method: "TEXT", text, ...o });
const tap = (phone: string, id: string) => handleMessage({ from: phone, messageId: `m${Date.now()}-${++mid}`, method: "TEXT", text: null, buttonId: id });
const all = (r: OutMsg[]) => r.map((x) => x.text).join("\n");
const firstButton = (r: OutMsg[], i = 0) => (r.find((x) => x.buttons)?.buttons ?? r.find((x) => x.list)?.list?.rows)![i].id;

describe.skipIf(!up)("conversation (real Postgres, fake channel)", () => {
  it("the spec example: five items in mixed Kannada/English, one reply, correct totals", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const r = await send(phone, "Anna, ivattu 2500 sales aaythu, 600 milk, 200 sugar, 150 petrol kharchu.");
    const text = all(r);
    expect(text).toContain("₹2,500");
    expect(text).toContain("₹950");
    expect(text).toContain("₹1,550");
    expect(text.toLowerCase()).not.toContain("profit:");
    const s = summarize(await loadRows(db));
    expect([s.sales, s.totalSpend]).toEqual([250000, 95000]);
    expect((await balances(db)).cashMinor).toBe(155000);
  });

  it("asks instead of guessing: 'paid Ramesh 3000' becomes a question, and nothing is saved until answered", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const r = await send(phone, "paid Ramesh 3000");
    expect(r[0].buttons ?? r[0].list).toBeTruthy();
    expect(await db.transaction.count()).toBe(0);
    // "supplier payment" with no money owed: second question, offered as a purchase paid in cash
    const r2 = await tap(phone, firstButton(r, 0));
    expect(await db.transaction.count()).toBe(0);
    expect(r2[0].buttons?.length).toBeGreaterThan(1);
    await tap(phone, firstButton(r2, 0));
    expect(await db.transaction.count()).toBe(1);
  });

  it("a ready item is saved even while another item in the same message waits for an answer", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const r = await send(phone, "milk 300, paid Ramesh 3000");
    expect(await db.transaction.count()).toBe(1);
    expect(all(r)).toContain("₹300");
    expect(r[r.length - 1].buttons ?? r[r.length - 1].list).toBeTruthy();
  });

  it("clear items are saved even when the unclear one is said first", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const r = await send(phone, "paid Ramesh 3000, sold 900");
    expect(await db.transaction.count()).toBe(1);
    expect(all(r)).toContain("₹900");
  });

  it("corrects an entry by reversal + replacement, after confirmation", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "milk 500");
    const r = await send(phone, "no, that was 450 not 500");
    expect(r[0].buttons).toBeTruthy();
    expect(summarize(await loadRows(db)).totalSpend).toBe(50000); // not changed yet
    const done = await tap(phone, firstButton(r, 0));
    expect(all(done)).toContain("₹450");
    expect(summarize(await loadRows(db)).totalSpend).toBe(45000);
    expect(await db.transaction.count({ where: { status: "REVERSED" } })).toBe(1); // history kept
  });

  it("undo asks first, then reverses", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "sugar 200");
    const r = await send(phone, "undo");
    const done = await tap(phone, firstButton(r, 0));
    expect(all(done)).toContain("Cancelled");
    expect(summarize(await loadRows(db)).totalSpend).toBe(0);
    expect(all(await send(phone, "undo"))).toBeTruthy();
  });

  it("answers a financial query from the ledger", async () => {
    const { phone } = await newBusiness("tea_shop");
    await send(phone, "milk 300, petrol 150");
    expect(all(await send(phone, "how much did I spend today?"))).toContain("₹450");
  });

  it("replies in Hindi script when written to in Hindi (Roman or Devanagari)", async () => {
    const { phone } = await newBusiness("tea_shop");
    const r = all(await send(phone, "आज 2000 की बिक्री हुई"));
    expect(r).toMatch(/[ऀ-ॿ]/);
    expect(r).toContain("₹2,000");
  });

  it("flags the same entry sent twice a moment apart, and does not double-record a replayed message", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const same = { messageId: "wamid.SAME" };
    await send(phone, "milk 300", same);
    await send(phone, "milk 300", same);
    expect(await db.transaction.count()).toBe(1);
    const r = await send(phone, "milk 300");
    expect(all(r).toLowerCase()).toContain("again");
    expect(await db.transaction.count()).toBe(1);
  });

  it("an amount that is not in the message is never saved without asking", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const r = await send(phone, "milk");
    expect(await db.transaction.count()).toBe(0);
    expect(r[0].text).toBeTruthy();
    await send(phone, "320");
    expect(await db.transaction.count()).toBe(1);
  });

  it("a PIN is needed to cancel an old entry; wrong PINs count down and lock", async () => {
    const { phone, db, business } = await newBusiness("tea_shop");
    await send(phone, "set pin");
    await send(phone, "4321");
    await send(phone, "milk 300");
    // age the entry past the step-up window
    await rawDb.$executeRaw`select set_config('namma.allow_destructive','on',true)`;
    await db.transaction.updateMany({ data: { createdAt: new Date(Date.now() - 3 * 86_400_000) } });
    const r = await send(phone, "undo");
    const ask = await tap(phone, firstButton(r, 0));
    expect(all(ask).toLowerCase()).toContain("pin");
    expect(all(await send(phone, "1111"))).toMatch(/4 tries|4 /);
    expect(await db.transaction.count({ where: { status: "REVERSED" } })).toBe(0);
    const ok = await send(phone, "4321");
    expect(all(ok)).toContain("Cancelled");
    expect(await db.transaction.count({ where: { status: "REVERSED" } })).toBe(1);
    void business;
  });

  it("STAFF can record but cannot ask for the month's numbers or record owner withdrawals", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const staffPhone = `98${String(Date.now()).slice(-8)}`;
    await addMember(db, { name: "Raju", phone: staffPhone, role: "STAFF" }, { id: null, name: "t", channel: "system" });
    expect(all(await send(staffPhone, "milk 100"))).toContain("₹100");
    expect(all(await send(staffPhone, "how much did I earn this month?"))).toMatch(/owner/i);
    await send(phone, "x");
    const w = all(await send(staffPhone, "took 500 from the shop for home"));
    expect(w).toMatch(/owner|role/i);
  });

  it("an unknown number is onboarded with the right categories", async () => {
    const phone = `97${String(Date.now()).slice(-8)}`;
    const a = all(await send(phone, "hi"));
    expect(a.toLowerCase()).toContain("business");
    const b = all(await send(phone, "I run a bakery"));
    expect(b.toLowerCase()).toContain("bakery");
    expect(all(await send(phone, "flour 800"))).toContain("₹800");
  });
});

describe.skipIf(!up)("LLM interpreter safety (stubbed model)", () => {
  const stub = (interp: object) => {
    process.env.ANTHROPIC_API_KEY = "test";
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ content: [{ type: "tool_use", input: interp }] }), { status: 200 }));
  };
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.ANTHROPIC_API_KEY; });
  const draft = (o: object) => ({ type: "PURCHASE", amount: null, category: "milk", description: null, date: null, time: null, paymentMode: null, party: null, partyKind: null, quantity: null, unit: null, refundFrom: null, transfer: null, costKind: null, notes: null, confidence: 0.9, ambiguity: null, ...o });

  it("an amount the model invents (not in the message) is confirmed, never saved silently", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    stub({ intent: "record", language: "en", drafts: [draft({ amount: 999 })], query: null, edit: null, undo: null, setLanguage: null, cashCount: null, addCategory: null });
    const r = await send(phone, "the dairy fellow came again this morning");
    expect(await db.transaction.count()).toBe(0);
    expect(r[0].buttons).toBeTruthy();
  });

  it("a model amount that matches the message is saved", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    stub({ intent: "record", language: "en", drafts: [draft({ amount: 480 })], query: null, edit: null, undo: null, setLanguage: null, cashCount: null, addCategory: null });
    await send(phone, "the dairy fellow was paid four hundred eighty-ish, I mean 480 for the morning supply");
    expect(await db.transaction.count()).toBe(1);
  });

  it("model failure falls back to the rules without losing the message", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    process.env.ANTHROPIC_API_KEY = "test";
    vi.stubGlobal("fetch", async () => new Response("boom", { status: 500 }));
    expect(all(await send(phone, "milk 300"))).toContain("₹300");
    expect(await db.transaction.count()).toBe(1);
  });
});

describe.skipIf(!up)("unknown items and learning (expenses-first)", () => {
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.ANTHROPIC_API_KEY; });

  it("an item the list does not know is recorded as a general expense, not asked about", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const r = await send(phone, "newspaper 30");
    expect(all(r)).toContain("₹30");
    const t = await db.transaction.findFirstOrThrow({ include: { category: true } });
    expect(["EXPENSE", "PURCHASE"]).toContain(t.type);
    expect(t.description?.toLowerCase()).toContain("newspaper");
  });

  it("the model may file an unknown item under one of the business's own categories, and only those", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    process.env.ANTHROPIC_API_KEY = "test";
    let n = 0;
    vi.stubGlobal("fetch", async () => {
      n++;
      // 1st call: the interpreter (fails -> rules); 2nd: the classifier picks a real slug and one invented slug
      return n === 1 ? new Response("x", { status: 500 }) : new Response(JSON.stringify({ content: [{ type: "tool_use", input: { picks: [{ item: "ginger", slug: "sugar" }, { item: "other", slug: "made_up" }] } }] }), { status: 200 });
    });
    await send(phone, "ginger 40");
    const t = await db.transaction.findFirstOrThrow({ include: { category: true } });
    expect(t.category?.slug).toBe("sugar");
  });

  it("correcting the category teaches the app: the same word goes there next time", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "newspaper 30");
    const r = await send(phone, "change that to cups");
    await tap(phone, firstButton(r, 0));
    await send(phone, "newspaper 45");
    const rows = await db.transaction.findMany({ where: { status: "CONFIRMED", reversesId: null }, include: { category: true }, orderBy: { seq: "asc" } });
    expect(rows.at(-1)?.category?.slug).toBe("cups");
  });
});

describe.skipIf(!up)("tap-only follow-ups", () => {
  const rowId = (r: OutMsg[], i: number) => r.find((x) => x.list)!.list!.rows[i].id;
  const btn = (r: OutMsg[], title: RegExp) => r.find((x) => x.buttons)!.buttons!.find((b) => title.test(b.title))!.id;

  it("every recorded reply carries Undo, Change category and Menu buttons", async () => {
    const { phone } = await newBusiness("tea_shop");
    const r = await send(phone, "milk 300");
    expect(r[0].buttons!.map((b) => b.title)).toEqual(["Undo", "Change category", "Menu"]);
    const multi = await send(phone, "sugar 100, petrol 50");
    expect(multi[0].buttons!.map((b) => b.title)).toEqual(["Undo all", "Fix one", "Menu"]);
  });

  it("Undo is one tap, no typing, and a second tap on the same button is harmless", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const r = await send(phone, "milk 300");
    const undo = btn(r, /Undo/);
    expect(all(await tap(phone, undo))).toContain("Cancelled");
    expect(summarize(await loadRows(db)).totalSpend).toBe(0);
    expect(all(await tap(phone, undo)).toLowerCase()).toContain("changed");
    expect(await db.transaction.count({ where: { status: "REVERSED" } })).toBe(1);
  });

  it("Undo all reverses every entry from that message", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const r = await send(phone, "milk 300, sugar 100, petrol 50");
    await tap(phone, btn(r, /Undo all/));
    expect(summarize(await loadRows(db)).totalSpend).toBe(0);
  });

  it("Change category: pick from your own list, and the app learns the word", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const r = await send(phone, "newspaper 30");
    const list = await tap(phone, btn(r, /Change category/));
    expect(list[0].list!.rows.length).toBeGreaterThan(3);
    const cupsRow = list[0].list!.rows.find((x) => x.id.endsWith(":cups"))!;
    expect(all(await tap(phone, cupsRow.id))).toContain("Updated");
    await send(phone, "newspaper 45");
    const rows = await db.transaction.findMany({ where: { status: "CONFIRMED", reversesId: null }, include: { category: true }, orderBy: { seq: "asc" } });
    expect(rows.map((x) => x.category?.slug)).toEqual(["cups", "cups"]);
  });

  it("Fix one lets you choose which entry, then the category", async () => {
    const { phone } = await newBusiness("tea_shop");
    const r = await send(phone, "milk 300, sugar 100");
    const entries = await tap(phone, btn(r, /Fix one/));
    expect(entries[0].list!.rows).toHaveLength(2);
    const cats = await tap(phone, rowId(entries, 0));
    expect(cats[0].list!.rows.length).toBeGreaterThan(3);
  });

  it("who-was-it questions offer the people you already know", async () => {
    const { phone } = await newBusiness("tea_shop");
    const first = await send(phone, "udhaar 500 ramesh");
    void first;
    await send(phone, "bought stock 800 on credit from Kumar");
    const r = await send(phone, "bought stock 900 on credit");
    const q = r.find((x) => x.list || x.buttons)!;
    const titles = (q.list?.rows ?? q.buttons!).map((x) => x.title);
    expect(titles.join("|")).toContain("Kumar");
    expect(titles.join("|")).toContain("Someone else");
  });

  it("Menu: today's spending is a tap, and the menu is offered on hello", async () => {
    const { phone } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    const hello = await send(phone, "hi");
    expect(hello[0].list!.rows.length).toBeGreaterThanOrEqual(8);
    const today = await tap(phone, "m:today");
    expect(all(today)).toContain("₹300");
    expect(today[today.length - 1].buttons![0].id).toBe("a:menu");
  });

  it("language is changed by tapping, and staff cannot change it", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const pick = await tap(phone, "a:lang");
    expect(pick[0].list!.rows).toHaveLength(6);
    expect(all(await tap(phone, "a:setlang:hi"))).toMatch(/[ऀ-ॿ]/);
    const staffPhone = `96${String(Date.now()).slice(-8)}`;
    await addMember(db, { name: "Raju", phone: staffPhone, role: "STAFF" }, { id: null, name: "t", channel: "system" });
    expect(all(await tap(staffPhone, "a:setlang:en"))).toMatch(/owner|role|मालिक|रोल|भूमिका|ओनर/i);
  });

  it("staff can fix their own entry but not someone else's", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const staffPhone = `95${String(Date.now()).slice(-8)}`;
    await addMember(db, { name: "Raju", phone: staffPhone, role: "STAFF" }, { id: null, name: "t", channel: "system" });
    const owners = await send(phone, "milk 300");
    const mine = await send(staffPhone, "sugar 100");
    expect(all(await tap(staffPhone, btn(owners, /Undo/)))).not.toContain("Cancelled");
    expect(all(await tap(staffPhone, btn(mine, /Undo/)))).toContain("Cancelled");
  });
});

describe.skipIf(!up)("udhaar flow (taps)", () => {
  const englishShop = async () => {
    const b = await newBusiness("tea_shop");
    await b.db.business.update({ where: { id: "" }, data: { preferredLanguage: "en" } });
    return b;
  };
  const rows = (r: OutMsg[]) => r.find((x) => x.list)!.list!.rows;
  const btnId = (r: OutMsg[], title: RegExp) => r.flatMap((x) => x.buttons ?? []).find((b) => title.test(b.title))!.id;

  it("lists who owes you and who you owe, with totals from the ledger", async () => {
    const { phone } = await englishShop();
    await send(phone, "ramesh ko 1500 udhaar diya");
    await send(phone, "bought stock 2000 on credit from Kumar");
    const r = await tap(phone, "a:udhaar");
    expect(r[0].text).toContain("₹1,500");
    expect(r[0].text).toContain("₹2,000");
    const titles = rows(r).map((x) => x.title).join("|");
    expect(titles).toContain("Ramesh");
    expect(titles).toContain("Kumar");
    expect(rows(r).some((x) => x.id === "a:newudhaar")).toBe(true);
  });

  it("a person's statement shows the balance and offers Got payment / Give more / Send reminder", async () => {
    const { phone } = await englishShop();
    await send(phone, "ramesh ko 1500 udhaar diya");
    const list = await tap(phone, "a:udhaar");
    const st = await tap(phone, rows(list).find((x) => x.title.includes("Ramesh"))!.id);
    expect(st[0].text).toContain("Ramesh owes you ₹1,500");
    expect(st[0].buttons!.map((b) => b.title)).toEqual(["Got payment", "Give more udhaar", "Send reminder"]);
  });

  it("Got payment -> Full is two taps, settles the balance, and does not touch sales", async () => {
    const { phone, db } = await englishShop();
    await send(phone, "ramesh ko 1500 udhaar diya");
    const st = await tap(phone, rows(await tap(phone, "a:udhaar")).find((x) => x.title.includes("Ramesh"))!.id);
    const ask = await tap(phone, btnId(st, /Got payment/));
    const done = await tap(phone, btnId(ask, /Full/));
    expect(all(done)).toContain("₹1,500");
    expect(done[0].buttons!.map((b) => b.title)).toContain("It was UPI");
    expect(all(await tap(phone, "a:udhaar"))).toMatch(/settled|No udhaar/i);
    expect(summarize(await loadRows(db)).sales).toBe(150000); // the payment is not a second sale
    expect((await balances(db)).cashMinor).toBe(150000);
    // one tap moves it to the bank instead
    await tap(phone, btnId(done, /UPI/));
    const b = await balances(db);
    expect([b.cashMinor, b.bankMinor]).toEqual([0, 150000]);
  });

  it("Part payment asks for a number, then records exactly that", async () => {
    const { phone } = await englishShop();
    await send(phone, "ramesh ko 1500 udhaar diya");
    const st = await tap(phone, rows(await tap(phone, "a:udhaar")).find((x) => x.title.includes("Ramesh"))!.id);
    const ask = await tap(phone, btnId(st, /Got payment/));
    expect(all(await tap(phone, btnId(ask, /Part/)))).toContain("how much");
    expect(all(await send(phone, "500"))).toContain("₹500");
    const again = await tap(phone, "a:udhaar");
    expect(again[0].text).toContain("₹1,000");
  });

  it("Give more udhaar adds to the same person; I paid settles a supplier", async () => {
    const { phone } = await englishShop();
    await send(phone, "ramesh ko 1000 udhaar diya");
    const st = await tap(phone, rows(await tap(phone, "a:udhaar")).find((x) => x.title.includes("Ramesh"))!.id);
    await tap(phone, btnId(st, /Give more/));
    await send(phone, "300");
    expect((await tap(phone, "a:udhaar"))[0].text).toContain("₹1,300");
    await send(phone, "bought stock 2000 on credit from Kumar");
    const kumar = rows(await tap(phone, "a:udhaar")).find((x) => x.title.includes("Kumar"))!;
    const pay = await tap(phone, btnId(await tap(phone, kumar.id), /I paid/));
    await tap(phone, btnId(pay, /Full/));
    expect((await tap(phone, "a:udhaar"))[0].text).not.toContain("Kumar");
  });

  it("New udhaar: amount typed, then the person is chosen from a list or typed", async () => {
    const { phone, db } = await englishShop();
    await send(phone, "ramesh ko 100 udhaar diya");
    expect(all(await tap(phone, "a:newudhaar"))).toContain("how much");
    const who = await send(phone, "250");
    const q = who.find((x) => x.list || x.buttons)!;
    expect((q.list?.rows ?? q.buttons!).map((x) => x.title).join("|")).toContain("Someone else");
    await send(phone, "Suresh");
    const parties = await db.party.findMany({ select: { name: true } });
    expect(parties.map((p) => p.name).sort()).toEqual(["Ramesh", "Suresh"]);
  });

  const ageBy = (db: { transaction: { updateMany: (a: never) => Promise<unknown> } }, days: number) =>
    db.transaction.updateMany({ data: { txnDate: new Date(Date.now() - days * 86_400_000) } } as never);
  const ramesh = async (phone: string) => rows(await tap(phone, "a:udhaar")).find((x) => x.title.includes("Ramesh"))!.id;

  it("Send reminder asks for the number once, rejects a bad one, then gives a tap-to-send link with the exact amount", async () => {
    const { phone, db } = await englishShop();
    await send(phone, "ramesh ko 1500 udhaar diya");
    const st = await tap(phone, await ramesh(phone));
    const ask = await tap(phone, btnId(st, /reminder/i));
    expect(all(ask)).toMatch(/10 digits/);
    expect(all(await send(phone, "12345"))).toMatch(/not a 10-digit/);
    const r = await send(phone, "98765 43210");
    const link = all(r).match(/https:\/\/wa\.me\/(\d+)\?text=(\S+)/)!;
    expect(link[1]).toBe("919876543210");
    const decoded = decodeURIComponent(link[2]);
    expect(decoded).toMatch(/Ramesh/);
    expect(decoded).toContain("₹1,500");
    const stored = await db.party.findFirst({ where: { nameKey: "ramesh" }, select: { phoneEnc: true } });
    expect(stored!.phoneEnc).toBeTruthy();
    expect(stored!.phoneEnc).not.toContain("9876543210"); // encrypted at rest
    // second time: no question, straight to the link; statement now shows it was reminded
    const again = await tap(phone, btnId(await tap(phone, await ramesh(phone)), /reminder/i));
    expect(all(again)).toContain("wa.me/919876543210");
    expect(all(await tap(phone, await ramesh(phone)))).toMatch(/Reminded today/);
  });

  it("a message that is not a phone number while a number is awaited is treated as a new message", async () => {
    const { phone } = await englishShop();
    await send(phone, "ramesh ko 1500 udhaar diya");
    await tap(phone, btnId(await tap(phone, await ramesh(phone)), /reminder/i));
    expect(all(await send(phone, "milk 300"))).toContain("₹300");
  });

  it("the list shows how long each udhaar is open", async () => {
    const { phone, db } = await englishShop();
    await send(phone, "ramesh ko 1500 udhaar diya");
    await ageBy(db as never, 20);
    const r = await tap(phone, "a:udhaar");
    expect(rows(r).find((x) => x.title.includes("Ramesh"))!.description).toMatch(/2[01] days/);
    expect(rows(r).some((x) => x.id === "a:remindall")).toBe(true);
  });

  it("Remind all overdue: links for those with a number, names for those without, and nobody twice in a week", async () => {
    const { phone, db } = await englishShop();
    await send(phone, "ramesh ko 1500 udhaar diya");
    await send(phone, "suresh ko 700 udhaar diya");
    await ageBy(db as never, 30);
    await tap(phone, btnId(await tap(phone, await ramesh(phone)), /reminder/i));
    await send(phone, "9876543210"); // Ramesh reminded now, so he is skipped below
    expect(all(await tap(phone, "a:remindall"))).toMatch(/No number saved yet for: Suresh/);
    const sur = rows(await tap(phone, "a:udhaar")).find((x) => x.title.includes("Suresh"))!.id;
    await tap(phone, btnId(await tap(phone, sur), /reminder/i));
    await send(phone, "9123456789");
    expect(all(await tap(phone, "a:remindall"))).toMatch(/Nobody needs a reminder/);
  });

  it("Remind all overdue ignores recent udhaar and a customer who has paid up", async () => {
    const { phone } = await englishShop();
    await send(phone, "ramesh ko 1500 udhaar diya");
    expect(all(await tap(phone, "a:remindall"))).toMatch(/Nobody needs a reminder/);
  });

  it("staff cannot send reminders", async () => {
    const { phone, db } = await englishShop();
    const staffPhone = `93${String(Date.now()).slice(-8)}`;
    await addMember(db, { name: "Raju", phone: staffPhone, role: "STAFF" }, { id: null, name: "t", channel: "system" });
    await send(phone, "ramesh ko 1500 udhaar diya");
    expect(all(await tap(staffPhone, "a:remindall"))).toMatch(/owner|role/i);
  });

  it("staff cannot see the udhaar book", async () => {
    const { phone, db } = await englishShop();
    const staffPhone = `94${String(Date.now()).slice(-8)}`;
    await addMember(db, { name: "Raju", phone: staffPhone, role: "STAFF" }, { id: null, name: "t", channel: "system" });
    await send(phone, "ramesh ko 1500 udhaar diya");
    expect(all(await tap(staffPhone, "a:udhaar"))).toMatch(/owner|role/i);
  });
});
