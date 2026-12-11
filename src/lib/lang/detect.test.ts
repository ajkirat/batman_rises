import { describe, expect, it } from "vitest";
import { addressTerm, detectLanguage } from "./detect";

const lang = (s: string) => detectLanguage(s).lang;

describe("language detection", () => {
  it("native scripts", () => {
    expect(lang("आज 500 का दूध लिया")).toBe("hi");
    expect(lang("ಇವತ್ತು 500 ರೂಪಾಯಿ ಹಾಲು ತಗೊಂಡೆ")).toBe("kn");
    expect(lang("ఇవాళ 500 పాలు కొన్నాను")).toBe("te");
    expect(lang("ഇന്ന് 500 രൂപയ്ക്ക് പാൽ വാങ്ങി")).toBe("ml");
  });
  it("romanised spec examples", () => {
    expect(lang("Aaj 500 ka doodh liya.")).toBe("hi");
    expect(lang("200 rupaye petrol mein gaye.")).toBe("hi");
    expect(lang("Aaj 2000 ki sale hui aur 500 ka saman kharida.")).toBe("hi");
    expect(lang("Ivattu 500 rupees haal tagonde.")).toBe("kn");
    expect(lang("1500 sales aaythu.")).toBe("kn");
    expect(lang("Ramesh ge 300 advance kotte.")).toBe("kn");
    expect(lang("Ivala 500 paal konnanu.")).toBe("te");
    expect(lang("1500 sales vachayi.")).toBe("te");
    expect(lang("Innu 500 roopaykku paal vaangi.")).toBe("ml");
    expect(lang("Petrolinu 200 chilavaayi.")).toBe("ml");
    expect(lang("1500 roopayude sale undayi.")).toBe("ml");
    expect(lang("Bought milk for 500.")).toBe("en");
    expect(lang("How much did I spend on petrol this month?")).toBe("en");
  });
  it("code-mixed message follows its regional words, not the English item words", () => {
    expect(lang("Anna, ivattu 2500 sales aaythu, 600 milk, 200 sugar, 150 petrol kharchu.")).toBe("kn");
  });
  it("does not guess when there is no evidence", () => {
    expect(lang("500")).toBeNull();
    expect(lang("milk 500")).toBeNull();
  });
  it("finds how the shopkeeper is addressed", () => {
    expect(addressTerm("Anna, ivattu 2500 sales aaythu")).toBe("anna");
    expect(addressTerm("500 milk")).toBeNull();
  });
});
