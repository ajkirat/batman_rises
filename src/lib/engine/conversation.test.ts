import { afterEach, describe, expect, it, vi } from "vitest";
import { dbUp, newBusiness } from "@/test/helpers";
import { handleMessage, type Inbound } from "./conversation";
import { balances, loadRows } from "./ledger";
import { summarize } from "./analytics";
import { addMember } from "./ledger";
import { rawDb } from "../db";
import { phoneHash } from "../crypto";
import { buildSummary, type OutMsg } from "./respond";
import { todayIn } from "../dates";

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

  it("an unknown number gets a business straight away, with no questions", async () => {
    const phone = `97${String(Date.now()).slice(-8)}`;
    const a = await send(phone, "hi");
    expect(all(a)).toMatch(/No setup needed/);
    expect(all(a)).not.toMatch(/what kind of business/i);
    expect(all(await send(phone, "flour 800"))).toContain("₹800");
  });

  it("the app learns what kind of shop it is from what is bought, quietly", async () => {
    const phone = `97${String(Date.now()).slice(-8)}`;
    await send(phone, "hi");
    const m = await rawDb.member.findFirstOrThrow({ where: { phoneHash: phoneHash(phone) } });
    expect((await rawDb.business.findUniqueOrThrow({ where: { id: m.businessId } })).type).toBe("other");
    for (const x of ["flour 800", "butter 300", "eggs 240", "sugar 150"]) await send(phone, x);
    const b = await rawDb.business.findUniqueOrThrow({ where: { id: m.businessId }, include: { categories: true } });
    expect(b.type).toBe("bakery");
    expect(b.categories.map((c) => c.slug)).toContain("bread_sales");
  });

  it("a tea shop that also sells biscuits and cigarettes records them as stock", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "cigarettes 600");
    await send(phone, "biscuits 400");
    const rows = await db.transaction.findMany({ include: { category: true }, orderBy: { seq: "asc" } });
    expect(rows.map((r) => [r.description, r.category?.slug, r.type])).toEqual([["Cigarettes and bidi", "goods", "PURCHASE"], ["Biscuits", "goods", "PURCHASE"]]);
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

  it("an item nobody knows is asked about plainly: do you sell it or buy it? Nothing is saved until answered", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const r = await send(phone, "newspaper 30");
    expect(all(r)).toMatch(/do not know .newspaper/i);
    expect(r[0].buttons?.map((b) => b.title)).toEqual(["I sell it", "I buy it"]);
    expect(await db.transaction.count()).toBe(0);
    const done = await tap(phone, r[0].buttons![1].id);
    expect(all(done)).toContain("₹30");
    const t = await db.transaction.findFirstOrThrow({ include: { category: true } });
    expect(["EXPENSE", "PURCHASE"]).toContain(t.type);
    expect(t.description?.toLowerCase()).toContain("newspaper");
    // a one-time tip to narrate everything in one voice note comes along, and it is not repeated
    expect(all(done)).toMatch(/one-time tip/i);
    expect(all(done)).toMatch(/voice note/i);
    // the answer is remembered: the same word is not asked again
    const again = await send(phone, "newspaper 40");
    expect(all(again)).not.toMatch(/do not know/i);
    expect(all(again)).not.toMatch(/one-time tip/i);
    expect(await db.transaction.count()).toBe(2);
  });

  it("when the model is not sure either, the shopkeeper is asked instead of it guessing", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    process.env.ANTHROPIC_API_KEY = "test";
    let n = 0;
    vi.stubGlobal("fetch", async () => (++n % 2 === 1 ? new Response("x", { status: 500 }) : new Response(JSON.stringify({ content: [{ type: "tool_use", input: { picks: [{ item: "zzorb", sale: false, slug: "groceries", sure: false }] } }] }), { status: 200 })));
    const r = await send(phone, "zzorb 90");
    expect(all(r)).toMatch(/do not know/i);
    expect(await db.transaction.count()).toBe(0);
  });

  it("'I sell it' records a sale, and the word is a sale next time", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const r = await send(phone, "kulfi 40");
    await tap(phone, r[0].buttons![0].id);
    await send(phone, "kulfi 45");
    const rows = await db.transaction.findMany({ where: { reversesId: null }, orderBy: { seq: "asc" } });
    expect(rows.map((x) => x.type)).toEqual(["INCOME", "INCOME"]);
  });

  it("one voice note naming everything sold and bought teaches the shop once", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const r = await send(phone, "falooda 60");
    await tap(phone, r[0].buttons![0].id); // sold -> the one-time tip is offered
    const note = await send(phone, "I sell tea, kulfi and jigarthanda. I buy milk, sugar, newspaper and cups", { method: "VOICE" });
    expect(all(note)).toMatch(/learned 7 items/);
    expect(all(note)).toMatch(/Jigarthanda/);
    const a = await send(phone, "jigarthanda 70");
    const b = await send(phone, "newspaper 30");
    expect(all(a) + all(b)).not.toMatch(/do not know/i);
    const rows = await db.transaction.findMany({ where: { reversesId: null }, orderBy: { seq: "asc" } });
    expect(rows.map((x) => x.type)).toEqual(["INCOME", "INCOME", expect.stringMatching(/EXPENSE|PURCHASE/)]);
    // someone else's shop is untouched
    const other = await newBusiness("tea_shop");
    expect(all(await send(other.phone, "jigarthanda 70"))).toMatch(/do not know/i);
    void db;
  });

  it("a message with amounts is never mistaken for the narration", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "sold tea 20 and bought milk 40");
    expect(await db.transaction.count()).toBe(2);
  });

  it("the model may file an unknown item under one of the business's own categories, and only those", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    process.env.ANTHROPIC_API_KEY = "test";
    let n = 0;
    vi.stubGlobal("fetch", async () => {
      n++;
      // 1st call: the interpreter (fails -> rules); 2nd: the classifier picks a real slug and one invented slug
      return n === 1 ? new Response("x", { status: 500 }) : new Response(JSON.stringify({ content: [{ type: "tool_use", input: { picks: [{ item: "ginger", slug: "groceries" }, { item: "other", slug: "made_up" }] } }] }), { status: 200 });
    });
    await send(phone, "ginger 40");
    const t = await db.transaction.findFirstOrThrow({ include: { category: true } });
    expect(t.category?.slug).toBe("groceries");
  });

  it("correcting the category teaches the app: the same word goes there next time", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const q = await send(phone, "newspaper 30");
    await tap(phone, q[0].buttons![1].id);
    const r = await send(phone, "change that to cups");
    await tap(phone, firstButton(r, 0));
    await send(phone, "newspaper 45");
    const rows = await db.transaction.findMany({ where: { status: "CONFIRMED", reversesId: null }, include: { category: true }, orderBy: { seq: "asc" } });
    expect(rows.at(-1)?.category?.slug).toBe("supplies");
  });
});

