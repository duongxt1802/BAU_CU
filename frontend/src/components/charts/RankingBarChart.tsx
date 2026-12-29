import { Bar, BarChart, CartesianGrid, Cell, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { CandidateResult } from "../report-types";
import { ChartEmpty } from "./ChartStates";
import { ChartTooltip } from "./ChartTooltip";
import { useCompactChart, type ChartTheme } from "./chart-theme";
import { rankCandidates } from "./chart-transform";

export default function RankingBarChart({
  title,
  candidates,
  theme
}: {
  title: string;
  candidates: CandidateResult[];
  theme: ChartTheme;
}) {
  const compact = useCompactChart();
  const ranked = rankCandidates(candidates).map(item => ({
    ...item,
    barLabel: compact ? `${item.votes} · ${item.percentage}%` : `${item.votes} phiếu · ${item.percentage}%`
  }));
  if (ranked.length === 0) return <ChartEmpty message="Chưa có ứng viên để xếp hạng." />;
  if (ranked.every(item => item.votes === 0)) return <ChartEmpty message="Chưa có phiếu hợp lệ để so sánh ứng viên." />;

  const height = Math.max(240, ranked.length * 52);

  return (
    <div className="chart-panel">
      <div className="chart-panel-heading">
        <h4>Xếp hạng và so sánh số phiếu</h4>
        <p>Cột được sắp từ cao xuống thấp. Top 1 được tô đậm; nhãn cuối cột gồm số phiếu và tỷ lệ phiếu hợp lệ.</p>
      </div>
      <div style={{ width: "100%", height }}>
        <ResponsiveContainer>
          <BarChart data={ranked} layout="vertical" margin={{ top: 8, right: compact ? 96 : 148, left: 4, bottom: 8 }}>
            <CartesianGrid stroke={theme.grid} horizontal={false} />
            <XAxis type="number" allowDecimals={false} tick={{ fill: theme.muted, fontSize: 12 }} />
            <YAxis
              type="category"
              dataKey="fullName"
              width={compact ? 92 : 128}
              tick={{ fill: theme.ink, fontSize: compact ? 11 : 12 }}
            />
            <Tooltip
              content={({ active, payload }) => {
                const item = payload?.[0]?.payload as (typeof ranked)[number] | undefined;
                return (
                  <ChartTooltip
                    active={active}
                    theme={theme}
                    label={item ? `${item.fullName} (${item.candidateCode})` : title}
                    payload={item ? [{ name: "Số phiếu", value: item.votes, color: item.color, payload: item }] : []}
                    extra={() => item ? [
                      `Hạng ${item.rank}`,
                      `${item.percentage}% phiếu hợp lệ`,
                      item.isLeader ? "Đang dẫn đầu" : `Kém Top 1 ${item.gapVotes} phiếu · ${item.gapPercentagePoints} điểm %`
                    ] : []}
                  />
                );
              }}
            />
            <Bar dataKey="votes" radius={[0, 8, 8, 0]} maxBarSize={28}>
              {ranked.map(item => (
                <Cell key={item.id} fill={item.isLeader ? theme.leader : item.color} fillOpacity={item.isLeader ? 1 : 0.78} />
              ))}
              <LabelList dataKey="barLabel" position="right" fill={theme.ink} fontSize={compact ? 11 : 12} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
