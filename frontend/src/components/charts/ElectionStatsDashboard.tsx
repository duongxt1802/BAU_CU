import { useRef, useState } from "react";
import type { LiveElectionMonitor } from "../report-types";
import BallotCompositionChart from "./BallotCompositionChart";
import ClassTurnoutChart from "./ClassTurnoutChart";
import { DashboardSkeleton } from "./ChartStates";
import KpiSummaryCards from "./KpiSummaryCards";
import RankingBarChart from "./RankingBarChart";
import VoteShareDonut from "./VoteShareDonut";
import VoteTimelineChart from "./VoteTimelineChart";
import { useChartTheme } from "./chart-theme";
import { computeVoteMargin } from "./chart-transform";
import { downloadCsv, downloadDashboardPng } from "./export-chart";
import "./charts.css";

export default function ElectionStatsDashboard({
  monitor,
  nowMs,
  loading
}: {
  monitor: LiveElectionMonitor | null;
  nowMs: number;
  loading?: boolean;
}) {
  const theme = useChartTheme();
  const dashboardRef = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");

  if (loading && !monitor) return <DashboardSkeleton />;
  if (!monitor) return null;

  const current = monitor;
  const margin = computeVoteMargin(current.candidates);
  const validVoteCount = current.summary.validVoteCount ?? Math.max(current.summary.ballotCount - (current.summary.blankCount || 0), 0);

  async function exportPng() {
    if (!dashboardRef.current) return;
    setExporting(true);
    setExportError("");
    try {
      await downloadDashboardPng(dashboardRef.current, `thong-ke-${current.election.title}.png`);
    } catch {
      setExportError("Không xuất được ảnh biểu đồ. Hãy thử lại.");
    } finally {
      setExporting(false);
    }
  }

  function exportCsv() {
    const rows = [
      ["Loại dữ liệu", "Nội dung", "Giá trị"],
      ["Cuộc bầu cử", "Tên", current.election.title],
      ["Tổng hợp", "Cử tri đủ điều kiện", String(current.summary.eligibleCount)],
      ["Tổng hợp", "Đã bỏ phiếu", String(current.summary.participationCount)],
      ["Tổng hợp", "Tỷ lệ tham gia", `${current.summary.turnoutPercentage}%`],
      ["Tổng hợp", "Phiếu hợp lệ", String(validVoteCount)],
      ["Tổng hợp", "Phiếu trắng", String(current.summary.blankCount || 0)],
      ["Tổng hợp", "Chưa tham gia", String(current.summary.notVotedCount)],
      ["Chênh lệch", "Top 1", margin.leader ? `${margin.leader.fullName} · ${margin.leader.votes} phiếu` : "Chưa có"],
      ["Chênh lệch", "Cách hạng 2", margin.runnerUp ? `${margin.gapVotes} phiếu · ${margin.gapPercentagePoints} điểm %` : "—"],
      [],
      ["Ứng viên", "Mã", "Họ tên", "Số phiếu", "Tỷ lệ phiếu hợp lệ", "Kém Top 1"]
    ];
    current.candidates.forEach(candidate => {
      const gap = Math.max((margin.leader?.votes || 0) - candidate.votes, 0);
      rows.push(["Ứng viên", candidate.candidateCode, candidate.fullName, String(candidate.votes), `${candidate.percentage}%`, `${gap} phiếu`]);
    });
    downloadCsv("thong-ke-bau-cu.csv", rows);
  }

  return (
    <div className="election-stats-dashboard" ref={dashboardRef}>
      <div className="chart-dashboard-heading">
        <div>
          <h4>Thống kê và biểu đồ kết quả</h4>
          <p>
            Số liệu tổng hợp, không hiện người đã chọn ứng viên nào.
            {margin.leader && margin.runnerUp
              ? margin.tied
                ? ` Hiện đang hòa giữa ${margin.leader.fullName} và ${margin.runnerUp.fullName}.`
                : ` ${margin.leader.fullName} đang hơn ${margin.runnerUp.fullName} ${margin.gapVotes} phiếu.`
              : ""}
          </p>
        </div>
        <div className="chart-dashboard-actions">
          <button type="button" className="secondary-button" onClick={exportCsv}>Xuất báo cáo CSV</button>
          <button type="button" className="secondary-button" disabled={exporting} onClick={() => void exportPng()}>
            {exporting ? "Đang xuất ảnh..." : "Tải ảnh biểu đồ (PNG)"}
          </button>
        </div>
      </div>
      {exportError && <div className="alert-error">{exportError}</div>}
      <KpiSummaryCards monitor={current} nowMs={nowMs} />
      <div className="chart-grid-2">
        <RankingBarChart title={current.election.title} candidates={current.candidates} theme={theme} />
        <VoteShareDonut title={current.election.title} candidates={current.candidates} validVoteCount={validVoteCount} theme={theme} />
      </div>
      <VoteTimelineChart monitor={current} theme={theme} />
      <BallotCompositionChart monitor={current} theme={theme} />
      <ClassTurnoutChart rows={current.classTurnout} theme={theme} />
    </div>
  );
}