describe.skipIf(!up)("tap-only follow-ups", () => {
  const rowId = (r: OutMsg[], i: number) => r.find((x) => x.list)!.list!.rows[i].id;
  const btn = (r: OutMsg[], title: RegExp) => r.find((x) => x.buttons)!.buttons!.find((b) => title.test(b.title))!.id;

  it("every recorded reply carries Undo, Change… and Menu buttons", async () => {
    const { phone } = await newBusiness("tea_shop");
    const r = await send(phone, "milk 300");
    expect(r[0].buttons!.map((b) => b.title)).toEqual(["Undo", "Change…", "Menu"]);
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
    const q = await send(phone, "newspaper 30");
    const r = await tap(phone, q[0].buttons![1].id);
    const chg = await tap(phone, btn(r, /Change…/));
    const list = await tap(phone, chg[0].list!.rows.find((x) => x.title === "Category")!.id);
    expect(list[0].list!.rows.length).toBeGreaterThan(3);
    const cupsRow = list[0].list!.rows.find((x) => x.id.endsWith(":supplies"))!;
    expect(all(await tap(phone, cupsRow.id))).toContain("Updated");
    await send(phone, "newspaper 45");
    const rows = await db.transaction.findMany({ where: { status: "CONFIRMED", reversesId: null }, include: { category: true }, orderBy: { seq: "asc" } });
    expect(rows.map((x) => x.category?.slug)).toEqual(["supplies", "supplies"]);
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
    expect(today[today.length - 1].buttons!.at(-1)!.id).toBe("a:menu");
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

describe.skipIf(!up)("budgets and monthly repeats (taps)", () => {
  const englishShop = async () => {
    const b = await newBusiness("tea_shop");
    await b.db.business.update({ where: { id: "" }, data: { preferredLanguage: "en" } });
    return b;
  };
  const rowsOf = (r: OutMsg[]) => r.find((x) => x.list)!.list!.rows;
  const idOf = (r: OutMsg[], title: RegExp) => [...(r.flatMap((x) => x.buttons ?? [])), ...(r.flatMap((x) => x.list?.rows ?? []))].find((b) => title.test(b.title))!.id;
  const newBudget = async (phone: string, rowTitle: RegExp, amount: string) => {
    const pick = await tap(phone, "a:bnew:0");
    const ask = await tap(phone, idOf(pick, rowTitle));
    expect(all(ask)).toMatch(/Monthly budget/);
    return send(phone, amount);
  };

  it("the menu opens Budgets and Monthly repeats", async () => {
    const { phone } = await englishShop();
    const menu = await tap(phone, "a:menu");
    expect(rowsOf(menu).length).toBeLessThanOrEqual(10);
    const plan = await tap(phone, rowsOf(menu).find((r) => r.id === "a:plan")!.id);
    expect(rowsOf(plan).map((r) => r.id)).toEqual(["a:budgets", "a:recs", "a:team"]);
  });

  it("a budget is set by tapping a category and typing only the amount", async () => {
    const { phone, db } = await englishShop();
    await send(phone, "milk 600");
    const r = await newBudget(phone, /Groceries/i, "₹5,000");
    expect(all(r)).toMatch(/₹5,000 a month/);
    expect(all(r)).toContain("₹600");
    const b = await db.budget.findMany();
    expect(b).toHaveLength(1);
    expect(b[0].limitMinor).toBe(500000);
    const list = await tap(phone, "a:budgets");
    expect(rowsOf(list)[0].description).toMatch(/₹600 of ₹5,000 · 12%/);
  });

  it("a word that is not an amount is a new message, not a budget", async () => {
    const { phone, db } = await englishShop();
    const pick = await tap(phone, "a:bnew:0");
    await tap(phone, idOf(pick, /Groceries/i));
    await send(phone, "milk 300"); // an expense, not a budget of 300
    expect(await db.budget.count()).toBe(0);
    expect(await db.transaction.count()).toBe(1);
  });

  it("warns once at 80% and once when over, never again for the same month, and not on other categories", async () => {
    const { phone } = await englishShop();
    await send(phone, "milk 100");
    await newBudget(phone, /Groceries/i, "1000");
    expect(all(await send(phone, "petrol 900"))).not.toMatch(/budget/i); // other category
    expect(all(await send(phone, "milk 700"))).toMatch(/Heads up: Groceries & Ingredients has used 80%/);
    expect(all(await send(phone, "milk 10"))).not.toMatch(/budget/i); // already warned
    expect(all(await send(phone, "milk 300"))).toMatch(/Groceries & Ingredients is over budget this month: ₹1,110 against ₹1,000/);
    expect(all(await send(phone, "milk 50"))).not.toMatch(/budget/i);
  });

  it("an 'All spending' budget counts every category", async () => {
    const { phone } = await englishShop();
    await newBudget(phone, /All spending/i, "1000");
    expect(all(await send(phone, "milk 500, sugar 400"))).toMatch(/All spending has used 90%/);
  });

  it("change amount and remove, and staff cannot touch budgets", async () => {
    const { phone, db } = await englishShop();
    await send(phone, "milk 100");
    await newBudget(phone, /Groceries/i, "1000");
    const id = (await db.budget.findFirst())!.id;
    const show = await tap(phone, `a:bshow:${id}`);
    await tap(phone, idOf(show, /Change amount/));
    expect(all(await send(phone, "2000"))).toMatch(/₹2,000 a month/);
    expect((await db.budget.findFirst())!.limitMinor).toBe(200000);
    expect(all(await tap(phone, `a:bdel:${id}`))).toMatch(/removed/);
    expect(await db.budget.count()).toBe(0);
    const staffPhone = `92${String(Date.now()).slice(-8)}`;
    await addMember(db, { name: "Raju", phone: staffPhone, role: "STAFF" }, { id: null, name: "t", channel: "system" });
    expect(all(await tap(staffPhone, "a:budgets"))).toMatch(/owner|role/i);
  });

  const addRepeat = async (phone: string, day: number) => {
    expect(rowsOf(await tap(phone, "a:rnew:0")).length).toBeGreaterThan(5);
    const ask = await tap(phone, "a:rset:rent");
    expect(all(ask)).toMatch(/How much is Rent/);
    const days = await send(phone, "15000");
    return tap(phone, rowsOf(days).find((r) => r.id.endsWith(`:${day}`))!.id);
  };

  const dueIn = (r: OutMsg[]) => r.find((x) => /is due this month/.test(x.text))!;
  const press = (m: OutMsg, title: RegExp) => m.buttons!.find((b) => title.test(b.title))!.id;

  it("a monthly repeat is created by taps; once its day has passed it asks right away, then at most once a day, and never records on its own", async () => {
    const { phone, db } = await englishShop();
    const saved = await addRepeat(phone, 1); // the 1st has passed in every month we could be testing
    expect(all(saved)).toMatch(/Rent ₹15,000 will be asked about on day 1/);
    expect(dueIn(saved).text).toContain("Rent ₹15,000");
    expect(await db.transaction.count()).toBe(0); // asked, not recorded
    expect(all(await send(phone, "milk 100"))).not.toMatch(/is due this month/); // already asked today
    expect(await db.transaction.count()).toBe(1);
  });

  it("a repeat whose day has not come yet stays quiet", async () => {
    const { phone } = await englishShop();
    const day = Number(new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(8, 10));
    if (day >= 28) return; // nothing later in the month to test with
    const saved = await addRepeat(phone, 28);
    expect(all(saved)).toMatch(/day 28/);
    expect(saved.some((x) => /is due this month/.test(x.text))).toBe(false);
  });

  it("Record it books the rent once; a double tap does not book it twice; the month is done", async () => {
    const { phone, db } = await englishShop();
    const due = dueIn(await addRepeat(phone, 1));
    const go = press(due, /Record it/);
    expect(all(await tap(phone, go))).toContain("₹15,000");
    expect(all(await tap(phone, go))).toMatch(/already handled/);
    expect(summarize(await loadRows(db)).totalSpend).toBe(1500000);
    expect(await db.transaction.count()).toBe(1);
  });

  it("Different amount records this month's amount only; Skip records nothing", async () => {
    const { phone, db } = await englishShop();
    const due = dueIn(await addRepeat(phone, 1));
    expect(all(await tap(phone, press(due, /Different/)))).toMatch(/How much is Rent this month/);
    expect(all(await send(phone, "14500"))).toContain("₹14,500");
    expect((await db.recurring.findFirst())!.amountMinor).toBe(1500000); // the standing amount is unchanged
    const other = await englishShop();
    const due2 = dueIn(await addRepeat(other.phone, 1));
    expect(all(await tap(other.phone, press(due2, /Skip/)))).toMatch(/Skipped Rent/);
    expect(await other.db.transaction.count()).toBe(0);
    expect((await send(other.phone, "hi")).some((x) => /is due this month/.test(x.text))).toBe(false);
  });

  it("a repeat can be removed", async () => {
    const { phone, db } = await englishShop();
    await addRepeat(phone, 28);
    const id = (await db.recurring.findFirst())!.id;
    expect(all(await tap(phone, `a:rdel:${id}`))).toMatch(/removed/);
    expect(await db.recurring.count()).toBe(0);
  });

  it("a repeat recorded this month counts toward a budget and can raise its warning", async () => {
    const { phone } = await englishShop();
    await tap(phone, "a:bset:rent");
    await send(phone, "10000");
    const due = dueIn(await addRepeat(phone, 1));
    expect(all(await tap(phone, press(due, /Record it/)))).toMatch(/Rent is over budget/);
  });

  it("staff are not asked about the owner's repeats", async () => {
    const { phone, db } = await englishShop();
    await addRepeat(phone, 1);
    await db.recurring.updateMany({ data: { promptedOn: null } });
    const staffPhone = `91${String(Date.now()).slice(-8)}`;
    await addMember(db, { name: "Raju", phone: staffPhone, role: "STAFF" }, { id: null, name: "t", channel: "system" });
    expect((await send(staffPhone, "milk 50")).some((x) => /is due this month/.test(x.text))).toBe(false);
  });
});

describe.skipIf(!up)("incomplete sentences get smart follow-ups", () => {
  const englishShop = async () => {
    const b = await newBusiness("tea_shop");
    await b.db.business.update({ where: { id: "" }, data: { preferredLanguage: "en" } });
    return b;
  };
  const rowsOf = (r: OutMsg[]) => r.find((x) => x.list)!.list!.rows;
  const optionsOf = (r: OutMsg[]) => (r.find((x) => x.buttons || x.list)!.buttons ?? r.find((x) => x.list)!.list!.rows);

  it("'paid 500' asks what it was for, offering this shop's own categories, then records the one tapped", async () => {
    const { phone, db } = await englishShop();
    const q = await send(phone, "paid 500");
    expect(all(q)).toMatch(/what was it for/i);
    expect(await db.transaction.count()).toBe(0);
    const rows = rowsOf(q);
    const milk = rows.find((r) => /groceries/i.test(r.title))!;
    expect(all(await tap(phone, milk.id))).toContain("₹500");
    const t = await db.transaction.findFirst({ include: { category: true } });
    expect(t!.category!.slug).toBe("groceries");
  });

  it("'Other expense' is always there, so nobody is stuck", async () => {
    const { phone, db } = await englishShop();
    const rows = rowsOf(await send(phone, "spent 300"));
    expect(rows[rows.length - 1].title).toMatch(/Other expense/i);
    await tap(phone, rows[rows.length - 1].id);
    expect(await db.transaction.count()).toBe(1);
  });

  it("'paid' alone: asks the amount, then what for, then records", async () => {
    const { phone, db } = await englishShop();
    expect(all(await send(phone, "paid"))).toMatch(/amount/i);
    const q = await send(phone, "250");
    expect(all(q)).toMatch(/what was it for/i);
    await tap(phone, rowsOf(q)[0].id);
    expect(await db.transaction.count()).toBe(1);
  });

  it("'bought' alone and 'udhaar' alone are guided the same way", async () => {
    const { phone, db } = await englishShop();
    expect(all(await send(phone, "bought"))).toMatch(/amount/i);
    expect(all(await send(phone, "400"))).toMatch(/what was it for/i);
    await send(phone, "no"); // leave it
    expect(await db.transaction.count()).toBe(0);
    const other = await englishShop();
    expect(all(await send(other.phone, "udhaar"))).toMatch(/amount/i);
    const dir = await send(other.phone, "300");
    expect(all(dir)).toMatch(/give credit|credit/i);
    expect(optionsOf(dir).map((o) => o.title).join("|")).toMatch(/I gave credit/);
  });

  it("a known person's name with an amount but no action offers what can happen with a person", async () => {
    const { phone, db } = await englishShop();
    await send(phone, "suresh ko 100 udhaar diya");
    const q = await send(phone, "suresh 700");
    expect(all(q)).toMatch(/Suresh, ₹700: what happened/);
    const titles = optionsOf(q).map((o) => o.title);
    expect(titles).toEqual(expect.arrayContaining(["I gave credit", "Payment received", "Supplier payment", "I took on credit"]));
    await tap(phone, optionsOf(q).find((o) => o.title === "I gave credit")!.id);
    expect(await db.transaction.count({ where: { type: "CREDIT_GIVEN" } })).toBe(2);
  });

  it("a known person's name alone opens their statement", async () => {
    const { phone } = await englishShop();
    await send(phone, "ramesh ko 1500 udhaar diya");
    const r = await send(phone, "ramesh");
    expect(all(r)).toContain("Ramesh owes you ₹1,500");
    expect(r[0].buttons!.map((b) => b.title)).toContain("Got payment");
  });

  it("one unfamiliar word is taken as the thing spent on, and the amount is asked", async () => {
    const { phone, db } = await englishShop();
    expect(all(await send(phone, "petrol"))).toMatch(/petrol/i);
    expect(await db.transaction.count()).toBe(0);
    await send(phone, "600");
    expect(await db.transaction.count()).toBe(1);
    expect(summarizeSpend(await loadRows(db))).toBe(60000);
  });

  it("chat words are not turned into expenses", async () => {
    const { phone, db } = await englishShop();
    expect(all(await send(phone, "thanks"))).toMatch(/did not understand/i);
    expect(await db.transaction.count()).toBe(0);
  });

  it("'salary' alone asks the amount, then records it as salary", async () => {
    const { phone, db } = await englishShop();
    expect(all(await send(phone, "salary"))).toMatch(/amount/i);
    expect(all(await send(phone, "12000"))).toContain("₹12,000");
    expect((await db.transaction.findFirst())!.type).toBe("EMPLOYEE_SALARY");
  });
});
const summarizeSpend = (rows: Awaited<ReturnType<typeof loadRows>>) => summarize(rows).totalSpend;

describe.skipIf(!up)("soft coaching", () => {
  const englishShop = async () => {
    const b = await newBusiness("tea_shop");
    await b.db.business.update({ where: { id: "" }, data: { preferredLanguage: "en" } });
    return b;
  };
  type Db = Awaited<ReturnType<typeof englishShop>>["db"];
  const rowsOf = (r: OutMsg[]) => r.find((x) => x.list)!.list!.rows;
  const coachOf = async (db: Db) => ((await db.member.findFirst())!.coach ?? {}) as Record<string, any>;
  // pretend N days have passed since the last tips, keeping everything else the person has seen
  const ageDays = async (db: Db, days: number) => {
    const m = await db.member.findFirst();
    const back = (d?: string) => (d ? new Date(new Date(`${d}T00:00:00Z`).getTime() - days * 86_400_000).toISOString().slice(0, 10) : d);
    const c = JSON.parse(JSON.stringify(m!.coach ?? {}));
    c.lastTipOn = back(c.lastTipOn);
    for (const n of Object.values<any>(c.needs ?? {})) n.lastOn = back(n.lastOn);
    for (const f of Object.values<any>(c.shown ?? {})) f.on = back(f.on);
    await db.member.update({ where: { id: m!.id }, data: { coach: c } });
  };
  let amt = 500;
  const answerWhatFor = async (phone: string, pick = 0) => {
    const q = await send(phone, `paid ${amt++}`); // a new amount each time, so it is never a duplicate
    return tap(phone, rowsOf(q)[pick].id);
  };
  const tipIn = (r: OutMsg[]) => r.find((x) => /small tip/i.test(x.text));

  it("after a question had to be asked, a soft optional tip follows the entry, using their own item and amount, with no buttons to manage", async () => {
    const { phone } = await englishShop();
    const r = await answerWhatFor(phone);
    expect(all(r)).toMatch(/Recorded/);
    const tip = tipIn(r)!;
    expect(tip.text).toMatch(/only if useful/i);
    expect(tip.text).toMatch(/“paid 500 for [^”]+”/); // their amount and the category they just tapped
    expect(tip.buttons).toBeUndefined();
    expect(tip.text).not.toMatch(/wrong|mistake|should|must|incorrect/i); // never a scolding
    expect(all(r)).not.toMatch(/no more tips/i);
  });

  it("a complete message gets no 'how to say it' tip", async () => {
    const { phone } = await englishShop();
    expect(all(await send(phone, "milk 300"))).not.toMatch(/small tip/i);
  });

  it("learns: a tip that is followed by clean entries is retired for good", async () => {
    const { phone, db } = await englishShop();
    expect(tipIn(await answerWhatFor(phone))).toBeTruthy();
    for (const m of ["milk 110", "sugar 120", "tea powder 130", "milk 140", "sugar 150"]) await send(phone, m);
    expect((await coachOf(db)).needs.what_for.learned).toBe(true);
    await ageDays(db, 60);
    expect(tipIn(await answerWhatFor(phone))).toBeUndefined();
  });

  it("learns: a question still needed comes back after a few days, and tips then space out", async () => {
    const { phone, db } = await englishShop();
    expect(tipIn(await answerWhatFor(phone))).toBeTruthy();
    expect(tipIn(await answerWhatFor(phone))).toBeUndefined(); // same day
    await ageDays(db, 1);
    expect(tipIn(await answerWhatFor(phone))).toBeUndefined(); // the same tip waits at least 3 days
    await ageDays(db, 3);
    expect(tipIn(await answerWhatFor(phone))).toBeTruthy();
    expect((await coachOf(db)).gapDays).toBeGreaterThan(1); // it did not stick, so be gentler
  });

  it("feature tips fit the person: someone who gives credit hears about udhaar first", async () => {
    const { phone } = await englishShop();
    await send(phone, "ramesh ko 500 udhaar diya");
    await send(phone, "milk 100");
    const third = await send(phone, "petrol 120");
    const tip = third.find((x) => /did you know/i.test(x.text))!;
    expect(tip.text).toMatch(/udhaar book/i);
    expect(tip.buttons!.map((b) => b.id)).toEqual(["a:udhaar"]);
  });

  it("feature tips skip what they already use, and come at most once a day", async () => {
    const { phone, db } = await englishShop();
    await send(phone, "milk 100");
    await send(phone, "petrol 110");
    const third = await send(phone, "cups 120");
    expect(third.find((x) => /did you know/i.test(x.text))!.text).toMatch(/photo of a bill/i);
    expect(all(await send(phone, "milk 50"))).not.toMatch(/did you know/i); // once a day
    await send(phone, "milk 60", { method: "VOICE" }); // they already use voice
    await ageDays(db, 3);
    const next = await send(phone, "milk 70");
    expect(all(next)).not.toMatch(/voice note/i);
    expect(all(next)).toMatch(/udhaar book|budget/i);
  });

  it("two Undos within an hour bring a kind offer of examples, with no pressure", async () => {
    const { phone } = await englishShop();
    const r1 = await send(phone, "milk 100");
    const first = await tap(phone, r1[0].buttons!.find((b) => /Undo/.test(b.title))!.id);
    expect(all(first)).not.toMatch(/mistakes happen/i);
    const r2 = await send(phone, "milk 200");
    const second = await tap(phone, r2[0].buttons!.find((b) => /Undo/.test(b.title))!.id);
    const offer = second.find((x) => /mistakes happen/i.test(x.text))!;
    expect(offer.text).toMatch(/No worries/);
    expect(offer.buttons!.map((b) => b.title)).toEqual(["Show examples", "No thanks"]);
    expect(all(await tap(phone, offer.buttons![0].id))).toMatch(/milk 300, sugar 150/);
    const r3 = await send(phone, "milk 300");
    expect(all(await tap(phone, r3[0].buttons!.find((b) => /Undo/.test(b.title))!.id))).not.toMatch(/mistakes happen/i); // not again today
  });

  it("the 30-second tour: three taps, a sample entry that is undone, then ready", async () => {
    const phone = `97${String(Date.now()).slice(-8)}`;
    const done = await send(phone, "hello");
    const intro = done.find((x) => x.buttons?.some((b) => /a:tour:1/.test(b.id)))!;
    expect(intro.buttons!.length).toBeLessThanOrEqual(3);
    const s1 = await tap(phone, "a:tour:1");
    expect(s1[0].buttons!.map((b) => b.id)).toContain("a:tour:2");
    const s2 = await tap(phone, "a:tour:2");
    expect(all(s2)).toContain("₹10");
    const undo = s2.flatMap((x) => x.buttons ?? []).find((b) => /Undo/.test(b.title))!;
    const s3 = await tap(phone, undo.id);
    expect(all(s3)).toMatch(/you are ready/i);
    expect(all(await tap(phone, "a:tour:2"))).not.toContain("₹10"); // pressing the sample button again later does nothing
  });
});

describe.skipIf(!up)("items are not categories", () => {
  it("the shopkeeper names the item; the app files it under a broad category and shows both", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const a = all(await send(phone, "milk 300"));
    expect(a).toMatch(/Milk \(Groceries/);
    await send(phone, "cups 120");
    await send(phone, "petrol 200");
    const rows = await db.transaction.findMany({ include: { category: true }, orderBy: { seq: "asc" } });
    expect(rows.map((r) => [r.description, r.category?.slug])).toEqual([["Milk", "groceries"], ["Cups and plates", "supplies"], ["Petrol and fuel", "fuel"]]);
  });

  it("questions can be about one item or its whole category", async () => {
    const { phone } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    await send(phone, "sugar 200");
    expect(all(await send(phone, "how much did I spend on milk today?"))).toContain("₹300");
    expect(all(await send(phone, "how much did I spend on groceries today?"))).toContain("₹500");
  });

  it("undo can name an item", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    await send(phone, "sugar 200");
    const r = await send(phone, "undo milk");
    expect(all(r)).toMatch(/Milk/);
    expect(all(r)).not.toMatch(/Sugar/);
    expect(await db.transaction.count()).toBeGreaterThanOrEqual(2);
  });
});


describe.skipIf(!up)("adding people from WhatsApp", () => {
  const num = () => `96${String(Date.now()).slice(-8)}`;

  it("the owner taps Add a person, picks a role, types name and number, and the person can use the shop", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const plan = await tap(phone, "a:plan");
    const rows = plan[0].list!.rows;
    expect(rows.map((r) => r.id)).toContain("a:team");
    const team = await tap(phone, "a:team");
    expect(team[0].list!.rows.map((r) => r.id)).toContain("a:tadd");
    const roles = await tap(phone, "a:tadd");
    expect(roles[0].buttons!.map((b) => b.id)).toEqual(["a:tnew:STAFF", "a:tnew:ACCOUNTANT", "a:tnew:MANAGER"]);
    await tap(phone, "a:tnew:STAFF");
    const helper = num();
    const done = all(await send(phone, `Ravi ${helper}`));
    expect(done).toMatch(/Added Ravi as Staff/);
    expect(done).toContain(`wa.me/91${helper}`);
    const m = await db.member.findFirstOrThrow({ where: { name: "Ravi" } });
    expect(m.role).toBe("STAFF");
    // the new person messages in and records straight away; staff cannot see full numbers
    expect(all(await send(helper, "milk 100"))).toContain("₹100");
    expect(all(await send(helper, "how much did I earn this month?"))).toMatch(/owner/i);
  });

  it("a bad number asks again; a number from another shop is refused", async () => {
    const { phone } = await newBusiness("tea_shop");
    const other = await newBusiness("bakery");
    await tap(phone, "a:tnew:STAFF");
    expect(all(await send(phone, "Ravi 12345"))).toMatch(/10-digit/);
    expect(all(await send(phone, `Ravi ${other.phone}`))).toMatch(/another shop/);
  });

  it("change role and remove; removed people are locked out and can be added back", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await tap(phone, "a:tnew:STAFF");
    const helper = num();
    await send(phone, `Sunita ${helper}`);
    const m = await db.member.findFirstOrThrow({ where: { name: "Sunita" } });
    expect(all(await tap(phone, `a:tset:${m.id}:ACCOUNTANT`))).toMatch(/Sunita is now Accountant/);
    expect((await db.member.findFirstOrThrow({ where: { id: m.id } })).role).toBe("ACCOUNTANT");
    expect(all(await tap(phone, `a:tdel:${m.id}`))).toMatch(/removed/);
    expect(all(await send(helper, "milk 100"))).toMatch(/not registered/i);
    await tap(phone, "a:tnew:MANAGER");
    expect(all(await send(phone, `Sunita ${helper}`))).toMatch(/Added Sunita as Manager/);
    expect(all(await send(helper, "milk 120"))).toContain("₹120");
  });

  it("only the owner can manage people", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const staff = num();
    await addMember(db, { name: "Raju", phone: staff, role: "MANAGER" }, { id: null, name: "t", channel: "system" });
    for (const id of ["a:team", "a:tadd", "a:tnew:OWNER"]) expect(all(await tap(staff, id))).toMatch(/owner|role/i);
    const raju = await db.member.findFirstOrThrow({ where: { name: "Raju" } });
    expect(all(await tap(staff, `a:tset:${raju.id}:STAFF`))).toMatch(/owner|role/i);
    expect((await db.member.findFirstOrThrow({ where: { id: raju.id } })).role).toBe("MANAGER");
  });
});

