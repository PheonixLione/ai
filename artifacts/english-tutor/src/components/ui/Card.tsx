import { type HTMLAttributes, type ReactNode } from "react";

type CardProps = HTMLAttributes<HTMLDivElement> & {
  children: ReactNode;
  /** Adds extra accent border for hero/featured cards. */
  accent?: boolean;
};

export function Card({ children, accent, className = "", ...rest }: CardProps) {
  return (
    <div
      {...rest}
      className={`bg-cream border ${accent ? "border-coral/40" : "border-line"} rounded-[var(--radius-lg)] ${className}`}
    >
      {children}
    </div>
  );
}

export function CardHeader({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`px-5 py-4 border-b border-line ${className}`}>{children}</div>;
}

export function CardBody({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`px-5 py-4 ${className}`}>{children}</div>;
}
