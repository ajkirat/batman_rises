import { requireSession } from "@/lib/session";
import { EngineProvider } from "./engine-ui";
import { TabBar } from "./tabs";
import { Logo } from "../logo";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSession();
  return (
    <EngineProvider>
      <div className="margin-line">
        <header className="cover no-print">
          <div className="mx-auto flex max-w-2xl items-end justify-between gap-3 px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5"><Logo size={38} tone="haldi" /><div className="min-w-0"><p className="text-[11px] font-semibold opacity-90">Namma Paisa</p><p className="truncate text-lg font-bold">{s.businessName}</p></div></div>
            <p className="shrink-0 text-xs opacity-85">{s.name}</p>
          </div>
        </header>
        <main className="mx-auto max-w-2xl px-4 pb-40 pt-5 pl-6 sm:pl-4">{children}</main>
        <TabBar />
      </div>
    </EngineProvider>
  );
}
