import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { LiveElectionMonitor } from "../report-types";
import { ChartEmpty } from "./ChartStates";
import { ChartTooltip } from "./ChartTooltip";
import type { ChartTheme } from "./chart-theme";
import { buildBallotComposition, percentage } from "./chart-transform";

export default function BallotCompositionChart({ monitor, theme }: { monitor: LiveElectionMonitor; theme: ChartTheme }) {
  const slices = buildBallotComposition(monitor.summary);
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  if (total <= 0) return <ChartEmpty message="Chưa có cử tri để phân bổ phiếu hợp lệ, phiếu trắng và người chưa tham gia." />;

  const stacked = [{
    name: monitor.election.title,
    valid: slices[0].value,
    blank: slices[1].value,
    notVoted: slices[2].value
  }];

  return (
    <div className="chart-panel">
      <div className="chart-panel-heading">
        <h4>Phân bổ phiếu hợp lệ, phiếu trắng và chưa tham gia</h4>
        <p>So sánh ba nhóm trên cùng một thang: phiếu hợp lệ, phiếu trắng và cử tri chưa bỏ phiếu.</p>
      </div>
      <div style={{ width: "100%", height: 120 }}>
        <ResponsiveContainer>
          <BarChart data={stacked} layout="vertical" margin={{ top: 8, right: 12, left: 8, bottom: 8 }}>
            <CartesianGrid stroke={theme.grid} horizontal={false} />
            <XAxis type="number" allowDecimals={false} tick={{ fill: theme.muted, fontSize: 12 }} />
            <YAxis type="category" dataKey="name" width={0} tick={false} />
            <Tooltip
              content={({ active, payload }) => (
                <ChartTooltip
                  active={active}
                  theme={theme}
                  label="Cơ cấu cử tri và phiếu"
                  payload={(payload || []).map(entry => ({
                    name: String(entry.name),
                    value: Number(entry.value || 0),
                    color: String(entry.color || theme.leader)
                  }))}
                  extra={entry => [`${percentage(Number(entry.value || 0), total)}% trên tổng cử tri đủ điều kiện`]}
                />
              )}
            />
            <Bar dataKey="valid" name="Phiếu hợp lệ" stackId="compose" fill="#28c76f" />
            <Bar dataKey="blank" name="Phiếu trắng" stackId="compose" fill="#b9b6c3" />
            <Bar dataKey="notVoted" name="Chưa tham gia" stackId="compose" fill="#ff9f43" radius={[0, 8, 8, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ul className="chart-legend">
        {slices.map(slice => (
          <li key={slice.key}>
            <span className="chart-legend-static">
              <i style={{ background: slice.color }} />
              <span>{slice.label}</span>
              <strong>{slice.value} · {percentage(slice.value, total)}%</strong>
            </span>
          </li>
        ))}
      </ul>
      <div className="chart-compose-bars">
        {slices.map(slice => (
          <div key={slice.key}>
            <span>{slice.label}</span>
            <div className="chart-progress"><i style={{ width: `${percentage(slice.value, total)}%`, background: slice.color }} /></div>
          </div>
        ))}
      </div>
    </div>
  );
}
