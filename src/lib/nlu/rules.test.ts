import { describe, expect, it } from "vitest";
import { BUSINESS_TYPE_BY_KEY, seedCategories } from "../catalog";
import { interpretByRules } from "./rules";
import type { NluContext } from "./schema";

const ctx = (type = "tea_shop", parties: NluContext["parties"] = []): NluContext => ({ today: "2026-12-11", businessType: type, parties, categories: seedCategories(type) });
const rec = (t: string, c = ctx()) => interpretByRules(t, c);
const row = (t: string, c = ctx()) => rec(t, c).drafts.map((d) => [d.type, d.amount, d.category, d.party ?? undefined]);

describe("spec examples: recording", () => {
  it("English: three expenses in one sentence", () => {
    const r = rec("Today I spent 300 on milk, 150 on sugar and 100 on tea powder.");
    expect(r.intent).toBe("record");
    expect(r.drafts.map((d) => [d.amount, d.category])).toEqual([[300, "groceries"], [150, "groceries"], [100, "groceries"]]);
    expect(r.drafts.every((d) => d.type === "PURCHASE" || d.type === "EXPENSE")).toBe(true);
    expect(r.drafts.every((d) => d.date === "2026-12-11")).toBe(true);
  });
  it("Hindi: sale and purchase in one message", () => {
    const r = rec("Aaj 2000 ki sale hui aur 500 ka saman kharida.");
    expect(r.drafts.map((d) => [d.type, d.amount])).toEqual([["INCOME", 2000], ["PURCHASE", 500]]);
    expect(r.language).toBe("hi");
  });
  it("the ultimate example: Kannada/English mix", () => {
    const r = rec("Anna, ivattu 2500 sales aaythu, 600 milk, 200 sugar, 150 petrol kharchu.");
    expect(r.drafts.map((d) => [d.type, d.amount, d.category])).toEqual([
      ["INCOME", 2500, "sales"],
      ["PURCHASE", 600, "groceries"],
      ["PURCHASE", 200, "groceries"],
      ["EXPENSE", 150, "fuel"],
    ]);
    expect(r.language).toBe("kn");
  });
  it("Hindi single lines", () => {
    expect(row("Aaj 500 ka doodh liya.")[0]).toEqual(["PURCHASE", 500, "groceries", undefined]);
    expect(row("200 rupaye petrol mein gaye.")[0]).toEqual(["EXPENSE", 200, "fuel", undefined]);
    expect(row("1500 ka maal becha.")[0].slice(0, 2)).toEqual(["INCOME", 1500]);
  });
  it("Kannada lines", () => {
    expect(row("Ivattu 500 rupees haal tagonde.")[0].slice(0, 3)).toEqual(["PURCHASE", 500, "groceries"]);
    expect(row("200 petrol ge kharch aaythu.")[0].slice(0, 3)).toEqual(["EXPENSE", 200, "fuel"]);
    expect(row("1500 sales aaythu.")[0].slice(0, 2)).toEqual(["INCOME", 1500]);
  });
  it("Telugu lines", () => {
    expect(row("Ivala 500 paal konnanu.")[0].slice(0, 3)).toEqual(["PURCHASE", 500, "groceries"]);
    expect(row("Petrol ki 200 kharchu ayyindi.")[0].slice(0, 3)).toEqual(["EXPENSE", 200, "fuel"]);
    expect(row("1500 sales vachayi.")[0].slice(0, 2)).toEqual(["INCOME", 1500]);
  });
  it("Malayalam lines", () => {
    expect(row("Innu 500 roopaykku paal vaangi.")[0].slice(0, 3)).toEqual(["PURCHASE", 500, "groceries"]);
    expect(row("Petrolinu 200 chilavaayi.")[0].slice(0, 3)).toEqual(["EXPENSE", 200, "fuel"]);
    expect(row("1500 roopayude sale undayi.")[0].slice(0, 2)).toEqual(["INCOME", 1500]);
  });
  it("English lines", () => {
    expect(row("Bought milk for 500.")[0].slice(0, 3)).toEqual(["PURCHASE", 500, "groceries"]);
    expect(row("Paid 200 for petrol.")[0].slice(0, 3)).toEqual(["EXPENSE", 200, "fuel"]);
    expect(row("Sold goods worth 1,500.")[0].slice(0, 2)).toEqual(["INCOME", 1500]);
  });
  it("native script", () => {
    expect(row("आज 500 का दूध लिया")[0].slice(0, 3)).toEqual(["PURCHASE", 500, "groceries"]);
    expect(row("ಇವತ್ತು 500 ರೂಪಾಯಿ ಹಾಲು ತಗೊಂಡೆ")[0].slice(0, 3)).toEqual(["PURCHASE", 500, "groceries"]);
    expect(row("ఇవాళ 500 పాలు కొన్నాను")[0].slice(0, 3)).toEqual(["PURCHASE", 500, "groceries"]);
    expect(row("ഇന്ന് 500 രൂപയ്ക്ക് പാൽ വാങ്ങി")[0].slice(0, 3)).toEqual(["PURCHASE", 500, "groceries"]);
  });
  it("quantity is not the amount", () => {
    const d = rec("Bought 10 kg sugar for 450").drafts[0];
    expect(d.amount).toBe(450);
    expect(d.quantity).toBe(10);
  });
  it("shorthand amounts", () => {
    expect(rec("milk 1.5k").drafts[0].amount).toBe(1500);
  });
});

