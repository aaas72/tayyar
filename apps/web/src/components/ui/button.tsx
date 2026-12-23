import Link from "next/link";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ComponentProps, ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "danger" | "outline-danger" | "invisible";
export type ButtonSize = "sm" | "md";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "border-transparent bg-primary text-on-primary shadow-sm hover:bg-primary-hover",
  secondary: "border-line bg-subtle text-fg shadow-sm hover:bg-inset",
  danger: "border-black/10 bg-danger-emphasis text-on-emphasis shadow-sm hover:brightness-95",
  "outline-danger": "border-line bg-subtle text-danger shadow-sm hover:border-danger-emphasis hover:bg-danger-emphasis hover:text-on-emphasis",
  invisible: "border-transparent bg-transparent text-fg hover:bg-subtle",
};
const SIZES: Record<ButtonSize, string> = {
  sm: "h-7 gap-1 px-2.5 text-xs",
  md: "h-8 gap-1.5 px-3.5 text-sm",
};

export function buttonClass(variant: ButtonVariant = "primary", size: ButtonSize = "md", extra = "") {
  return `inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-md border font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 ${VARIANTS[variant]} ${SIZES[size]} ${extra}`;
}

export function Button({
  variant = "primary",
  size = "md",
  leading,
  className = "",
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize; leading?: ReactNode }) {
  return (
    <button className={buttonClass(variant, size, className)} {...props}>
      {leading}
      {children}
    </button>
  );
}

/** A link that looks like a button (navigation, not an action). */
export function LinkButton({
  variant = "secondary",
  size = "md",
  leading,
  className = "",
  children,
  ...props
}: ComponentProps<typeof Link> & { variant?: ButtonVariant; size?: ButtonSize; leading?: ReactNode }) {
  return (
    <Link className={buttonClass(variant, size, className)} {...props}>
      {leading}
      {children}
    </Link>
  );
}

/** An icon-only button: the label is its accessible name and tooltip. */
export function IconButton({
  label,
  icon,
  variant = "invisible",
  size = "md",
  className = "",
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { label: string; icon: ReactNode; variant?: ButtonVariant; size?: ButtonSize }) {
  const square = size === "sm" ? "w-7 px-0" : "w-8 px-0";
  return (
    <button aria-label={label} title={label} className={buttonClass(variant, size, `${square} text-muted hover:text-fg ${className}`)} {...props}>
      {icon}
    </button>
  );
}

/** Inline text link in the accent colour. */
export function TextLink({ className = "", ...props }: ComponentProps<typeof Link>) {
  return <Link className={`text-accent hover:underline ${className}`} {...props} />;
}

export type AnchorProps = AnchorHTMLAttributes<HTMLAnchorElement>;
