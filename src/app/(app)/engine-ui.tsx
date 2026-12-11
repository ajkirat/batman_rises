"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { runEngine } from "./engine-action";

type Payload = { text?: string; buttonId?: string };
type Btn = { id: string; title: string };
type Row = { id: string; title: string; description?: string };
type Msg = { from: "me" | "bot"; text: string; buttons?: Btn[]; list?: { button: string; rows: Row[] } };

const Ctx = createContext<{ open: (p: Payload, title?: string) => void }>({ open: () => {} });
export const useEngine = () => useContext(Ctx);

function Linked({ text }: { text: string }) {
  return <>{text.split(/(https?:\/\/[^\s]+)/g).map((part, i) => (/^https?:\/\//.test(part) ? <a key={i} href={part} target="_blank" rel="noreferrer" className="break-all font-bold underline">Open link</a> : <span key={i}>{part}</span>))}</>;
}

/** The conversation itself: bubbles, tap buttons, list rows and a text box, all backed by the WhatsApp engine. */
export function ChatPanel({ first, examples, placeholder, tall }: { first?: Payload; examples?: string[]; placeholder?: string; tall?: boolean }) {
  const router = useRouter();
  const [thread, setThread] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  const send = useCallback(async (p: Payload, echo?: string) => {
    if (echo) setThread((t) => [...t, { from: "me", text: echo }]);
    setBusy(true);
    try {
      const out = await runEngine(p);
      setThread((t) => [...t, ...out.map((o) => ({ from: "bot" as const, text: o.text, buttons: o.buttons, list: o.list }))]);
    } catch {
      setThread((t) => [...t, { from: "bot", text: "Sorry, that did not work. Please try again." }]);
    }
    setBusy(false);
    router.refresh();
  }, [router]);

  useEffect(() => {
    if (first && !started.current) { started.current = true; void send(first); }
  }, [first, send]);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [thread, busy]);

  const lastBot = thread.map((m) => m.from).lastIndexOf("bot");
  const submit = (e: React.FormEvent) => { e.preventDefault(); const v = text.trim(); if (!v || busy) return; setText(""); void send({ text: v }, v); };

  return (
    <div className={`flex flex-col ${tall ? "min-h-[60dvh]" : "h-full"}`}>
      <div className="flex-1 space-y-3 overflow-y-auto px-1 pb-3" aria-live="polite">
        {!thread.length && !busy && (
          <div className="card p-4 text-sm">
            <p className="text-[var(--muted)]">Type just like on WhatsApp, in any of the five languages. For example, add an entry, or ask a question.</p>
            {examples && <div className="mt-3 flex flex-wrap gap-2">{examples.map((x) => <button key={x} className="chip" onClick={() => { setText(""); void send({ text: x }, x); }}>{x}</button>)}</div>}
            <p className="mt-3 text-xs text-[var(--muted)]">Photos of bills and voice notes: send those on WhatsApp.</p>
          </div>
        )}
        {thread.map((m, i) => (
          <div key={i} className={m.from === "me" ? "flex justify-end" : "flex justify-start"}>
            <div className={`max-w-[92%] whitespace-pre-wrap rounded-xl px-3 py-2 text-[15px] leading-snug ${m.from === "me" ? "bg-[var(--ink)] text-white" : "card"}`}>
              <Linked text={m.text} />
              {i === lastBot && m.buttons && (
                <div className="mt-3 flex flex-wrap gap-2">{m.buttons.map((b) => <button key={b.id} disabled={busy} className="pen sm" onClick={() => void send({ buttonId: b.id }, b.title)}>{b.title}</button>)}</div>
              )}
              {i === lastBot && m.list && (
                <ul className="mt-3 divide-y divide-[var(--rule)] overflow-hidden rounded-lg border border-[var(--rule)] bg-white/60">
                  {m.list.rows.map((r) => (
                    <li key={r.id}><button disabled={busy} className="flex min-h-[48px] w-full flex-col items-start px-3 py-2 text-left" onClick={() => void send({ buttonId: r.id }, r.title)}><span className="font-semibold text-[var(--ink)]">{r.title}</span>{r.description && <span className="text-xs text-[var(--muted)]">{r.description}</span>}</button></li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ))}
        {busy && <p className="text-sm italic text-[var(--muted)]">Writing…</p>}
        <div ref={end} />
      </div>
      <form onSubmit={submit} className={`sticky ${tall ? "bottom-[64px]" : "bottom-0"} flex gap-2 border-t border-[var(--rule)] bg-[var(--paper)] pt-2`}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder ?? "milk 300, cups 120, sold 2500"} className="min-w-0 flex-1" aria-label="Message" autoComplete="off" enterKeyHint="send" />
        <button className="pen" disabled={busy || !text.trim()}>Send</button>
      </form>
    </div>
  );
}

/** A bottom sheet that opens any WhatsApp flow (undo, remind, budgets, team...) from a button. */
export function EngineProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [sheet, setSheet] = useState<{ key: number; first: Payload; title: string } | null>(null);
  const open = useCallback((first: Payload, title = "Namma Paisa") => setSheet({ key: Date.now(), first, title }), []);
  const close = () => { setSheet(null); router.refresh(); };
  useEffect(() => {
    if (!sheet) return;
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", h);
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", h); document.body.style.overflow = ""; };
  });
  return (
    <Ctx.Provider value={{ open }}>
      {children}
      {sheet && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={close} role="dialog" aria-modal="true" aria-label={sheet.title}>
          <div className="flex h-[88dvh] w-full max-w-lg flex-col rounded-t-2xl bg-[var(--paper)] p-3 pb-[max(12px,env(safe-area-inset-bottom))] shadow-2xl sm:h-[80dvh] sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between"><h2 className="serif text-lg font-bold text-[var(--ink)]">{sheet.title}</h2><button className="pen o sm" onClick={close}>Done</button></div>
            <div className="min-h-0 flex-1"><ChatPanel key={sheet.key} first={sheet.first} placeholder="Type here if it asks you something" /></div>
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}

/** One tap that runs a WhatsApp action (e.g. a:undo:ID) and continues the flow in the sheet. */
export function Act({ id, text, title, className = "pen sm", children }: { id?: string; text?: string; title?: string; className?: string; children: React.ReactNode }) {
  const { open } = useEngine();
  return <button type="button" className={className} onClick={() => open(id ? { buttonId: id } : { text }, title)}>{children}</button>;
}