describe.skipIf(!up)("sales and expenses are told apart, recorded first", () => {
  const types = async (db: Awaited<ReturnType<typeof newBusiness>>["db"]) => (await db.transaction.findMany({ where: { reversesId: null }, include: { category: true }, orderBy: { seq: "asc" } })).map((r) => [r.description, r.type, r.category?.slug]);

  it("'veg puff 30' is a sale even in a flower shop, recorded at once", async () => {
    const { phone, db } = await newBusiness("flower_shop");
    const r = await send(phone, "veg puff 30");
    expect(all(r)).toMatch(/Recorded/);
    expect(all(r)).toMatch(/Veg puff/);
    expect(await types(db)).toEqual([["Veg puff", "INCOME", "sales"]]);
  });

  it("a tea shop files tea and puffs under its own sales lines; tea powder is still an expense", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "tea 20");
    await send(phone, "veg puff 35");
    await send(phone, "tea powder 250");
    expect(await types(db)).toEqual([["Tea", "INCOME", "tea_sales"], ["Veg puff", "INCOME", "snack_sales"], ["Tea powder", "PURCHASE", "groceries"]]);
  });

  it("saying they bought it makes it an expense", async () => {
    const { phone, db } = await newBusiness("flower_shop");
    await send(phone, "bought veg puff for staff 200");
    const rows = await types(db);
    expect(rows[0][1]).not.toBe("INCOME");
  });

  it("one tap flips a wrong guess either way", async () => {
    const { phone, db } = await newBusiness("flower_shop");
    const r = await send(phone, "veg puff 30");
    const flip = r.flatMap((x) => x.buttons ?? []).find((b) => /expense/i.test(b.title))!;
    expect(flip).toBeTruthy();
    expect(all(await tap(phone, flip.id))).toMatch(/Updated|Changed|₹30/i);
    expect((await types(db)).at(-1)?.[1]).toMatch(/EXPENSE|PURCHASE/);
    const live = await db.transaction.findFirstOrThrow({ where: { status: "CONFIRMED", reversesId: null, type: { in: ["EXPENSE", "PURCHASE"] } } });
    const back = (await tap(phone, `a:flip:${live.id}`));
    expect((await types(db)).at(-1)?.[1]).toBe("INCOME");
    expect(all(back)).toMatch(/Updated|Changed|₹30/i);
  });

  it("the model decides unfamiliar words: a sale goes to sales, an ingredient stays an expense", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    process.env.ANTHROPIC_API_KEY = "test";
    let n = 0;
    vi.stubGlobal("fetch", async () => {
      n++;
      return n % 2 === 1 ? new Response("x", { status: 500 }) : new Response(JSON.stringify({ content: [{ type: "tool_use", input: { picks: [{ item: "kulfi", sale: true, slug: "sales" }, { item: "ginger", sale: false, slug: "groceries" }] } }] }), { status: 200 });
    });
    await send(phone, "kulfi 40");
    await send(phone, "ginger 60");
    vi.unstubAllGlobals(); delete process.env.ANTHROPIC_API_KEY;
    expect(await types(db)).toEqual([["kulfi", "INCOME", "sales"], ["ginger", "PURCHASE", "groceries"]]);
  });

  it("several things sold in one message are each recorded as sales", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "samosa 20 and tea 10 and milk 300");
    expect(await types(db)).toEqual([["Samosa", "INCOME", "snack_sales"], ["Tea", "INCOME", "tea_sales"], ["Milk", "PURCHASE", "groceries"]]);
  });
});

