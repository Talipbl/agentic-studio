import type { StatusTone } from "./labels";

interface MetricCardProps {
  label: string;
  value: string | number;
  sub?: string;
  tone?: StatusTone;
}

export function MetricCard({ label, value, sub, tone = "neutral" }: MetricCardProps) {
  return (
    <div className={`ui-metric-card ui-metric-card--${tone}`}>
      <span className="ui-metric-label">{label}</span>
      <span className="ui-metric-value">{value}</span>
      {sub && <span className="ui-metric-sub">{sub}</span>}
    </div>
  );
}
