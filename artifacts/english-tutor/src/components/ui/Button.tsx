import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

type Variant = "primary" | "secondary" | "ghost" | "outline" | "soft" | "danger";
type Size = "sm" | "md" | "lg";

const base =
  "inline-flex items-center justify-center gap-2 font-sans font-semibold transition-all duration-200 active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed select-none";

const sizeClasses: Record<Size, string> = {
  sm: "px-3 py-2 text-sm rounded-[var(--radius-sm)] min-h-[36px]",
  md: "px-5 py-3 text-sm rounded-[var(--radius-md)] min-h-[44px]",
  lg: "px-6 py-4 text-base rounded-[9999px] min-h-[52px]",
};

const variantClasses: Record<Variant, string> = {
  primary:
    "bg-coral text-bone hover:bg-coral-strong shadow-lg shadow-coral/25 dark:shadow-coral/15",
  secondary:
    "bg-coffee text-bone hover:opacity-90 shadow-md shadow-coffee/15",
  ghost:
    "bg-transparent text-coffee/80 hover:text-coffee hover:bg-line/40",
  outline:
    "bg-transparent text-coffee border border-line hover:bg-line/30",
  soft:
    "bg-cream text-coffee border border-line hover:border-coral/40",
  danger:
    "bg-error text-bone hover:opacity-90 shadow-lg shadow-error/20",
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  fullWidth?: boolean;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "primary",
    size = "md",
    loading = false,
    leftIcon,
    rightIcon,
    fullWidth,
    className = "",
    disabled,
    children,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={`${base} ${sizeClasses[size]} ${variantClasses[variant]} ${fullWidth ? "w-full" : ""} ${className}`}
      {...rest}
    >
      {loading ? (
        <span className="inline-block w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
      ) : leftIcon}
      {children}
      {!loading && rightIcon}
    </button>
  );
});