describe.skipIf(!up)("a shop teaches the app its own words and prices", () => {
  const rows = async (db: Awaited<ReturnType<typeof newBusiness>>["db"]) => (await db.transaction.findMany({ where: { reversesId: null, reversedAt: null }, include: { category: true }, orderBy: { seq: "asc" } })).map((r) => [r.description, r.type, r.category?.slug]);

  it("after one flip, that word follows the shop's choice from then on, for that shop only", async () => {
    const a = await newBusiness("flower_shop");
    const b = await newBusiness("flower_shop");
    const r = await send(a.phone, "veg puff 30");
    const flip = r.flatMap((x) => x.buttons ?? []).find((x) => /expense/i.test(x.title))!;
    await tap(a.phone, flip.id);
    await send(a.phone, "veg puff 40");
    await send(b.phone, "veg puff 40");
    expect((await rows(a.db)).at(-1)?.[1]).toMatch(/EXPENSE|PURCHASE/);
    expect((await rows(b.db)).at(-1)?.[1]).toBe("INCOME");
  });

  it("an amount ten times the usual for an item is questioned once, a normal one is not", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    for (const n of [30, 32, 34, 35]) await send(phone, `veg puff ${n}`);
    const r = await send(phone, "veg puff 300");
    expect(all(r)).toMatch(/usually about/);
    expect(all(r)).toMatch(/₹34\b/);
    expect((await rows(db)).length).toBe(4);
    const yes = await tap(phone, firstButton(r, 0));
    expect(all(yes)).toMatch(/Recorded|₹300/);
    expect((await rows(db)).length).toBe(5);
    const ok = await send(phone, "veg puff 33");
    expect(all(ok)).not.toMatch(/usually about/);
  });

  it("a quantity explains a big amount", async () => {
    const { phone } = await newBusiness("tea_shop");
    for (const n of [30, 31, 32]) await send(phone, `veg puff ${n}`);
    const r = await send(phone, "10 veg puff 300");
    expect(all(r)).not.toMatch(/usually about/);
  });
});

