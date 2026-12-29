import { useEffect, useMemo, useState } from "react";
import ElectionAuditPanel from "./ElectionAuditPanel";
import ElectionStatsDashboard from "./charts/ElectionStatsDashboard";
import {
  BarList,
  DonutChart,
  downloadCsv,
  LiveBallotChart
} from "./report-charts";
import {
  STATUS_COLORS,
  STATUS_LABELS,
  TYPE_COLORS,
  TYPE_LABELS,
  type AnalyticsPayload,
  type ElectionResults,
  type LiveElectionMonitor,
  type LiveSimulationPayload
} from "./report-types";
import "./ReportsAnalytics.css";
import { API_URL } from "../config";

export default function ReportsAnalytics({
  token,
  resultElectionId,
  electionResults,
  resultsLoading,
  onSelectResultElection
}: {
  token: string;
  resultElectionId: string;
  electionResults: ElectionResults | null;
  resultsLoading: boolean;
  onSelectResultElection: (electionId: string) => void;
}) {
  const [analytics, setAnalytics] = useState<AnalyticsPayload | null>(null);
  const [liveSimulation, setLiveSimulation] = useState<LiveSimulationPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [liveError, setLiveError] = useState("");
  const [simulationBusyId, setSimulationBusyId] = useState("");
  const [monitorElectionId, setMonitorElectionId] = useState("");
  const [liveMonitor, setLiveMonitor] = useState<LiveElectionMonitor | null>(null);
  const [monitorLoading, setMonitorLoading] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [compareType, setCompareType] = useState("ALL");
  const [compareStatus, setCompareStatus] = useState("ALL");

  async function loadAnalytics(silent = false) {
    if (!silent) {
      setLoading(true);
      setError("");
    }
    try {
      const response = await fetch(`${API_URL}/api/elections/analytics`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "Không tải được dữ liệu báo cáo.");
      setAnalytics(payload.data);
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : "Không tải được dữ liệu báo cáo.");
    } finally {
      if (!silent) setLoading(false);
    }
  }

  async function loadLiveSimulation() {
    try {
      const response = await fetch(`${API_URL}/api/elections/live-simulation`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "Không tải được dữ liệu giả lập trực tiếp.");
      setLiveSimulation(payload.data);
      setLiveError("");
    } catch (err) {
      setLiveError(err instanceof Error ? err.message : "Không tải được dữ liệu giả lập trực tiếp.");
    }
  }

  async function loadLiveMonitor(electionId: string, silent = false) {
    if (!electionId) {
      setLiveMonitor(null);
      setMonitorLoading(false);
      return;
    }
    if (!silent) setMonitorLoading(true);
    try {
      const response = await fetch(`${API_URL}/api/elections/${electionId}/live-monitor`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "Không tải được số liệu theo dõi cuộc bầu cử.");
      setLiveMonitor(payload.data);
    } catch (err) {
      setLiveError(err instanceof Error ? err.message : "Không tải được số liệu theo dõi cuộc bầu cử.");
    } finally {
      if (!silent) setMonitorLoading(false);
    }
  }

  async function changeSimulation(electionId: string, action: "start" | "stop" | "reset") {
    setSimulationBusyId(electionId);
    try {
      const response = await fetch(`${API_URL}/api/elections/${electionId}/simulation/${action}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` }
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.message || "Không cập nhật được giả lập bỏ phiếu.");
      setLiveSimulation(payload.data);
      setLiveError("");
      setMonitorElectionId(electionId);
      await loadAnalytics(true);
      await loadLiveMonitor(electionId);
    } catch (err) {
      setLiveError(err instanceof Error ? err.message : "Không cập nhật được giả lập bỏ phiếu.");
    } finally {
      setSimulationBusyId("");
    }
  }

  async function selectElection(electionId: string, startSimulation = false) {
    setMonitorElectionId(electionId);
    const selected = analytics?.elections.find(item => item.id === electionId);
    if (selected?.status === "CLOSED") onSelectResultElection(electionId);
    if (!startSimulation || selected?.status !== "OPEN") return;
    if (liveSimulation && !liveSimulation.enabled) return;
    const live = liveSimulation?.elections.find(item => item.id === electionId);
    if (live?.simulation.running || live?.simulation.completed) return;
    await changeSimulation(electionId, "start");
  }

  useEffect(() => {
    void loadAnalytics();
    void loadLiveSimulation();
  }, [token]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void loadLiveSimulation();
      void loadAnalytics(true);
      if (monitorElectionId) void loadLiveMonitor(monitorElectionId, true);
    };
    const poll = window.setInterval(refresh, 2_000);
    const clock = window.setInterval(() => setNowMs(Date.now()), 1_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(clock);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [token, monitorElectionId]);

  useEffect(() => {
    setLiveMonitor(null);
    void loadLiveMonitor(monitorElectionId);
  }, [token, monitorElectionId]);

  const closedElections = analytics?.elections.filter(item => item.status === "CLOSED") || [];
  const turnoutElections = (analytics?.elections.filter(item => item.turnoutReady) || []).filter(item => {
    if (compareType !== "ALL" && item.electionType !== compareType) return false;
    if (compareStatus !== "ALL" && item.status !== compareStatus) return false;
    return true;
  });
  const firstClosedElectionId = closedElections[0]?.id || "";

  useEffect(() => {
    if (!analytics) return;
    if (!resultElectionId && firstClosedElectionId) onSelectResultElection(firstClosedElectionId);
    if (!monitorElectionId) {
      const preferred = liveSimulation?.elections[0]?.id
        || analytics.elections.find(item => item.status === "OPEN")?.id
        || analytics.elections.find(item => item.status === "CLOSED")?.id;
      if (preferred) setMonitorElectionId(preferred);
    }
  }, [analytics, firstClosedElectionId, liveSimulation, monitorElectionId, onSelectResultElection, resultElectionId]);

  const statusSlices = useMemo(() => {
    const counts = analytics?.overview.statusCounts || {};
    return Object.keys(STATUS_LABELS).map(status => ({
      label: STATUS_LABELS[status],
      value: counts[status] || 0,
      color: STATUS_COLORS[status]
    }));
  }, [analytics]);

  const typeSlices = useMemo(() => {
    const counts = analytics?.overview.typeCounts || {};
    return Object.keys(TYPE_LABELS)
      .map((type, index) => ({
        label: TYPE_LABELS[type],
        value: counts[type] || 0,
        color: TYPE_COLORS[index % TYPE_COLORS.length]
      }))
      .filter(slice => slice.value > 0);
  }, [analytics]);

  if (loading) return <section className="panel-card"><div className="empty-state">Đang tải báo cáo và biểu đồ...</div></section>;
  if (error) return <section className="panel-card"><div className="alert-error">{error}</div><button type="button" className="secondary-button" onClick={() => void loadAnalytics()}>Thử lại</button></section>;
  if (!analytics) return <section className="panel-card"><div className="empty-state">Chưa có dữ liệu báo cáo.</div></section>;

  const overview = analytics.overview;
  const liveElections = liveSimulation?.elections || [];
  const monitorChoices = analytics.elections.filter(item => item.status === "OPEN" || item.status === "CLOSED");

  return (
    <div className="reports-analytics">
      <section className="panel-card">
        <div className="panel-heading">
          <div>
            <h3>1. Tổng quan hệ thống</h3>
            <p>Số liệu chung của toàn bộ cuộc bầu cử, sinh viên và tỷ lệ tham gia.</p>
          </div>
          <div className="report-heading-actions">
            <button type="button" className="secondary-button" onClick={() => void loadAnalytics()}>Làm mới</button>
            <button type="button" className="secondary-button" onClick={() => {
              const rows = [
                ["Cuộc bầu cử", "Loại", "Trạng thái", "Ứng viên", "Cử tri", "Đã tham gia", "Chưa tham gia", "Tỷ lệ tham gia"],
                ...analytics.elections.map(item => [
                  item.title,
                  TYPE_LABELS[item.electionType] || item.electionType,
                  STATUS_LABELS[item.status] || item.status,
                  String(item.candidateCount),
                  String(item.eligibleCount),
                  String(item.participationCount),
                  item.turnoutReady ? String(item.notVotedCount) : "—",
                  item.turnoutReady ? `${item.turnoutPercentage}%` : "Chưa mở"
                ])
              ];
              downloadCsv("bao-cao-e-voting.csv", rows);
            }}>Xuất tệp CSV</button>
          </div>
        </div>
        <div className="report-metric-grid">
          <article><strong>{overview.electionCount}</strong><span>Cuộc bầu cử</span><small>{overview.turnoutElectionCount} cuộc đã mở hoặc đã đóng</small></article>
          <article><strong>{overview.studentCount}</strong><span>Sinh viên</span><small>{overview.classCount} lớp học</small></article>
          <article><strong>{overview.activeTurnoutPercentage}%</strong><span>Tỷ lệ tham gia chung</span><small>{overview.activeParticipationSlots}/{overview.activeEligibleSlots} lượt cử tri</small></article>
          <article><strong>{overview.studentCoveragePercentage}%</strong><span>Sinh viên đã từng bỏ phiếu</span><small>{overview.studentsParticipatedAtLeastOnce}/{overview.studentCount} tài khoản</small></article>
        </div>
        <div className="report-chart-grid">
          <article>
            <div className="panel-heading"><div><h3>Cơ cấu trạng thái</h3><p>Phân bổ cuộc bầu cử theo trạng thái hiện tại.</p></div></div>
            <DonutChart slices={statusSlices} centerValue={String(overview.electionCount)} centerLabel="cuộc bầu cử" ariaLabel="Biểu đồ tròn trạng thái cuộc bầu cử" />
          </article>
          <article>
            <div className="panel-heading"><div><h3>Cơ cấu loại bầu cử</h3><p>Số cuộc bầu cử theo cấp lớp, Đoàn, Hội, trường và câu lạc bộ.</p></div></div>
            {typeSlices.length === 0 ? <div className="empty-state">Chưa có cuộc bầu cử để phân loại.</div> : <DonutChart slices={typeSlices} centerValue={String(overview.electionCount)} centerLabel="cuộc bầu cử" ariaLabel="Biểu đồ tròn loại cuộc bầu cử" />}
          </article>
        </div>
      </section>

      <section className="panel-card live-simulation-panel">
        <div className="panel-heading">
          <div>
            <h3>2. Theo dõi một cuộc bầu cử</h3>
            <p>Chọn một cuộc đang mở để bắt đầu giả lập và theo dõi từ thời điểm đó. Cử tri có thể chọn ứng viên, bỏ phiếu trắng hoặc không tham gia. Có thể dừng hoặc trả về dữ liệu gốc.</p>
          </div>
          <span className={`live-badge ${liveElections.some(item => item.simulation.running) ? "is-running" : ""}`}>
            {liveElections.some(item => item.simulation.running) ? "Đang cập nhật trực tiếp" : "Đang theo dõi"}
          </span>
        </div>
        {liveError && <div className="alert-error">{liveError}</div>}
        {liveElections.length > 0 && <LiveBallotChart elections={liveElections} />}
        <label className="report-select">Cuộc bầu cử đang theo dõi
          <select value={monitorElectionId} onChange={event => void selectElection(event.target.value, true)}>
            <option value="">-- Chọn cuộc bầu cử --</option>
            {monitorChoices.map(item => <option key={item.id} value={item.id}>{item.title} · {STATUS_LABELS[item.status] || item.status}</option>)}
          </select>
        </label>
        {liveElections.length > 0 && <div className="live-election-list">
          {liveElections.map(item => {
            const nextTickMs = item.simulation.nextTickAt ? new Date(item.simulation.nextTickAt).getTime() : null;
            const secondsLeft = nextTickMs ? Math.max(0, Math.ceil((nextTickMs - nowMs) / 1000)) : item.simulation.secondsUntilNextTick;
            return (
              <article className={`live-election-card ${monitorElectionId === item.id ? "is-selected" : ""}`} key={item.id}>
                <div className="live-election-top">
                  <div>
                    <strong>{item.title}</strong>
                    <small>{item.participationCount}/{item.eligibleCount} đã bỏ phiếu · {item.turnoutPercentage}% · còn {item.remainingCount ?? item.notVotedCount} cử tri chưa xét{item.abstainedCount ? ` · ${item.abstainedCount} không tham gia` : ""}</small>
                  </div>
                  <div className="live-election-actions">
                    <button type="button" className="secondary-button" onClick={() => void selectElection(item.id, true)}>{monitorElectionId === item.id ? "Đang theo dõi" : "Theo dõi"}</button>
                    {item.simulation.running
                      ? <button type="button" className="secondary-button" disabled={simulationBusyId === item.id} onClick={() => void changeSimulation(item.id, "stop")}>{simulationBusyId === item.id ? "Đang dừng..." : "Dừng giả lập"}</button>
                      : <button type="button" className="primary-button" disabled={simulationBusyId === item.id || item.simulation.completed || !liveSimulation?.enabled} onClick={() => void changeSimulation(item.id, "start")}>{simulationBusyId === item.id ? "Đang bắt đầu..." : item.simulation.completed ? "Đã xét hết cử tri" : "Bắt đầu giả lập"}</button>}
                    <button type="button" className="secondary-button" disabled={simulationBusyId === item.id || !liveSimulation?.enabled} onClick={() => {
                      if (!window.confirm(`Xóa phần đã giả lập của "${item.title}" và trả về dữ liệu gốc?`)) return;
                      void changeSimulation(item.id, "reset");
                    }}>{simulationBusyId === item.id ? "Đang xử lý..." : "Trả về dữ liệu gốc"}</button>
                  </div>
                </div>
                <p className="live-election-note">
                  {item.simulation.completed
                    ? "Giả lập đã xét hết cử tri còn lại. Một số người có thể bỏ phiếu trắng hoặc không tham gia."
                    : item.simulation.running
                      ? `Lần cập nhật tiếp theo sau ${secondsLeft ?? 0} giây${item.simulation.lastAddedBallots > 0 ? ` · vừa ghi thêm ${item.simulation.lastAddedBallots} phiếu` : ""}.`
                      : "Chọn cuộc bầu cử này để bắt đầu giả lập và theo dõi từ thời điểm đó."}
                </p>
              </article>
            );
          })}
        </div>}
        {(monitorElectionId || liveMonitor) && <div className="live-monitor-panel">
          <div className="panel-heading">
            <div>
              <h3>{liveMonitor?.election.title || "Đang tải cuộc bầu cử"}</h3>
              <p>Biểu đồ chi tiết thể hiện chênh lệch phiếu, tỷ trọng và diễn biến theo thời gian.</p>
            </div>
            {liveMonitor && <span className="live-badge">{STATUS_LABELS[liveMonitor.election.status] || liveMonitor.election.status}</span>}
          </div>
          <ElectionStatsDashboard monitor={liveMonitor} nowMs={nowMs} loading={monitorLoading} />
        </div>}
      </section>

      <section className="panel-card">
        <div className="panel-heading">
          <div>
            <h3>3. So sánh các cuộc bầu cử</h3>
            <p>Bảng và biểu đồ này chỉ dùng để đối chiếu tỷ lệ tham gia giữa các cuộc và các lớp. Chi tiết từng cuộc nằm ở mục theo dõi.</p>
          </div>
        </div>
        <div className="report-filter-row">
          <label className="report-select">Loại bầu cử
            <select value={compareType} onChange={event => setCompareType(event.target.value)}>
              <option value="ALL">Tất cả loại</option>
              {Object.keys(TYPE_LABELS).map(type => <option key={type} value={type}>{TYPE_LABELS[type]}</option>)}
            </select>
          </label>
          <label className="report-select">Trạng thái
            <select value={compareStatus} onChange={event => setCompareStatus(event.target.value)}>
              <option value="ALL">Đang mở và đã đóng</option>
              <option value="OPEN">Đang mở</option>
              <option value="CLOSED">Đã đóng</option>
            </select>
          </label>
        </div>
        {turnoutElections.length === 0 ? <div className="empty-state">Chưa có cuộc bầu cử đang mở hoặc đã đóng để tính tỷ lệ cử tri.</div> : <>
          <BarList
            ariaLabel="Biểu đồ tỷ lệ tham gia theo cuộc bầu cử"
            scaleMax={100}
            items={turnoutElections.map(item => ({
              label: item.title,
              value: item.turnoutPercentage || 0,
              detail: `${item.participationCount}/${item.eligibleCount} · ${item.turnoutPercentage}%`,
              color: item.status === "OPEN" ? "#28c76f" : "#7367f0"
            }))}
          />
          <div className="table-wrap">
            <table>
              <thead><tr><th>Cuộc bầu cử</th><th>Trạng thái</th><th>Đã tham gia</th><th>Chưa tham gia</th><th>Tỷ lệ</th><th>Theo dõi</th></tr></thead>
              <tbody>
                {turnoutElections.map(item => (
                  <tr key={item.id}>
                    <td><strong>{item.title}</strong><small>{TYPE_LABELS[item.electionType] || item.electionType}</small></td>
                    <td>{STATUS_LABELS[item.status] || item.status}</td>
                    <td>{item.participationCount}/{item.eligibleCount}</td>
                    <td>{item.notVotedCount}</td>
                    <td>{item.turnoutPercentage}%</td>
                    <td><button type="button" className="secondary-button" onClick={() => void selectElection(item.id, item.status === "OPEN")}>Xem chi tiết</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>}
        <div className="panel-heading">
          <div><h3>Tỷ lệ cử tri theo lớp</h3><p>Tổng hợp trên các cuộc đang mở hoặc đã đóng.</p></div>
        </div>
        {analytics.classes.every(item => item.eligibleSlots === 0) ? <div className="empty-state">Chưa có dữ liệu cử tri theo lớp.</div> : <BarList
          ariaLabel="Biểu đồ tỷ lệ tham gia theo lớp"
          scaleMax={100}
          items={analytics.classes.filter(item => item.eligibleSlots > 0).map(item => ({
            label: `${item.classCode} · ${item.className}`,
            value: item.turnoutPercentage,
            detail: `${item.participationSlots}/${item.eligibleSlots} · ${item.turnoutPercentage}%`,
            color: "#00cfe8"
          }))}
        />}
      </section>

      <section className="panel-card">
        <div className="panel-heading">
          <div>
            <h3>4. Công bố kết quả và kiểm toán</h3>
            <p>Chỉ cuộc đã đóng mới được công bố kết quả chính thức và neo kiểm toán chuỗi khối. Biểu đồ chi tiết dùng chung với mục theo dõi.</p>
          </div>
        </div>
        <label className="report-select">Chọn cuộc bầu cử đã đóng
          <select value={resultElectionId} onChange={event => {
            onSelectResultElection(event.target.value);
            if (event.target.value) setMonitorElectionId(event.target.value);
          }}>
            <option value="">-- Chọn cuộc bầu cử --</option>
            {closedElections.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>
        {resultElectionId && <ElectionAuditPanel token={token} electionId={resultElectionId} electionTitle={closedElections.find(item => item.id === resultElectionId)?.title || ""} />}
        {closedElections.length === 0 && <div className="empty-state">Chưa có cuộc bầu cử nào ở trạng thái Đã đóng. Kết quả chưa được công bố.</div>}
        {resultsLoading && <div className="empty-state">Đang tải kết quả...</div>}
        {electionResults && <>
          <div className="panel-heading">
            <div><h3>Kết quả chính thức</h3><p>{electionResults.election.title}</p></div>
            <button type="button" className="secondary-button" onClick={() => {
              const csvRows = [
                ["Loại dữ liệu", "Nội dung", "Giá trị"],
                ["Cuộc bầu cử", "Tên", electionResults.election.title],
                ["Tổng hợp", "Tổng số phiếu", String(electionResults.summary.totalVotes)],
                ["Tổng hợp", "Cử tri đủ điều kiện", String(electionResults.summary.eligibleCount)],
                ["Tổng hợp", "Số người đã tham gia", String(electionResults.summary.participationCount)],
                ["Tổng hợp", "Tỷ lệ tham gia", String(electionResults.summary.turnoutPercentage) + "%"],
                ["Tổng hợp", "Phiếu trắng", String(electionResults.summary.blankCount || 0)],
                ["Tổng hợp", "Phiếu hợp lệ", String(electionResults.summary.validVoteCount ?? electionResults.summary.totalVotes)],
                [],
                ["Ứng viên", "Mã ứng viên", "Họ và tên", "Số phiếu", "Tỷ lệ"]
              ];
              electionResults.candidates.forEach(candidate => csvRows.push([
                "Ứng viên", candidate.candidateCode, candidate.fullName, String(candidate.votes), String(candidate.percentage) + "%"
              ]));
              downloadCsv("ket-qua-bau-cu.csv", csvRows);
            }}>Xuất kết quả tệp CSV</button>
          </div>
          {monitorElectionId === resultElectionId ? (
            <p className="muted-note">Kết quả chính thức chỉ mở khi cuộc bầu cử đã đóng. Biểu đồ tỷ lệ và số phiếu ứng viên đang hiện ở mục theo dõi phía trên.</p>
          ) : (
            <>
              <div className="report-metric-grid">
                <article><strong>{electionResults.summary.totalVotes}</strong><span>Tổng số phiếu</span><small>{electionResults.summary.blankCount || 0} phiếu trắng</small></article>
                <article><strong>{electionResults.summary.participationCount}/{electionResults.summary.eligibleCount}</strong><span>Cử tri đã tham gia</span><small>Tỷ lệ {electionResults.summary.turnoutPercentage}%</small></article>
                <article><strong>{electionResults.summary.validVoteCount ?? electionResults.summary.totalVotes}</strong><span>Phiếu hợp lệ</span><small>Tỷ lệ ứng viên tính trên phiếu hợp lệ</small></article>
                <article><strong>{Math.max((electionResults.summary.eligibleCount || 0) - (electionResults.summary.participationCount || 0), 0)}</strong><span>Không tham gia</span><small>Cử tri đủ điều kiện nhưng không bỏ phiếu</small></article>
              </div>
              <div className="table-wrap"><table><thead><tr><th>Ứng viên</th><th>Số phiếu</th><th>Tỷ lệ phiếu hợp lệ</th></tr></thead><tbody>
                {electionResults.candidates.map(candidate => <tr key={candidate.id}><td><strong>{candidate.fullName}</strong><small>{candidate.candidateCode}</small></td><td>{candidate.votes}</td><td>{candidate.percentage}%</td></tr>)}
                <tr><td><strong>Phiếu trắng</strong><small>Không chọn ứng viên</small></td><td>{electionResults.summary.blankCount || 0}</td><td>—</td></tr>
              </tbody></table></div>
              <button type="button" className="secondary-button" onClick={() => void selectElection(resultElectionId)}>Đưa cuộc đã đóng lên mục theo dõi</button>
            </>
          )}
        </>}
      </section>
    </div>
  );
}