describe("spec examples: refusing to guess", () => {
  it("'I paid Ramesh 3000' is ambiguous: no type, a question follows", () => {
    const d = rec("I paid Ramesh 3000.").drafts[0];
    expect(d.type).toBeNull();
    expect(d.ambiguity).toBe("payee_role");
    expect(d.party).toBe("Ramesh");
    expect(d.amount).toBe(3000);
  });
  it("same in Hindi and Kannada", () => {
    expect(rec("Ramesh ko 3000 diya").drafts[0].type).toBeNull();
    expect(rec("Ramesh ge 3000 kotte").drafts[0].ambiguity).toBe("payee_role");
  });
  it("an advance to a person we do not know yet needs their role", () => {
    for (const t of ["Paid Ramesh an advance of 300.", "Ramesh ko 300 advance diya.", "Ramesh ge 300 advance kotte."]) {
      const d = rec(t).drafts[0];
      expect(d.amount, t).toBe(300);
      expect(d.party, t).toBe("Ramesh");
      expect(d.ambiguity, t).toBe("payee_role");
    }
  });
  it("an advance to a known employee is understood", () => {
    const c = ctx("tea_shop", [{ name: "Ramesh", kind: "EMPLOYEE", aliases: [] }]);
    const d = rec("Ramesh ko 300 advance diya", c).drafts[0];
    expect(d.type).toBe("EMPLOYEE_ADVANCE");
    expect(d.ambiguity).toBeNull();
  });
  it("two numbers and no marker: amount is not guessed", () => {
    const d = rec("bought milk 5 500").drafts[0];
    expect(d.amount).toBeNull();
    expect(d.ambiguity).toBe("amount");
  });
  it("learned alias: Babu is a supplier", () => {
    const c = ctx("tea_shop", [{ name: "Babu Dairy", kind: "SUPPLIER", aliases: ["babu"] }]);
    const d = rec("Paid Babu 1200", c).drafts[0];
    expect(d.party).toBe("Babu Dairy");
    expect(d.partyKind).toBe("SUPPLIER");
  });
});

describe("cash movements are not income or expense", () => {
  it("owner withdrawal", () => {
    expect(rec("I took 2000 for home").drafts[0].type).toBe("OWNER_WITHDRAWAL");
    expect(rec("ghar ke liye 2000 nikala").drafts[0].type).toBe("OWNER_WITHDRAWAL");
  });
  it("bank deposit and bank withdrawal", () => {
    expect(rec("deposited 5000 in bank").drafts[0].transfer).toEqual({ from: "CASH", to: "BANK" });
    expect(rec("withdrew 3000 from bank").drafts[0].transfer).toEqual({ from: "BANK", to: "CASH" });
  });
  it("investment, wastage, salary, credit", () => {
    expect(rec("invested 10000 in the shop").drafts[0].type).toBe("OWNER_INVESTMENT");
    expect(rec("milk 200 spoiled").drafts[0].type).toBe("WASTAGE");
    expect(rec("gave salary 8000 to Mohan").drafts[0].type).toBe("EMPLOYEE_SALARY");
    expect(rec("Suresh ko 500 udhaar diya").drafts[0].type).toBe("CREDIT_GIVEN");
    expect(rec("Babu se 1000 ka maal udhaar liya").drafts[0].type).toBe("CREDIT_RECEIVED");
  });
  it("a customer paying: Suresh ne 500 diye", () => {
    expect(rec("Suresh ne 500 diye").drafts[0].type).toBe("CUSTOMER_PAYMENT");
  });
});

