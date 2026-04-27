import { forwardRef, type InputHTMLAttributes } from "react";

export type InputProps = InputHTMLAttributes<HTMLInputElement> & {
  label?: string;
  hint?: string;
  errorText?: string;
};

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hint, errorText, className = "", id, ...rest },
  ref,
) {
  const inputId = id ?? rest.name;
  return (
    <div className="space-y-1.5">
      {label && (
        <label
          htmlFor={inputId}
          className="text-[11px] font-mono uppercase tracking-[0.14em] text-stone"
        >
          {label}
        </label>
      )}
      <input
        ref={ref}
        id={inputId}
        {...rest}
        className={`w-full px-4 py-3 rounded-[var(--radius-md)] bg-cream border text-coffee placeholder-muted text-base transition-all duration-200 focus:outline-none focus:border-coral focus:ring-2 focus:ring-coral/20 ${
          errorText ? "border-error" : "border-line-strong"
        } ${className}`}
      />
      {hint && !errorText && <p className="text-xs text-stone/80">{hint}</p>}
      {errorText && <p className="text-xs text-error">{errorText}</p>}
    </div>
  );
});
