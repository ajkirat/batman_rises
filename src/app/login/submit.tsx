"use client";
import { useFormStatus } from "react-dom";

/** A submit button that locks while the request is running, so a double tap cannot send two codes. */
export function SubmitButton({ children, className, busy = "Please wait…" }: { children: React.ReactNode; className: string; busy?: string }) {
  const { pending } = useFormStatus();
  return <button className={className} disabled={pending} aria-busy={pending}>{pending ? busy : children}</button>;
}
