import { useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import type { LiveElectionMonitor } from "../report-types";
import { ChartEmpty } from "./ChartStates";
import { ChartTooltip } from "./ChartTooltip";
import type { ChartTheme } from "./chart-theme";
import { rankCandidates, timelineChartRows } from "./chart-transform";

export default function VoteTimelineChart({ monitor, theme }: { monitor: LiveElectionMonitor; theme: ChartTheme }) {
  const [mode, setMode] = useState<"interval" | "cumulative">("cumulative");
  const ranked = rankCandidates(monitor.candidates);
  const { timeline, rows } = timelineChartRows(monitor, mode);

  if (rows.length === 0) {
    return <ChartEmpty message="Chưa có mốc thời gian bỏ phiếu để vẽ diễn biến." />;
  }

  return (
    <div className="chart-panel">
      <div className="chart-panel-heading chart-panel-heading-row">
        <div>
          <h4>Diễn biến bỏ phiếu theo thời gian</h4>
          <p>
            {timeline.source === "BALLOT_CREATED_AT"
              ? `Gom phiếu theo khung ${timeline.bucketMinutes} phút, dựa trên thời điểm ghi nhận lá phiếu.`
              : "Đang dùng lịch sử theo dõi vì chưa có chuỗi thời gian từ máy chủ."}
          </p>
        </div>
        <div className="chart-toggle" role="group" aria-label="Chế độ biểu đồ thời gian">
          <button type="button" className={mode === "interval" ? "is-active" : ""} onClick={() => setMode("interval")}>Lượt vote theo khung giờ</button>
          <button type="button" className={mode === "cumulative" ? "is-active" : ""} onClick={() => setMode("cumulative")}>Lũy kế theo thời gian</button>
        </div>
      </div>
      <div style={{ width: "100%", height: 280 }}>
        <ResponsiveContainer>
          {mode === "cumulative" ? (
            <AreaChart data={rows} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
              <CartesianGrid stroke={theme.grid} />
              <XAxis dataKey="label" tick={{ fill: theme.muted, fontSize: 11 }} minTickGap={24} />
              <YAxis allowDecimals={false} tick={{ fill: theme.muted, fontSize: 12 }} />
              <Tooltip content={<ChartTooltip theme={theme} />} />
              <Legend />
              {ranked.map(candidate => (
                <Area
                  key={candidate.id}
                  type="monotone"
                  dataKey={candidate.id}
                  name={candidate.fullName}
                  stroke={candidate.isLeader ? theme.leader : candidate.color}
                  fill={candidate.isLeader ? theme.leader : candidate.color}
                  fillOpacity={0.16}
                  strokeWidth={candidate.isLeader ? 3 : 2}
                />
              ))}
            </AreaChart>
          ) : (
            <BarChart data={rows} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
              <CartesianGrid stroke={theme.grid} />
              <XAxis dataKey="label" tick={{ fill: theme.muted, fontSize: 11 }} minTickGap={24} />
              <YAxis allowDecimals={false} tick={{ fill: theme.muted, fontSize: 12 }} />
              <Tooltip content={<ChartTooltip theme={theme} />} />
              <Legend />
              {ranked.map(candidate => (
                <Bar
                  key={candidate.id}
                  dataKey={candidate.id}
                  name={candidate.fullName}
                  stackId="votes"
                  fill={candidate.isLeader ? theme.leader : candidate.color}
                />
              ))}
              <Bar dataKey="blank" name="Phiếu trắng" stackId="votes" fill={theme.blank} />
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
    </div>
  );
}
