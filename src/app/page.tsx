import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="text-4xl font-bold text-teal-800">Namma Paisa</h1>
      <p className="mt-3 text-lg text-slate-700">Your shop&apos;s accounts, on WhatsApp. Say it in Hindi, English, Kannada, Telugu or Malayalam. Type it or send a voice note.</p>
      <div className="mt-8 rounded-xl border bg-white p-5 text-sm leading-6 shadow-sm">
        <p className="font-semibold">You:</p>
        <p>Anna, ivattu 2500 sales aaythu, 600 milk, 200 sugar, 150 petrol kharchu.</p>
        <p className="mt-3 font-semibold">Namma Paisa:</p>
        <p>Recorded, Anna! Sales ₹2,500 · Milk ₹600 · Sugar ₹200 · Petrol ₹150 · Total expenses ₹950 · Net difference ₹1,550 (an estimate, not profit)</p>
      </div>
      <p className="mt-8 text-sm text-slate-600">Already using it? <Link className="text-teal-700 underline" href="/login">Open your dashboard</Link>.</p>
    </main>
  );
}
