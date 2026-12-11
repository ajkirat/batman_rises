import { requireSession } from "@/lib/session";
import { ChatPanel } from "../../engine-ui";

export default async function Add() {
  await requireSession();
  return (
    <>
      <h1 className="serif mb-1 text-2xl font-bold text-[var(--ink)]">Likho ya poocho</h1>
      <p className="mb-3 text-sm text-[var(--muted)]">Add entries or ask about your numbers. It works exactly like WhatsApp, with the same safety checks.</p>
      <ChatPanel tall examples={["milk 300, cups 120", "sold 2500", "how much did I spend today?", "who owes me money?", "cash in drawer 4500"]} />
    </>
  );
}
