import { useCallback, useEffect, useRef, useState } from "react";
import "./ElectionAuditPanel.css";
import { API_URL } from "../config";

type AuditStatus = "PENDING" | "CONFIRMED" | "FAILED";
type AuditAnchor = {
  id?: string;
  createdAt?: string;
  errorMessage?: string | null;
  status: AuditStatus;
  electionRef: string;
  commitment: string;
  chainId: string;
  contractAddress: string;
  contractCodeHash: string;
  transactionHash: string | null;
  blockNumber: string | null;
  blockHash: string | null;
  lastAttemptFailed?: boolean;
  confirmedAt?: string | null;
};
type AuditVerification = {
  offChainValid: boolean;
  onChainMatches: boolean;
  verified: boolean;
  status: AuditStatus;
  electionRef: string;
  commitment: string;
  onChainCommitment: string;
  transactionHash: string | null;
  blockNumber: string | null;
  blockHash: string | null;
};
type Props = { token: string; electionId: string; electionTitle: string };

const statusLabels: Record<AuditStatus, string> = {
  PENDING: "Đang chờ xác nhận",
  CONFIRMED: "Đã xác nhận trên chuỗi khối",
  FAILED: "Giao dịch cần kiểm tra"
};

export default function ElectionAuditPanel({ token, electionId, electionTitle }: Props) {
  const [anchor, setAnchor] = useState<AuditAnchor | null>(null);
  const [history, setHistory] = useState<AuditAnchor[]>([]);
  const refreshRequestId = useRef(0);
  const currentElectionId = useRef(electionId);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<"anchor" | "reconcile" | "verify" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [configured, setConfigured] = useState(true);
  const [verification, setVerification] = useState<AuditVerification | null>(null);

  const refresh = useCallback(async () => {
    if (!token || !electionId) return;
    const requestId = ++refreshRequestId.current;
    const requestedElectionId = electionId;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(API_URL + "/api/elections/" + electionId + "/audit-anchor", {
        headers: { Authorization: "Bearer " + token }
      });
      if (requestId !== refreshRequestId.current || currentElectionId.current !== requestedElectionId) return;
      const historyResponse = await fetch(API_URL + "/api/elections/" + electionId + "/audit-anchors", {
        headers: { Authorization: "Bearer " + token }
      });
      if (requestId !== refreshRequestId.current || currentElectionId.current !== requestedElectionId) return;
      const historyData = await historyResponse.json().catch(() => ({}));
      if (historyResponse.ok && Array.isArray(historyData.data)) setHistory(historyData.data as AuditAnchor[]);
      if (response.status === 503) {
        setConfigured(false);
        setAnchor(null);
        return;
      }
      setConfigured(true);
      if (response.status === 404) {
        setAnchor(null);
        return;
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || "Không thể tải trạng thái kiểm toán.");
      if (requestId === refreshRequestId.current && currentElectionId.current === requestedElectionId) setAnchor(data.data as AuditAnchor);
    } catch (err) {
      if (requestId === refreshRequestId.current && currentElectionId.current === requestedElectionId) {
        setError(err instanceof Error ? err.message : "Không thể tải trạng thái kiểm toán.");
      }
    } finally {
      if (requestId === refreshRequestId.current && currentElectionId.current === requestedElectionId) setLoading(false);
    }
  }, [token, electionId]);

  useEffect(() => {
    currentElectionId.current = electionId;
    refreshRequestId.current += 1;
    setAnchor(null);
    setHistory([]);
    setVerification(null);
    setConfigured(true);
    setMessage("");
    void refresh();
  }, [refresh, electionId]);

  async function runAction(action: "anchor" | "reconcile" | "verify") {
    if (!token || !electionId) return;
    if (action === "anchor" && !window.confirm("Thao tác này sẽ gửi mã xác thực lên chuỗi khối và không thể xóa giao dịch đã xác nhận. Bạn có muốn tiếp tục?")) return;
    setBusy(action);
    setError("");
    setMessage("");
    try {
      const suffix = action === "verify" ? "/verify" : action === "reconcile" ? "/reconcile" : "";
      const path = API_URL + "/api/elections/" + electionId + "/audit-anchor" + suffix;
      const response = await fetch(path, {
        method: action === "verify" ? "GET" : "POST",
        headers: { Authorization: "Bearer " + token }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok && action === "verify" && data.data && data.data.verified === false) {
        setVerification(data.data as AuditVerification);
        setMessage(data.message || "Dữ liệu xác minh không khớp.");
        return;
      }
      if (!response.ok && !(action === "reconcile" && data.data?.status === "FAILED")) {
        throw new Error(data.message || "Thao tác kiểm toán không thành công.");
      }
      if (action === "verify") {
        setVerification(data.data as AuditVerification);
        setMessage(data.data?.verified
          ? "Mã xác thực hợp lệ và đã được xác nhận trên chuỗi khối."
          : "Đã hoàn tất đối chiếu. Hãy kiểm tra trạng thái ngoài chuỗi và trên chuỗi bên dưới.");
      } else {
        setVerification(null);
        setMessage(data.message || "Đã cập nhật trạng thái kiểm toán.");
        await refresh();
      }
    } catch (err) {
      if (action !== "verify") await refresh();
      setError(err instanceof Error ? err.message : "Thao tác kiểm toán không thành công.");
    } finally {
      setBusy(null);
    }
  }

  const status = anchor?.status;
  const statusLabel = status ? statusLabels[status] : "";

  return <section className="panel-card election-audit-panel">
    <div className="panel-heading">
      <div>
        <h3>{"Kiểm toán chuỗi khối"}</h3>
        <p>{"Neo mã xác thực kết quả đã chốt và đối chiếu với dữ liệu trên chuỗi khối."}</p>
      </div>
      {status && <span className={"audit-status-pill audit-status-" + status.toLowerCase()}>{statusLabel}</span>}
    </div>
    <div className="audit-election-name">{electionTitle}</div>
    {history.length > 0 && <div className="audit-history">
      <strong>Lịch sử neo kiểm toán ({history.length})</strong>
      {history.map((item, index) => <div className="audit-history-item" key={item.id || item.electionRef + "-" + index}>
        <div className="audit-history-heading">
          <b>{"Mạng " + item.chainId}</b>
          <span className={"audit-status-pill audit-status-" + item.status.toLowerCase()}>{statusLabels[item.status]}</span>
        </div>
        <small>{item.contractAddress}</small>
        <small>{item.transactionHash || "Chưa có mã giao dịch"}</small>
        <small>{item.createdAt ? new Date(item.createdAt).toLocaleString("vi-VN") : ""}</small>
      </div>)}
    </div>}
    {message && <div className="alert-success audit-alert">{message}</div>}
    {error && <div className="alert-error audit-alert">{error}</div>}

    {loading ? <div className="empty-state">{"Đang tải trạng thái kiểm toán..."}</div> : !configured ? <>
      <p className="audit-empty-copy">{"Kiểm toán chuỗi khối chưa sẵn sàng vì máy chủ chưa kết nối được mạng và hợp đồng kiểm toán. Báo cáo kết quả vẫn xem được bình thường."}</p>
    </> : !anchor ? <>
      <p className="audit-empty-copy">{"Chưa có mã xác thực nào được neo cho cuộc bầu cử này."}</p>
      <button type="button" className="primary-button" disabled={busy !== null} onClick={() => void runAction("anchor")}>
        {busy === "anchor" ? "Đang gửi giao dịch..." : "Tạo và neo mã xác thực"}
      </button>
    </> : <>
      <div className="audit-metadata-grid">
        <div><span>{"Mã tham chiếu"}</span><code>{anchor.electionRef}</code></div>
        <div><span>Mã xác thực</span><code>{anchor.commitment}</code></div>
        <div><span>Mã mạng</span><strong>{anchor.chainId}</strong></div>
        <div><span>{"Địa chỉ hợp đồng thông minh"}</span><code>{anchor.contractAddress}</code></div>
        <div><span>{"Mã băm mã chạy hợp đồng"}</span><code>{anchor.contractCodeHash}</code></div>
        <div><span>Mã giao dịch</span><code>{anchor.transactionHash || "—"}</code></div>
        <div><span>Số khối</span><strong>{anchor.blockNumber || "—"}</strong></div>
        <div><span>Mã băm khối</span><code>{anchor.blockHash || "—"}</code></div>
        <div><span>{"Thời điểm xác nhận"}</span><strong>{anchor.confirmedAt ? new Date(anchor.confirmedAt).toLocaleString("vi-VN") : "—"}</strong></div>
      </div>
      <div className="audit-actions">
        {(status === "FAILED" || (status === "PENDING" && !anchor.transactionHash)) && <button type="button" className="primary-button" disabled={busy !== null} onClick={() => void runAction("anchor")}>
          {busy === "anchor" ? "Đang gửi..." : status === "FAILED" ? "Thử neo lại" : "Gửi mã xác thực"}
        </button>}
        {status === "PENDING" && anchor.transactionHash && <button type="button" className="secondary-button" disabled={busy !== null} onClick={() => void runAction("reconcile")}>
          {busy === "reconcile" ? "Đang đối soát..." : "Đối soát giao dịch"}
        </button>}
        <button type="button" className="secondary-button" disabled={busy !== null} onClick={() => void runAction("verify")}>
          {busy === "verify" ? "Đang xác minh..." : "Xác minh mã xác thực"}
        </button>
        <button type="button" className="secondary-button" disabled={busy !== null || loading} onClick={() => void refresh()}>{"Làm mới"}</button>
      </div>
      {verification && <div className="audit-verification-result">
        <strong>{"Kết quả đối chiếu"}</strong>
        <div className="audit-check-row">
          <span>{"Bản chụp kết quả và muối mật mã khớp mã xác thực đã lưu"}</span>
          <b className={verification.offChainValid ? "audit-check-pass" : "audit-check-fail"}>{verification.offChainValid ? "Đạt" : "Không đạt"}</b>
        </div>
        <div className="audit-check-row">
          <span>{"Mã xác thực trên chuỗi khối khớp"}</span>
          <b className={verification.onChainMatches ? "audit-check-pass" : "audit-check-fail"}>{verification.onChainMatches ? "Đạt" : "Không đạt"}</b>
        </div>
        <div className="audit-check-row">
          <span>{"Đã xác nhận đủ điều kiện"}</span>
          <b className={verification.verified ? "audit-check-pass" : "audit-check-fail"}>{verification.verified ? "Đã xác minh" : "Chưa xác minh"}</b>
        </div>
        <small>{"Bản chụp kết quả và muối mật mã không được hiển thị trên giao diện. Kết quả này chỉ xác nhận tính nhất quán của mã xác thực, không chứng minh toàn bộ quá trình kiểm phiếu chính xác hoặc ẩn danh."}</small>
      </div>}
    </>}
    <p className="muted-note audit-privacy-note">{"Không lưu lá phiếu, mã sinh viên hoặc lựa chọn từng cử tri lên chuỗi khối. Không hiển thị muối mật mã hoặc dữ liệu giải mã trong giao diện."}</p>
  </section>;
}
