import type { ChartTheme } from "./chart-theme";

type TooltipEntry = {
  name?: string;
  value?: number | string;
  color?: string;
  payload?: Record<string, unknown>;
};

export function ChartTooltip({
  active,
  payload,
  label,
  theme,
  extra
}: {
  active?: boolean;
  payload?: TooltipEntry[];
  label?: string;
  theme: ChartTheme;
  extra?: (entry: TooltipEntry) => string[];
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tooltip" style={{ background: theme.tooltipBg, borderColor: theme.tooltipBorder, color: theme.ink }}>
      {label && <strong>{label}</strong>}
      {payload.map(entry => (
        <div key={`${entry.name}-${entry.value}`}>
          <i style={{ background: entry.color || theme.leader }} />
          <span>{entry.name}: {entry.value}</span>
          {extra?.(entry).map(line => <small key={line}>{line}</small>)}
        </div>
      ))}
    </div>
  );
}