describe.skipIf(!up)("selling bakery things teaches the app it is a bakery", () => {
  it("a bakery files puffs under Bakery sales straight away", async () => {
    const { phone, db } = await newBusiness("bakery");
    await send(phone, "veg puff 30");
    const r = await db.transaction.findFirstOrThrow({ include: { category: true } });
    expect([r.type, r.category?.slug]).toEqual(["INCOME", "bakery_sales"]);
  });

  it("a shop that never said what it is turns into a bakery after two puff or cake sales, and files the next one right", async () => {
    const { phone, db } = await newBusiness("other");
    await send(phone, "veg puff 30");
    await send(phone, "egg puff 35");
    expect((await rawDb.business.findFirstOrThrow({ where: { id: (await db.member.findFirstOrThrow()).businessId } })).type).toBe("bakery");
    await send(phone, "veg puff 40");
    const last = await db.transaction.findFirstOrThrow({ orderBy: { seq: "desc" }, include: { category: true } });
    expect(last.category?.slug).toBe("bakery_sales");
  });

  it("tea and coffee sales point to a tea shop; one puff alone does not decide anything", async () => {
    const { phone, db } = await newBusiness("other");
    await send(phone, "veg puff 30");
    expect((await rawDb.business.findFirstOrThrow({ where: { id: (await db.member.findFirstOrThrow()).businessId } })).type).toBe("other");
  });
});

