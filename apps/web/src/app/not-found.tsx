import Link from "next/link";
import { Text } from "@/i18n/text";

/** Own 404: Next.js' built-in one uses inline styles, which the CSP blocks. */
export default function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-4 px-6 py-24">
      <h1 className="text-2xl font-semibold tracking-tight">
        <Text section="pages" id="notFoundTitle" />
      </h1>
      <p className="text-sm text-muted">
        <Text section="pages" id="notFoundText" />
      </p>
      <Link href="/" className="text-sm font-medium underline">
        <Text section="pages" id="backHome" />
      </Link>
    </main>
  );
}