describe("queries, edits, undo", () => {
  const q = (t: string) => rec(t).query;
  it("queries in English", () => {
    expect(q("How much did I spend today?")).toMatchObject({ metric: "spend", period: "today" });
    expect(q("How much did I earn this week?")).toMatchObject({ metric: "income", period: "this_week" });
    expect(q("How much did I spend on petrol this month?")).toMatchObject({ metric: "spend", item: "Petrol and fuel", period: "this_month" });
    expect(q("How much money did I spend on milk this month?")).toMatchObject({ metric: "spend", item: "Milk" });
    expect(q("Which supplier did I pay the most?")).toMatchObject({ metric: "top_suppliers" });
    expect(q("Who has not paid me?")).toMatchObject({ metric: "receivables" });
    expect(q("Compare this month with last month.")).toMatchObject({ metric: "compare" });
    expect(q("What were my biggest expenses yesterday?")).toMatchObject({ metric: "top_expenses", period: "yesterday" });
    expect(q("How much salary did I pay this month?")).toMatchObject({ metric: "salary_paid" });
    expect(q("How much cash should I have in my drawer?")).toMatchObject({ metric: "cash_balance" });
    expect(q("How much money did I actually save this month?")).toMatchObject({ metric: "savings" });
    expect(q("Show me all transactions above ₹1,000.")).toMatchObject({ metric: "list", minAmount: 1000 });
    expect(q("Which expenses increased compared to last month?")).toMatchObject({ metric: "category_increase" });
  });
  it("how much do I owe Ramesh", () => {
    const c = ctx("tea_shop", [{ name: "Ramesh", kind: "SUPPLIER", aliases: [] }]);
    expect(interpretByRules("How much do I owe Ramesh?", c).query).toMatchObject({ metric: "owed_to_party", party: "Ramesh" });
  });
  it("queries in other languages", () => {
    expect(q("Aaj kitna kharch hua?")).toMatchObject({ metric: "spend", period: "today" });
    expect(q("Ee month milk ge eshtu kharchu madidini?")).toMatchObject({ metric: "spend", item: "Milk", period: "this_month" });
  });
  it("edit: change yesterday's milk expense from 500 to 450", () => {
    const r = rec("Change yesterday's milk expense from 500 to 450");
    expect(r.intent).toBe("edit");
    expect(r.edit?.target).toMatchObject({ item: "Milk", date: "2026-12-10", amount: 500 });
    expect(r.edit?.change.amount).toBe(450);
  });
  it("correction: no, that was 450, not 500", () => {
    const r = rec("No, that was 450, not 500");
    expect(r.intent).toBe("edit");
    expect(r.edit?.target).toMatchObject({ which: "last", amount: 500 });
    expect(r.edit?.change.amount).toBe(450);
  });
  it("undo the last entry", () => {
    const r = rec("Undo the last entry.");
    expect(r.intent).toBe("undo");
    expect(r.undo?.target.which).toBe("last");
  });
  it("yes / no / hi / language", () => {
    expect(rec("haan").intent).toBe("yes");
    expect(rec("illa").intent).toBe("no");
    expect(rec("hello").intent).toBe("greeting");
    expect(rec("reply in Kannada").setLanguage).toBe("kn");
  });
  it("add category", () => {
    const r = rec("add category Jasmine under purchases");
    expect(r.intent).toBe("add_category");
    expect(r.addCategory?.name).toBe("Jasmine");
  });
});

it("seed has the tea shop vocabulary", () => {
  expect(BUSINESS_TYPE_BY_KEY.get("tea_shop")!.expenses).toContain("tea_powder");
});

describe("extras: personal spending and cash count", () => {
  it("home groceries are flagged personal-or-business, never silently booked", () => {
    const d = rec("bought rice for home 800").drafts[0];
    expect(d.ambiguity).toBe("personal");
  });
  it("cash counted in the drawer", () => {
    expect(rec("cash in drawer 4500").cashCount).toBe(4500);
    expect(rec("counted 12,300").cashCount).toBe(12300);
    expect(rec("galla mein 2000 hai").intent).not.toBe("record");
  });

  it("a relative date in a message applies once, to every clause (not stacked on itself)", () => {
    const ctx = { today: "2026-12-11", businessType: "tea_shop", parties: [], categories: [] as never[] };
    for (const text of ["kal sales 1800, milk 550, rent 3000", "yesterday sold 1800, milk 550", "sold 1800, milk 550 yesterday"]) {
      const dates = new Set(interpretByRules(text, ctx).drafts.map((d) => d.date));
      expect([...dates]).toEqual(["2026-12-10"]);
    }
  });
});
