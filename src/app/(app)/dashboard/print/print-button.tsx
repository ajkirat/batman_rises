"use client";
export function PrintButton() {
  return <button onClick={() => window.print()} className="no-print mb-4 rounded bg-teal-700 px-3 py-1.5 text-white">Print / save as PDF</button>;
}