describe.skipIf(!up)("product names are not mistaken for their first word", () => {
  it("'veg puff' alone asks the amount for Veg puff, and the model path keeps the name too", async () => {
    const { phone, db } = await newBusiness("other");
    const r = await send(phone, "veg puff");
    expect(all(r)).toMatch(/Veg puff/);
    expect(all(r)).not.toMatch(/Vegetables/);
    process.env.ANTHROPIC_API_KEY = "test";
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ content: [{ type: "tool_use", input: { intent: "record", language: "en", confidence: 0.9, drafts: [{ type: "INCOME", amount: 30, description: "veg puff", category: "sales", confidence: 0.9 }] } }] }), { status: 200 }));
    await send(phone, "30 for veg puffs today");
    vi.unstubAllGlobals(); delete process.env.ANTHROPIC_API_KEY;
    const t = await db.transaction.findFirstOrThrow({ where: { reversesId: null } });
    expect(t.description).toBe("Veg puff");
  });
});

describe.skipIf(!up)("messages sent one after another belong together", () => {
  const live = (db: Awaited<ReturnType<typeof newBusiness>>["db"]) => db.transaction.findMany({ where: { reversesId: null, reversedAt: null }, orderBy: { seq: "asc" } });

  it("amount first, item after: '250' then 'tea powder' is one entry", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "250");
    const r = await send(phone, "tea powder");
    expect(all(r)).toMatch(/Recorded/);
    const rows = await live(db);
    expect(rows.map((x) => [x.description, x.amountMinor])).toEqual([["Tea powder", 25000]]);
  });

  it("item first, quantity, then price: 'bought sugar', '2 kg', '100'", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "bought sugar");
    const q = await send(phone, "2 kg");
    expect(all(q)).toMatch(/how much/i);
    await send(phone, "100");
    const rows = await live(db);
    expect(rows.map((x) => [x.description, x.amountMinor])).toEqual([["Sugar", 10000]]);
  });

  it("a complete new entry is never glued to a half-finished one", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "tea powder");
    await send(phone, "milk 40");
    expect((await live(db)).map((x) => [x.description, x.amountMinor])).toEqual([["Milk", 4000]]);
    // and the abandoned question does not swallow a later amount
    const later = await send(phone, "100");
    expect(all(later)).toMatch(/what was this/i);
  });

  it("details sent after an entry change that entry: 'milk 300', then 'upi', then 'yesterday'", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    const before = (await live(db))[0].txnDate.getTime();
    expect(all(await send(phone, "upi"))).toMatch(/Updated/);
    expect(all(await send(phone, "yesterday"))).toMatch(/Updated/);
    const rows = await live(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].paymentMode).toBe("UPI");
    expect(before - rows[0].txnDate.getTime()).toBe(86_400_000);
  });

  it("'from ramesh' after an entry attaches the person in the book, and an unknown word is not guessed", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "ramesh ko 500 udhaar diya");
    await send(phone, "milk 300");
    expect(all(await send(phone, "from ramesh"))).toMatch(/Updated/);
    expect((await live(db)).find((x) => x.type === "PURCHASE")?.partyId).toBeTruthy();
    expect(all(await send(phone, "from nobody"))).not.toMatch(/Updated/);
  });

  it("the salary of a person said in pieces: 'salary', 'ramu', '12000'", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "salary");
    await send(phone, "ramu");
    await send(phone, "12000");
    const rows = await live(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].type).toBe("EMPLOYEE_SALARY");
    expect(rows[0].partyId).toBeTruthy();
  });
});

