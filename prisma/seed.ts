// Demo data: one tea shop with a week of entries, written through the same engine WhatsApp uses (so it is real, valid ledger data).
// Run:  npm run db:seed        Then sign in with the demo number (set DEMO_PHONE to change it).
import "dotenv/config";
import { phoneHash } from "../src/lib/crypto";
import { rawDb } from "../src/lib/db";
import { handleMessage } from "../src/lib/engine/conversation";
import { createBusiness } from "../src/lib/engine/ledger";

const phone = process.env.DEMO_PHONE ?? "9000000001";
const lines = [
  "Anna, ivattu 2500 sales aaythu, 600 milk, 200 sugar, 150 petrol kharchu.",
  "aaj 1800 ki bikri hui, doodh 550, gas 900",
  "milk 580, sugar 210, tea powder 640, sold 2100",
  "ee month rent 6000",
  "ramesh ko 1500 udhaar diya",
];
const main = async () => {
  if (await rawDb.member.findUnique({ where: { phoneHash: phoneHash(phone) } })) return console.log(`Demo business for ${phone} already exists.`);
  await createBusiness({ name: "Demo Tea Stall", type: "tea_shop", language: null, ownerName: "Demo Owner", ownerPhone: phone });
  for (const [i, text] of lines.entries()) {
    const out = await handleMessage({ from: phone, messageId: `seed-${Date.now()}-${i}`, method: "TEXT", text });
    console.log(`> ${text}\n${out.map((o) => o.text).join("\n")}\n`);
  }
  console.log(`Done. Sign in at /login with ${phone} (needs WhatsApp configured to receive the code, or send "dashboard" from that number).`);
};
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
