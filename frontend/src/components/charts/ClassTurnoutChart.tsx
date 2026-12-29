import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { ClassTurnout } from "../report-types";
import { ChartEmpty } from "./ChartStates";
import { ChartTooltip } from "./ChartTooltip";
import type { ChartTheme } from "./chart-theme";

export default function ClassTurnoutChart({ rows, theme }: { rows: ClassTurnout[]; theme: ChartTheme }) {
  const [classId, setClassId] = useState("ALL");
  const filtered = useMemo(
    () => classId === "ALL" ? rows : rows.filter(item => (item.classId || "UNASSIGNED") === classId),
    [classId, rows]
  );

  if (rows.length === 0) return <ChartEmpty message="Chưa có dữ liệu cử tri theo lớp." />;

  return (
    <div className="chart-panel">
      <div className="chart-panel-heading chart-panel-heading-row">
        <div>
          <h4>Tỷ lệ tham gia theo lớp</h4>
          <p>Bộ lọc lớp chỉ áp dụng cho tỷ lệ cử tri, không chia phiếu ứng viên theo lớp để giữ phiếu kín.</p>
        </div>
        <label className="chart-filter">Lớp
          <select value={classId} onChange={event => setClassId(event.target.value)}>
            <option value="ALL">Tất cả lớp</option>
            {rows.map(item => (
              <option key={item.classId || "UNASSIGNED"} value={item.classId || "UNASSIGNED"}>
                {item.classCode} · {item.className}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div style={{ width: "100%", height: Math.max(220, filtered.length * 42) }}>
        <ResponsiveContainer>
          <BarChart data={filtered} layout="vertical" margin={{ top: 8, right: 24, left: 8, bottom: 8 }}>
            <CartesianGrid stroke={theme.grid} horizontal={false} />
            <XAxis type="number" domain={[0, 100]} tick={{ fill: theme.muted, fontSize: 12 }} />
            <YAxis type="category" dataKey="classCode" width={88} tick={{ fill: theme.ink, fontSize: 12 }} />
            <Tooltip
              content={({ active, payload }) => {
                const item = payload?.[0]?.payload as ClassTurnout | undefined;
                return (
                  <ChartTooltip
                    active={active}
                    theme={theme}
                    label={item ? `${item.classCode} · ${item.className}` : "Lớp"}
                    payload={item ? [{ name: "Tỷ lệ tham gia", value: `${item.turnoutPercentage}%`, color: theme.leader }] : []}
                    extra={() => item ? [`${item.participationCount}/${item.eligibleCount} đã bỏ phiếu`, `${item.notVotedCount} chưa tham gia`] : []}
                  />
                );
              }}
            />
            <Bar dataKey="turnoutPercentage" name="Tỷ lệ tham gia" fill={theme.leader} radius={[0, 8, 8, 0]} maxBarSize={22} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