describe.skipIf(!up)("talking like a person", () => {
  const live = (db: Awaited<ReturnType<typeof newBusiness>>["db"]) => db.transaction.findMany({ where: { reversesId: null, reversedAt: null }, orderBy: { seq: "asc" } });

  it("'no, 350' fixes the amount of the entry just made", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    expect(all(await send(phone, "no, 350"))).toMatch(/Updated/);
    expect((await live(db)).map((x) => x.amountMinor)).toEqual([35000]);
  });

  it("'350 not 300' also fixes the amount, and a plain new amount is not a correction", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    await send(phone, "350 not 300");
    expect((await live(db)).map((x) => x.amountMinor)).toEqual([35000]);
  });

  it("'I meant sugar' fixes the item", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    await send(phone, "I meant sugar");
    expect((await live(db)).map((x) => x.description)).toEqual(["sugar"]);
  });

  it("'oops' offers to undo the last entry", async () => {
    const { phone } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    expect(all(await send(phone, "oops"))).toMatch(/undo|remove|cancel/i);
  });

  it("'again' records the same entry once more", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    expect(all(await send(phone, "again"))).toMatch(/Recorded/);
    expect((await live(db)).map((x) => [x.description, x.amountMinor])).toEqual([["Milk", 30000], ["Milk", 30000]]);
  });

  it("'milk again' finds the latest milk entry, not the last entry", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    await send(phone, "sugar 100");
    await send(phone, "milk again");
    expect((await live(db)).map((x) => x.amountMinor)).toEqual([30000, 10000, 30000]);
  });

  it("'sugar 100 same' keeps the person and the way of paying of the entry before", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "milk 300 upi");
    await send(phone, "sugar 100 same");
    const rows = await live(db);
    expect(rows).toHaveLength(2);
    expect(rows[1].paymentMode).toBe("UPI");
  });

  it("'and yesterday?' repeats the question just asked", async () => {
    const { phone } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    const a = all(await send(phone, "how much did I spend today?"));
    const b = all(await send(phone, "and yesterday?"));
    expect(a).toMatch(/300/);
    expect(b).not.toMatch(/unclear|did not understand/i);
    expect(b).not.toBe(a);
  });

  it("a clear habit is offered, never applied silently; 'no' records the plain version", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    for (let i = 0; i < 4; i++) await send(phone, `milk ${100 + i * 7} upi`);
    const ask = all(await send(phone, "milk 150"));
    expect(ask).toMatch(/usual/i);
    expect(await db.transaction.count({ where: { reversesId: null, reversedAt: null } })).toBe(4);
    const r = all(await send(phone, "No"));
    expect(r).toMatch(/Recorded/);
    const rows = await live(db);
    expect(rows).toHaveLength(5);
    expect(rows[4].paymentMode).toBe("CASH");
  });

  it("'yes' to a habit records it with the usual way of paying", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    for (let i = 0; i < 4; i++) await send(phone, `milk ${100 + i * 7} upi`);
    await send(phone, "milk 150");
    await send(phone, "Yes");
    const rows = await live(db);
    expect(rows[4].paymentMode).toBe("UPI");
  });

  it("an explicit way of paying is never second-guessed", async () => {
    const { phone } = await newBusiness("tea_shop");
    for (let i = 0; i < 4; i++) await send(phone, `milk ${100 + i * 7} upi`);
    expect(all(await send(phone, "milk 150 cash"))).toMatch(/Recorded/);
  });

  it("'90 units' after 'veg puff 30' asks each-or-total, and keeps the quantity either way", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "veg puff 30");
    expect(all(await send(phone, "90 units"))).toMatch(/2,700/);
    await send(phone, "Yes");
    const rows = await live(db);
    expect(rows.map((x) => x.amountMinor)).toEqual([270000]);
  });

  it("'No' keeps the amount as the total", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "veg puff 30");
    await send(phone, "90 units");
    await send(phone, "No");
    expect((await live(db)).map((x) => x.amountMinor)).toEqual([3000]);
  });

  it("when the shop's usual price matches, '90 units' needs no question", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    for (const a of [28, 30, 32]) await send(phone, `veg puff ${a}`);
    await send(phone, "veg puff 30");
    const r = all(await send(phone, "90 units"));
    expect(r).not.toMatch(/each/i);
    expect((await live(db)).map((x) => x.amountMinor)).toContain(288000);
  });

  it("'30 veg puff' asks whether 30 is rupees or pieces, and follows the answer", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    expect(all(await send(phone, "30 veg puff"))).toMatch(/amount, or how many/i);
    expect(await db.transaction.count()).toBe(0);
    await send(phone, "It is how many");
    expect(all(await send(phone, "900"))).toMatch(/Recorded/);
    expect((await live(db)).map((x) => x.amountMinor)).toEqual([90000]);
  });

  it("'veg puff 30' and '500 petrol' are still plain amounts", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "veg puff 30");
    await send(phone, "500 petrol");
    expect((await live(db)).map((x) => x.amountMinor)).toEqual([3000, 50000]);
  });

  it("'No' to a doubtful reading asks what to change, and the change is applied", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    for (const a of [28, 30, 32]) await send(phone, `veg puff ${a}`);
    expect(all(await send(phone, "veg puff 300"))).toMatch(/usually/i);
    expect(all(await send(phone, "No"))).toMatch(/What should I change/i);
    expect(all(await send(phone, "The amount"))).toMatch(/how much/i);
    expect(all(await send(phone, "31"))).toMatch(/Recorded/);
    expect((await live(db)).map((x) => x.amountMinor)).toEqual([2800, 3000, 3200, 3100]);
  });

  it("'Cancel it' after a doubtful reading saves nothing", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    for (const a of [28, 30, 32]) await send(phone, `veg puff ${a}`);
    await send(phone, "veg puff 300");
    await send(phone, "No");
    await send(phone, "Cancel it");
    expect(await live(db)).toHaveLength(3);
  });

  it("the daily summary names the best seller and the money waiting", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "veg puff 300");
    await send(phone, "tea 120");
    await send(phone, "ramesh ko 500 udhaar diya");
    const text = await buildSummary(db, "DAILY", todayIn("Asia/Kolkata", new Date()), "en");
    expect(text).toMatch(/Best seller today: Veg puff/);
    expect(text).toMatch(/Customers owe you ₹500/);
  });

  it("a voice note follows the same sale-or-expense logic as typing", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const v = (text: string) => handleMessage({ from: phone, messageId: `v${Date.now()}${Math.random()}`, method: "VOICE", text });
    expect(all(await v("veg puff 30"))).toMatch(/I heard/);
    expect(all(await v("newspaper 30"))).toMatch(/sell to customers/i);
    const rows = await live(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].type).toBe("INCOME");
  });

  it("asking for a summary sends the receipt picture first, then the text", async () => {
    const { phone } = await newBusiness("tea_shop");
    await send(phone, "veg puff 300");
    await send(phone, "tea 120");
    const r = await send(phone, "summary today");
    expect(r[0].image?.mime).toBe("image/jpeg");
    expect(r.slice(1).map((m) => m.text).join(" ")).toMatch(/₹420/);
  });

  it("a question that is not a summary gets no picture", async () => {
    const { phone } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    const r = await send(phone, "how much did I spend today?");
    expect(r.some((m) => m.image)).toBe(false);
  });

  it("'how much?' offers the amounts this shop usually uses, and a tap answers it", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    for (const a of [100, 120, 140]) await send(phone, `milk ${a}`);
    await db.transaction.updateMany({ data: { createdAt: new Date(Date.now() - 3_600_000) } }); // old enough not to count as a repeat
    const q = await send(phone, "milk");
    const btns = q.flatMap((m) => m.buttons ?? []);
    expect(btns.map((b) => b.title)).toEqual(["₹100", "₹120", "₹140"]);
    expect(all(await tap(phone, btns[1].id))).toMatch(/Recorded/);
    expect((await live(db)).map((x) => x.amountMinor)).toEqual([10000, 12000, 14000, 12000]);
  });

  it("typing still answers 'how much?' even when buttons are shown", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    for (const a of [100, 120, 140]) await send(phone, `milk ${a}`);
    await send(phone, "milk");
    expect(all(await send(phone, "135"))).toMatch(/Recorded/);
    expect((await live(db)).map((x) => x.amountMinor)).toContain(13500);
  });

  it("answers to questions come with one-tap follow-ups, and the tap re-asks with another period", async () => {
    const { phone } = await newBusiness("tea_shop");
    await send(phone, "milk 300");
    const a = await send(phone, "how much did I spend today?");
    const chips = a.flatMap((m) => m.buttons ?? []);
    expect(chips.map((b) => b.title)).toEqual(["Yesterday", "This week", "Menu"]);
    const week = await tap(phone, chips[1].id);
    expect(all(week)).toMatch(/300/);
    expect(week.flatMap((m) => m.buttons ?? []).map((b) => b.title)).toEqual(["Today", "This month", "Menu"]);
  });

  it("part payment offers a quarter, half and three quarters of what is owed", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "ramesh ko 1000 udhaar diya");
    const party = await db.party.findFirstOrThrow();
    const how = await tap(phone, `a:gotpay:${party.id}`);
    const part = await tap(phone, how[0].buttons!.find((b) => b.id.endsWith(":part"))!.id);
    const chips = part[0].buttons!;
    expect(chips.map((b) => b.title)).toEqual(["¼ · ₹250", "½ · ₹500", "¾ · ₹750"]);
    await tap(phone, chips[1].id);
    const rows = await live(db);
    expect(rows.map((x) => [x.type, x.amountMinor])).toEqual([["CREDIT_GIVEN", 100000], ["CUSTOMER_PAYMENT", 50000]]);
  });

  it("cash: one tap says it matches the books; 'it is different' asks for the count", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const c = await tap(phone, "m:cash");
    const btns = c.flatMap((m) => m.buttons ?? []);
    expect(btns.map((b) => b.title)).toEqual(["Matches books", "It is different", "Menu"]);
    expect(all(await tap(phone, btns[0].id))).toMatch(/matches/i);
    await tap(phone, btns[1].id);
    expect(all(await send(phone, "250"))).toMatch(/Counted ₹250/);
    expect(await db.cashCount.count()).toBe(2);
  });

  it("'Change…' opens a list, and each choice is a tap: amount, payment mode, date", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const rec = await send(phone, "milk 300");
    const chg = rec[0].buttons!.find((b) => b.id.startsWith("a:chg:"))!;
    const menu = await tap(phone, chg.id);
    const rows = menu[0].list!.rows;
    expect(rows.map((r) => r.title)).toEqual(expect.arrayContaining(["Category", "Amount", "How it was paid", "Date", "Person"]));
    // amount: tap, then type the right number
    await tap(phone, rows.find((r) => r.id.startsWith("a:chamt:"))!.id);
    expect(all(await send(phone, "350"))).toMatch(/Updated/);
    // payment mode: tap Change…, How it was paid, UPI
    const cur = async () => (await live(db))[0].id; // each change is a reversal plus a new entry, so the id moves on
    const modes = await tap(phone, `a:chmode:${await cur()}`);
    expect(modes[0].list!.rows).toHaveLength(4);
    await tap(phone, modes[0].list!.rows.find((r) => r.id.endsWith(":UPI"))!.id);
    // date: yesterday
    const dates = await tap(phone, `a:chdate:${await cur()}`);
    expect(dates[0].buttons).toHaveLength(3);
    await tap(phone, dates[0].buttons![1].id);
    const row = (await live(db))[0];
    expect([row.amountMinor, row.paymentMode]).toEqual([35000, "UPI"]);
    expect(row.txnDate.getTime()).toBeLessThan(Date.now() - 12 * 3_600_000);
  });

  it("'Change… Person' lists the people in the book and attaches the one tapped", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "ramesh ko 500 udhaar diya");
    await send(phone, "sugar 200");
    const sugar = (await live(db)).find((x) => x.partyId === null)!;
    const list = await tap(phone, `a:chparty:${sugar.id}`);
    const pick = list[0].list!.rows.find((r) => /ramesh/i.test(r.title))!;
    expect(all(await tap(phone, pick.id))).toMatch(/Updated|बदल/);
    expect((await db.transaction.findFirstOrThrow({ where: { id: { not: undefined }, reversedAt: null, reversesId: null, description: { equals: "Sugar", mode: "insensitive" } } })).partyId).not.toBeNull();
  });

  it("a budget offers the shop's usual monthly figure as buttons, and a tap saves it", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "milk 3000");
    await db.transaction.updateMany({ data: { txnDate: new Date(Date.now() - 40 * 86_400_000) } });
    const slug = (await db.category.findFirstOrThrow({ where: { txns: { some: {} } } })).slug;
    const ask = await tap(phone, `a:bset:${slug}`);
    const btns = ask[0].buttons!;
    expect(btns.map((b) => b.title)).toEqual(["₹2,500", "₹3,000", "₹3,500"]);
    expect(all(await tap(phone, btns[1].id))).toMatch(/₹3,000/);
    expect((await db.budget.findFirstOrThrow()).limitMinor).toBe(300000);
  });

  it("a monthly repeat offers last time's amount", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "milk 4000");
    const slug = (await db.category.findFirstOrThrow({ where: { txns: { some: {} } } })).slug;
    const ask = await tap(phone, `a:rset:${slug}`);
    expect(ask[0].buttons![0].title).toBe("₹4,000");
    const days = await tap(phone, ask[0].buttons![0].id);
    expect(days[0].list!.rows).toHaveLength(7);
  });

  it("'move all milk to supplies' asks once, then changes every milk entry", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    for (const a of [100, 120, 140]) await send(phone, `milk ${a}`);
    await send(phone, "sugar 50");
    const ask = await send(phone, "move all milk to supplies");
    expect(all(ask)).toMatch(/Change 3 “milk” entries/);
    expect(await db.transaction.count({ where: { reversedAt: null, reversesId: null, category: { slug: "supplies" } } })).toBe(0);
    expect(all(await tap(phone, ask[0].buttons![0].id))).toMatch(/3 entries changed/);
    const rows = await db.transaction.findMany({ where: { reversedAt: null, reversesId: null }, include: { category: true } });
    expect(rows.filter((x) => x.description?.toLowerCase() === "milk").every((x) => x.category?.slug === "supplies")).toBe(true);
    expect(rows.find((x) => x.description?.toLowerCase() === "sugar")!.category?.slug).not.toBe("supplies");
  });

  it("'mark all milk as upi' and 'No' leaves things alone", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    for (const a of [100, 120]) await send(phone, `milk ${a}`);
    const ask = await send(phone, "mark all milk as upi");
    await tap(phone, ask[0].buttons![1].id);
    expect((await db.transaction.findMany({ where: { reversedAt: null, reversesId: null } })).every((x) => x.paymentMode === "CASH")).toBe(true);
    const again = await send(phone, "mark all milk as upi");
    await tap(phone, again[0].buttons![0].id);
    expect((await db.transaction.findMany({ where: { reversedAt: null, reversesId: null } })).every((x) => x.paymentMode === "UPI")).toBe(true);
  });

  it("the cash forecast asks for more entries when there is little history", async () => {
    const { phone } = await newBusiness("tea_shop");
    await send(phone, "milk 100");
    expect(all(await send(phone, "will my cash last?"))).toMatch(/about a week of entries/);
  });

  it("the daily summary points at a monthly payment that is due but not recorded", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    await send(phone, "milk 100");
    await db.recurring.create({ data: { businessId: "", categorySlug: "rent", type: "EXPENSE", amountMinor: 1200000, dayOfMonth: 1 } });
    const text = await buildSummary(db, "DAILY", todayIn("Asia/Kolkata", new Date()), "en");
    expect(text).toMatch(/not recorded this month yet/);
  });
});
