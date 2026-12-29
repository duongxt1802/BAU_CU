import type { LiveElectionMonitor } from "../report-types";
import { computeVoteMargin, formatRemainingTime } from "./chart-transform";

export default function KpiSummaryCards({ monitor, nowMs }: { monitor: LiveElectionMonitor; nowMs: number }) {
  const { summary, candidates, election } = monitor;
  const margin = computeVoteMargin(candidates);
  const remainingLabel = formatRemainingTime(election.status, election.endAt, nowMs);

  return (
    <div className="chart-kpi-grid">
      <article>
        <span>Cử tri đủ điều kiện / đã bỏ phiếu</span>
        <strong>{summary.eligibleCount} / {summary.participationCount}</strong>
        <small>{summary.notVotedCount} người chưa tham gia</small>
      </article>
      <article>
        <span>Tỷ lệ tham gia</span>
        <strong>{summary.turnoutPercentage}%</strong>
        <div className="chart-progress" aria-hidden="true">
          <i style={{ width: `${Math.min(summary.turnoutPercentage, 100)}%` }} />
        </div>
        <small>{summary.participationCount}/{summary.eligibleCount} lượt cử tri</small>
      </article>
      <article>
        <span>Thời gian còn lại</span>
        <strong className="chart-kpi-time">{remainingLabel}</strong>
        <small>{election.status === "CLOSED" ? "Kết quả đã có thể công bố nếu đủ điều kiện" : "Theo thời gian kết thúc của cuộc bầu cử"}</small>
      </article>
      <article>
        <span>Ứng viên đang dẫn đầu</span>
        {margin.leader ? (
          <>
            <strong className="chart-kpi-leader">{margin.leader.fullName}</strong>
            <small>
              {margin.leader.votes} phiếu · {margin.leader.percentage}% phiếu hợp lệ
              {margin.runnerUp
                ? margin.tied
                  ? ` · đang hòa với ${margin.runnerUp.fullName}`
                  : ` · hơn hạng 2 ${margin.gapVotes} phiếu (${margin.gapPercentagePoints} điểm %)`
                : ""}
            </small>
          </>
        ) : (
          <>
            <strong>Chưa có</strong>
            <small>Cuộc bầu cử chưa có ứng viên.</small>
          </>
        )}
      </article>
    </div>
  );
}
