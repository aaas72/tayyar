/**
 * Initials on a colour picked from a fixed palette by the username (no
 * external images, no inline style; ADR-041 §6, §8).
 */
const PALETTE = [
  "bg-[#2f6fd0]",
  "bg-[#1a7f40]",
  "bg-[#a8466b]",
  "bg-[#7643cc]",
  "bg-[#b0521a]",
  "bg-[#1f7a7a]",
  "bg-[#5a6573]",
  "bg-[#8a5a00]",
];

export function avatarColor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}

export function initials(name: string): string {
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
  const letters = parts.length >= 2 ? parts[0]![0]! + parts[1]![0]! : (parts[0] ?? "?").slice(0, 2);
  return letters.toLocaleUpperCase("tr");
}

const SIZES = { 16: "size-4 text-[8px]", 20: "size-5 text-[9px]", 24: "size-6 text-[10px]", 32: "size-8 text-xs", 40: "size-10 text-sm", 64: "size-16 text-xl", 96: "size-24 text-3xl" } as const;

export function Avatar({ name, size = 20, square = false }: { name: string; size?: keyof typeof SIZES; square?: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 select-none items-center justify-center font-semibold text-white ${square ? "rounded-md" : "rounded-full"} ${SIZES[size]} ${avatarColor(name)}`}
    >
      {initials(name)}
    </span>
  );
}
