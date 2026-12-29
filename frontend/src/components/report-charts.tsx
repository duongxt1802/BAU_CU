import {
  CANDIDATE_COLORS,
  LIVE_SERIES_COLORS,
  type CandidateResult,
  type LiveElectionMonitor,
  type LiveSimulationElection,
  type Slice
} from "./report-types";

export function downloadCsv(filename: string, rows: string[][]) {
  const escapeCsv = (value: unknown) => '"' + String(value ?? "").replace(/"/g, '""') + '"';
  const csv = "\uFEFF" + rows.map(row => row.map(escapeCsv).join(",")).join("\r\n");
  const blobUrl = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(blobUrl);
}

export function formatTickTime(value: string) {
  return new Date(value).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function DonutChart({ slices, centerLabel, centerValue, ariaLabel }: {
  slices: Slice[];
  centerLabel: string;
  centerValue: string;
  ariaLabel: string;
}) {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  return (
    <div className="report-donut">
      <svg viewBox="0 0 160 160" role="img" aria-label={ariaLabel}>
        <circle cx="80" cy="80" r={radius} fill="none" stroke="#eceaf3" strokeWidth="18" />
        {total > 0 && slices.filter(slice => slice.value > 0).map(slice => {
          const length = (slice.value / total) * circumference;
          const circle = (
            <circle
              key={slice.label}
              cx="80"
              cy="80"
              r={radius}
              fill="none"
              stroke={slice.color}
              strokeWidth="18"
              strokeDasharray={`${length} ${circumference - length}`}
              strokeDashoffset={-offset}
              strokeLinecap="butt"
              transform="rotate(-90 80 80)"
            />
          );
          offset += length;
          return circle;
        })}
        <text x="80" y="76" textAnchor="middle" className="report-donut-value">{centerValue}</text>
        <text x="80" y="96" textAnchor="middle" className="report-donut-label">{centerLabel}</text>
      </svg>
      <ul className="report-legend">
        {slices.map(slice => (
          <li key={slice.label}>
            <i style={{ background: slice.color }} />
            <span>{slice.label}</span>
            <strong>{slice.value}{total > 0 ? ` · ${((slice.value / total) * 100).toFixed(1)}%` : ""}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BarList({ items, ariaLabel, scaleMax }: {
  items: Array<{ label: string; value: number; detail: string; color?: string }>;
  ariaLabel: string;
  scaleMax?: number;
}) {
  const max = scaleMax ?? Math.max(...items.map(item => item.value), 0);
  return (
    <div className="report-bars" role="img" aria-label={ariaLabel}>
      {items.map(item => (
        <div className="report-bar-row" key={item.label}>
          <div>
            <span>{item.label}</span>
            <strong>{item.detail}</strong>
          </div>
          <div className="report-bar-track">
            <i style={{ width: `${max > 0 ? Math.min(100, (item.value / max) * 100) : 0}%`, background: item.color || "#7367f0" }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function CandidateShareCharts({ title, candidates, ballotCount }: {
  title: string;
  candidates: CandidateResult[];
  ballotCount: number;
}) {
  if (candidates.length === 0) return <div className="empty-state">Cuộc bầu cử không có ứng viên.</div>;
  return (
    <>
      <DonutChart
        slices={candidates.map((candidate, index) => ({
          label: `${candidate.fullName} (${candidate.candidateCode})`,
          value: candidate.votes,
          color: CANDIDATE_COLORS[index % CANDIDATE_COLORS.length]
        }))}
        centerValue={String(ballotCount)}
        centerLabel="phiếu đã ghi"
        ariaLabel={`Tỷ lệ phiếu theo ứng viên của ${title}`}
      />
      <BarList
        ariaLabel={`Biểu đồ số phiếu theo ứng viên của ${title}`}
        scaleMax={Math.max(ballotCount, 1)}
        items={candidates.map((candidate, index) => ({
          label: `${candidate.fullName} (${candidate.candidateCode})`,
          value: candidate.votes,
          detail: `${candidate.votes} phiếu · ${candidate.percentage}%`,
          color: CANDIDATE_COLORS[index % CANDIDATE_COLORS.length]
        }))}
      />
    </>
  );
}

export function CandidateTrendChart({ monitor }: { monitor: LiveElectionMonitor }) {
  const history = (monitor.simulation.history || []).filter(point => (point.candidates || []).length > 0);
  const width = 640;
  const height = 240;
  const pad = { top: 18, right: 18, bottom: 36, left: 42 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const maxVotes = Math.max(...history.flatMap(point => (point.candidates || []).map(item => item.votes)), 1);
  const times = history.map(point => new Date(point.at).getTime());
  const minTime = times.length ? Math.min(...times) : Date.now();
  const maxTime = times.length ? Math.max(...times) : Date.now();
  const timeSpan = Math.max(maxTime - minTime, 1);

  function xOf(at: string) {
    return pad.left + ((new Date(at).getTime() - minTime) / timeSpan) * plotWidth;
  }
  function yOf(value: number) {
    return pad.top + plotHeight - (value / maxVotes) * plotHeight;
  }

  if (history.length === 0) {
    return <div className="empty-state">Chưa có lịch sử biến động phiếu theo ứng viên.</div>;
  }

  return (
    <svg className="live-line-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Biến động phiếu ứng viên của ${monitor.election.title}`}>
      {[0, 0.5, 1].map(ratio => {
        const y = pad.top + plotHeight - ratio * plotHeight;
        return (
          <g key={ratio}>
            <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} stroke="#eceaf3" />
            <text x={pad.left - 8} y={y + 4} textAnchor="end" className="live-chart-axis">{Math.round(maxVotes * ratio)}</text>
          </g>
        );
      })}
      {monitor.candidates.map((candidate, index) => {
        const color = CANDIDATE_COLORS[index % CANDIDATE_COLORS.length];
        const path = history.map((point, pointIndex) => {
          const votes = point.candidates?.find(item => item.id === candidate.id)?.votes ?? 0;
          return `${pointIndex === 0 ? "M" : "L"} ${xOf(point.at).toFixed(1)} ${yOf(votes).toFixed(1)}`;
        }).join(" ");
        return <path key={candidate.id} d={path} fill="none" stroke={color} strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />;
      })}
      <text x={pad.left} y={height - 10} className="live-chart-axis">{formatTickTime(new Date(minTime).toISOString())}</text>
      <text x={width - pad.right} y={height - 10} textAnchor="end" className="live-chart-axis">{formatTickTime(new Date(maxTime).toISOString())}</text>
    </svg>
  );
}

export function LiveBallotChart({ elections }: { elections: LiveSimulationElection[] }) {
  const series = elections.map((election, index) => ({
    id: election.id,
    title: election.title,
    color: LIVE_SERIES_COLORS[index % LIVE_SERIES_COLORS.length],
    points: (election.simulation.history || []).length > 0
      ? election.simulation.history
      : [{ at: new Date().toISOString(), ballotCount: election.ballotCount, participationCount: election.participationCount, addedBallots: 0 }]
  }));
  const allPoints = series.flatMap(item => item.points);
  const width = 640;
  const height = 240;
  const pad = { top: 18, right: 18, bottom: 36, left: 42 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const maxBallots = Math.max(...allPoints.map(point => point.ballotCount), 1);
  const times = allPoints.map(point => new Date(point.at).getTime());
  const minTime = Math.min(...times);
  const maxTime = Math.max(...times);
  const timeSpan = Math.max(maxTime - minTime, 1);

  function xOf(at: string) {
    return pad.left + ((new Date(at).getTime() - minTime) / timeSpan) * plotWidth;
  }
  function yOf(value: number) {
    return pad.top + plotHeight - (value / maxBallots) * plotHeight;
  }

  if (allPoints.length === 0) return <div className="empty-state">Chưa có dữ liệu biến động.</div>;

  return (
    <>
      <svg className="live-line-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Biểu đồ biến động tổng số phiếu theo thời gian">
        {[0, 0.5, 1].map(ratio => {
          const y = pad.top + plotHeight - ratio * plotHeight;
          const value = Math.round(maxBallots * ratio);
          return (
            <g key={ratio}>
              <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} stroke="#eceaf3" />
              <text x={pad.left - 8} y={y + 4} textAnchor="end" className="live-chart-axis">{value}</text>
            </g>
          );
        })}
        {series.map(item => {
          const path = item.points.map((point, index) => `${index === 0 ? "M" : "L"} ${xOf(point.at).toFixed(1)} ${yOf(point.ballotCount).toFixed(1)}`).join(" ");
          return (
            <g key={item.id}>
              <path d={path} fill="none" stroke={item.color} strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
              {item.points.map(point => (
                <circle key={`${item.id}-${point.at}`} cx={xOf(point.at)} cy={yOf(point.ballotCount)} r="3.5" fill={item.color} />
              ))}
            </g>
          );
        })}
        <text x={pad.left} y={height - 10} className="live-chart-axis">{formatTickTime(new Date(minTime).toISOString())}</text>
        <text x={width - pad.right} y={height - 10} textAnchor="end" className="live-chart-axis">{formatTickTime(new Date(maxTime).toISOString())}</text>
      </svg>
      <ul className="report-legend">
        {series.map(item => (
          <li key={item.id}>
            <i style={{ background: item.color }} />
            <span>{item.title}</span>
            <strong>{item.points[item.points.length - 1]?.ballotCount ?? 0} phiếu</strong>
          </li>
        ))}
      </ul>
    </>
  );
}
