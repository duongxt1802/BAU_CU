import { useMemo, useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import type { CandidateResult } from "../report-types";
import { ChartEmpty } from "./ChartStates";
import { ChartTooltip } from "./ChartTooltip";
import type { ChartTheme } from "./chart-theme";
import { rankCandidates } from "./chart-transform";

export default function VoteShareDonut({
  title,
  candidates,
  validVoteCount,
  theme
}: {
  title: string;
  candidates: CandidateResult[];
  validVoteCount: number;
  theme: ChartTheme;
}) {
  const ranked = rankCandidates(candidates);
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const visible = useMemo(
    () => ranked.filter(item => !hiddenIds.includes(item.id) && item.votes > 0),
    [hiddenIds, ranked]
  );
  const visibleTotal = visible.reduce((sum, item) => sum + item.votes, 0);

  if (ranked.length === 0) return <ChartEmpty message="Chưa có ứng viên để vẽ cơ cấu phiếu." />;
  if (validVoteCount <= 0) return <ChartEmpty message="Chưa có phiếu hợp lệ để tính tỷ trọng." />;

  return (
    <div className="chart-panel">
      <div className="chart-panel-heading">
        <h4>Cơ cấu tỷ lệ phiếu bầu</h4>
        <p>Tỷ trọng tính trên phiếu hợp lệ. Bấm chú thích để ẩn hoặc hiện từng ứng viên.</p>
      </div>
      <div className="chart-donut-layout">
        <div className="chart-donut-plot">
          <ResponsiveContainer width="100%" height={220}>
            <PieChart>
              <Pie
                data={visible}
                dataKey="votes"
                nameKey="fullName"
                innerRadius={68}
                outerRadius={96}
                paddingAngle={2}
                stroke={theme.card}
              >
                {visible.map(item => <Cell key={item.id} fill={item.isLeader ? theme.leader : item.color} />)}
              </Pie>
              <Tooltip
                content={({ active, payload }) => {
                  const item = payload?.[0]?.payload as (typeof ranked)[number] | undefined;
                  return (
                    <ChartTooltip
                      active={active}
                      theme={theme}
                      label={item ? `${item.fullName} (${item.candidateCode})` : title}
                      payload={item ? [{ name: "Số phiếu", value: item.votes, color: item.color }] : []}
                      extra={() => item ? [`${item.percentage}% phiếu hợp lệ`, item.isLeader ? "Top 1" : `Kém Top 1 ${item.gapVotes} phiếu`] : []}
                    />
                  );
                }}
              />
            </PieChart>
          </ResponsiveContainer>
          <div className="chart-donut-center">
            <strong>{visibleTotal}</strong>
            <span>phiếu hợp lệ</span>
          </div>
        </div>
        <ul className="chart-legend">
          {ranked.map(item => {
            const hidden = hiddenIds.includes(item.id);
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className={hidden ? "is-hidden" : ""}
                  onClick={() => setHiddenIds(current => hidden ? current.filter(id => id !== item.id) : [...current, item.id])}
                >
                  <i style={{ background: item.isLeader ? theme.leader : item.color }} />
                  <span>{item.fullName} ({item.candidateCode})</span>
                  <strong>{item.votes} · {item.percentage}%</strong>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
