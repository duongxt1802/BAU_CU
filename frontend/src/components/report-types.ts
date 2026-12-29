export { STATUS_LABELS, TYPE_LABELS } from "../election-labels";

export const STATUS_COLORS: Record<string, string> = {
  DRAFT: "#ff9f43",
  SCHEDULED: "#00cfe8",
  OPEN: "#28c76f",
  CLOSED: "#7367f0"
};

export const TYPE_COLORS = ["#7367f0", "#00cfe8", "#28c76f", "#ff9f43", "#ea5455", "#5d596c"];
export const CANDIDATE_COLORS = ["#7367f0", "#28c76f", "#00cfe8", "#ff9f43", "#ea5455", "#9e95f5"];
export const LIVE_SERIES_COLORS = ["#28c76f", "#7367f0", "#00cfe8", "#ff9f43", "#ea5455"];

export type ClassTurnout = {
  classId: string | null;
  classCode: string;
  className: string;
  eligibleCount: number;
  participationCount: number;
  notVotedCount: number;
  turnoutPercentage: number;
};

export type ElectionAnalytics = {
  id: string;
  title: string;
  status: string;
  electionType: string;
  startAt?: string;
  endAt?: string;
  candidateCount: number;
  eligibleCount: number;
  participationCount: number;
  ballotCount: number;
  notVotedCount: number;
  turnoutPercentage: number | null;
  turnoutReady: boolean;
  classTurnout: ClassTurnout[];
};

export type AnalyticsPayload = {
  overview: {
    electionCount: number;
    studentCount: number;
    candidateCount: number;
    classCount: number;
    statusCounts: Record<string, number>;
    typeCounts: Record<string, number>;
    turnoutElectionCount: number;
    activeEligibleSlots: number;
    activeParticipationSlots: number;
    activeNotVotedSlots: number;
    activeTurnoutPercentage: number;
    studentsParticipatedAtLeastOnce: number;
    studentCoveragePercentage: number;
  };
  elections: ElectionAnalytics[];
  classes: Array<{
    classId: string | null;
    classCode: string;
    className: string;
    studentCount: number;
    eligibleSlots: number;
    participationSlots: number;
    notVotedSlots: number;
    turnoutPercentage: number;
  }>;
};

export type LiveBallotHistoryPoint = {
  at: string;
  ballotCount: number;
  participationCount: number;
  addedBallots: number;
  blankCount?: number;
  candidates?: Array<{ id: string; votes: number }>;
};

export type LiveSimulationState = {
  running: boolean;
  completed: boolean;
  nextTickAt: string | null;
  lastTickAt: string | null;
  lastAddedBallots: number;
  secondsUntilNextTick: number | null;
  history: LiveBallotHistoryPoint[];
};

export type LiveSimulationElection = {
  id: string;
  title: string;
  status: string;
  eligibleCount: number;
  participationCount: number;
  ballotCount: number;
  notVotedCount: number;
  abstainedCount?: number;
  remainingCount?: number;
  turnoutPercentage: number;
  simulation: LiveSimulationState;
};

export const BLANK_VOTE_ID = "__BLANK__";

export type LiveSimulationPayload = {
  enabled: boolean;
  intervalSeconds: { min: number; max: number };
  elections: LiveSimulationElection[];
};

export type CandidateResult = {
  id: string;
  candidateCode: string;
  fullName: string;
  votes: number;
  percentage: number;
};

export type VoteTimelinePoint = {
  at: string;
  intervalBallots: number;
  cumulativeBallots: number;
  intervalValidVotes: number;
  cumulativeValidVotes: number;
  intervalBlankVotes: number;
  cumulativeBlankVotes: number;
  candidates: Array<{ id: string; intervalVotes: number; cumulativeVotes: number }>;
};

export type VoteTimeline = {
  bucketMinutes: number;
  source: "BALLOT_CREATED_AT" | "SIMULATION_HISTORY";
  points: VoteTimelinePoint[];
};

export type LiveElectionMonitor = {
  election: { id: string; title: string; status: string; electionType: string; startAt?: string; endAt?: string };
  summary: {
    eligibleCount: number;
    participationCount: number;
    notVotedCount: number;
    abstainedCount?: number;
    remainingCount?: number;
    ballotCount: number;
    blankCount?: number;
    validVoteCount?: number;
    turnoutPercentage: number;
  };
  candidates: CandidateResult[];
  classTurnout: ClassTurnout[];
  voteTimeline?: VoteTimeline;
  simulation: LiveSimulationState;
};

export type ElectionResults = {
  election: { id: string; title: string; status: string; startAt?: string; endAt?: string };
  summary: {
    eligibleCount: number;
    participationCount: number;
    totalVotes: number;
    blankCount?: number;
    validVoteCount?: number;
    turnoutPercentage: number;
  };
  candidates: CandidateResult[];
};

export type Slice = { label: string; value: number; color: string };
