import type { ReactNode } from "react";
import { getEnumDisplay, type StatusTone } from "./labels";

interface StatusBadgeProps {
  tone?: StatusTone;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}

export function StatusBadge({
  tone = "neutral",
  dot = false,
  children,
  className = "",
}: StatusBadgeProps) {
  return (
    <span className={`ui-badge ui-badge--${tone} ${className}`.trim()}>
      {dot && <span className="ui-badge-dot" />}
      {children}
    </span>
  );
}

interface EnumBadgeProps {
  value: string | null | undefined;
  dot?: boolean;
  className?: string;
}

export function EnumBadge({ value, dot = false, className = "" }: EnumBadgeProps) {
  const { label, tone } = getEnumDisplay(value);
  return (
    <StatusBadge tone={tone} dot={dot} className={className}>
      {label}
    </StatusBadge>
  );
}
