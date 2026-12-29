import { CANDIDATE_COLORS, type CandidateResult, type LiveElectionMonitor, type VoteTimeline, type VoteTimelinePoint } from "../report-types";

export type RankedCandidate = CandidateResult & {
  rank: number;
  color: string;
  gapVotes: number;
  gapPercentagePoints: number;
  isLeader: boolean;
};

export type VoteMargin = {
  leader: RankedCandidate | null;
  runnerUp: RankedCandidate | null;
  gapVotes: number;
  gapPercentagePoints: number;
  tied: boolean;
};

export function percentage(part: number, total: number) {
  return total > 0 ? Number(((part / total) * 100).toFixed(2)) : 0;
}

export function rankCandidates(candidates: CandidateResult[]): RankedCandidate[] {
  const sorted = [...candidates].sort((left, right) => right.votes - left.votes || left.candidateCode.localeCompare(right.candidateCode, "vi"));
  const topVotes = sorted[0]?.votes ?? 0;
  const topPercentage = sorted[0]?.percentage ?? 0;
  return sorted.map((candidate, index) => ({
    ...candidate,
    rank: index + 1,
    color: CANDIDATE_COLORS[index % CANDIDATE_COLORS.length],
    gapVotes: Math.max(topVotes - candidate.votes, 0),
    gapPercentagePoints: Number(Math.max(topPercentage - candidate.percentage, 0).toFixed(2)),
    isLeader: candidate.votes === topVotes && topVotes > 0
  }));
}

export function computeVoteMargin(candidates: CandidateResult[]): VoteMargin {
  const ranked = rankCandidates(candidates);
  const leader = ranked[0] ?? null;
  const runnerUp = ranked[1] ?? null;
  const gapVotes = leader && runnerUp ? Math.max(leader.votes - runnerUp.votes, 0) : leader?.votes ?? 0;
  const gapPercentagePoints = leader && runnerUp
    ? Number(Math.max(leader.percentage - runnerUp.percentage, 0).toFixed(2))
    : leader?.percentage ?? 0;
  return {
    leader,
    runnerUp,
    gapVotes,
    gapPercentagePoints,
    tied: Boolean(leader && runnerUp && leader.votes === runnerUp.votes)
  };
}

export function formatRemainingTime(status: string, endAt: string | undefined, nowMs: number) {
  if (status === "CLOSED") return "Đã kết thúc";
  if (status === "DRAFT" || status === "SCHEDULED") return "Chưa mở nhận phiếu";
  if (!endAt) return status === "OPEN" ? "Đang mở" : "Không xác định";
  const remainingMs = new Date(endAt).getTime() - nowMs;
  if (remainingMs <= 0) return "Đã hết thời gian nhận phiếu";
  const totalMinutes = Math.floor(remainingMs / 60_000);
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days} ngày ${hours} giờ`;
  if (hours > 0) return `${hours} giờ ${minutes} phút`;
  return `${minutes} phút`;
}

export function buildBallotComposition(summary: LiveElectionMonitor["summary"]) {
  const valid = summary.validVoteCount ?? Math.max(summary.ballotCount - (summary.blankCount || 0), 0);
  const blank = summary.blankCount || 0;
  const notVoted = summary.notVotedCount;
  return [
    { key: "valid", label: "Phiếu hợp lệ", value: valid, color: "#28c76f" },
    { key: "blank", label: "Phiếu trắng", value: blank, color: "#b9b6c3" },
    { key: "notVoted", label: "Chưa tham gia", value: notVoted, color: "#ff9f43" }
  ];
}

function timelineFromSimulationHistory(monitor: LiveElectionMonitor): VoteTimeline {
  // API mới trả voteTimeline theo createdAt của lá phiếu.
  // Nếu bản Backend cũ chưa có trường này, hàm đổi lịch sử giả lập sẵn có sang cùng cấu trúc.
  // Không tạo số phiếu giả: chỉ dùng các mốc đã ghi trên monitor.
  const history = monitor.simulation.history || [];
  const points: VoteTimelinePoint[] = history.map((point, index) => {
    const previous = history[index - 1];
    return {
      at: point.at,
      intervalBallots: point.addedBallots,
      cumulativeBallots: point.ballotCount,
      intervalValidVotes: Math.max(point.ballotCount - (point.blankCount || 0) - ((previous?.ballotCount || 0) - (previous?.blankCount || 0)), 0),
      cumulativeValidVotes: Math.max(point.ballotCount - (point.blankCount || 0), 0),
      intervalBlankVotes: Math.max((point.blankCount || 0) - (previous?.blankCount || 0), 0),
      cumulativeBlankVotes: point.blankCount || 0,
      candidates: monitor.candidates.map(candidate => {
        const votes = point.candidates?.find(item => item.id === candidate.id)?.votes ?? 0;
        const previousVotes = previous?.candidates?.find(item => item.id === candidate.id)?.votes ?? 0;
        return {
          id: candidate.id,
          intervalVotes: Math.max(votes - previousVotes, 0),
          cumulativeVotes: votes
        };
      })
    };
  });
  return { bucketMinutes: 1, source: "SIMULATION_HISTORY", points };
}

export function resolveVoteTimeline(monitor: LiveElectionMonitor): VoteTimeline {
  if (monitor.voteTimeline && monitor.voteTimeline.points.length > 0) return monitor.voteTimeline;
  return timelineFromSimulationHistory(monitor);
}

export function formatTimelineTick(value: string, bucketMinutes: number) {
  const date = new Date(value);
  if (bucketMinutes >= 60) {
    return date.toLocaleString("vi-VN", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }
  return date.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
}

export function timelineChartRows(monitor: LiveElectionMonitor, mode: "interval" | "cumulative") {
  const timeline = resolveVoteTimeline(monitor);
  return {
    timeline,
    rows: timeline.points.map(point => {
      const row: Record<string, string | number> = {
        at: point.at,
        label: formatTimelineTick(point.at, timeline.bucketMinutes),
        blank: mode === "interval" ? point.intervalBlankVotes : point.cumulativeBlankVotes,
        total: mode === "interval" ? point.intervalBallots : point.cumulativeBallots
      };
      for (const candidate of point.candidates) {
        row[candidate.id] = mode === "interval" ? candidate.intervalVotes : candidate.cumulativeVotes;
      }
      return row;
    })
  };
}
