import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { API_URL } from "../../config";
import { STATUS_LABELS } from "../../election-labels";
import { computeMerkleRoot, flipLastNibble, signWitness, witnessDigest } from "./chain-crypto";
import "./blockchain.css";

type Block = { number: number; hash: string; parentHash: string; timestamp: string; transactionCount: number; gasUsed: number };
type Network =
  | { available: false; message: string }
  | { available: true; chainId: number; blockNumber: number; ledgerAddress: string | null; auditAddress: string; publisherAddress: string; ledgerCount: number; blocks: Block[] };
type ElectionOption = { id: string; title: string; status: string; sealed: boolean; eligibleCount: number; ballotCount: number | null };
type Proof = { root: string; leaf: string; path: string[]; verified: boolean };
type Checkpoint = { index: number; receiptRoot: string; ballotRoot: string; ballotCount: number; previousHash: string; chainHash: string; finalized: boolean; transactionHash: string; blockNumber: number; createdAt: string };
type Witness = { walletAddress: string; head: string; current: boolean; transactionHash: string; blockNumber: number; createdAt: string };
type Ledger = {
  chainId: number; electionRef: string; contractAddress: string; setupHash: string; voterRoot: string; eligibleCount: number;
  transactionHash: string; blockNumber: number; createdAt: string; head: string; finalized: boolean; valid: boolean;
  pendingBallots: number; checks: { key: string; label: string; passed: boolean }[]; canRestart: boolean;
  witnessCount: number; witnessMessage: string; checkpoints: Checkpoint[]; witnesses: Witness[];
  sampleProof: (Proof & { checkpointIndex: number }) | null;
  proofs: { voter: Proof; receipt: { receiptId: string; checkpointIndex: number | null; root: string | null; leaf: string; path: string[]; included: boolean; verified: boolean } | null } | null;
};
type LedgerView = { election: { id: string; title: string; status: string }; ledger: Ledger | null };
type Tamper = { checkpointIndex: number; onChainRoot: string; forgedRoot: string; detected: boolean };
type Transaction = { hash: string; success: boolean; blockNumber: number; blockHash: string; contract: string; contractName: string; gasUsed: number; confirmations: number; timestamp: string | null };

const short = (hash: string) => `${hash.slice(0, 10)}…${hash.slice(-8)}`;
const time = (iso: string) => new Date(iso).toLocaleString("vi-VN");
const errorText = (error: unknown) => error instanceof TypeError ? "Không kết nối được tới máy chủ." : error instanceof Error ? error.message : "Có lỗi xảy ra.";

async function api<T>(token: string, path: string, body?: unknown): Promise<{ data: T; message?: string }> {
  const response = await fetch(`${API_URL}/api/blockchain${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || "Không thực hiện được yêu cầu.");
  return payload;
}

function Field({ label, value, mono = true }: { label: string; value: string | number; mono?: boolean }) {
  return <div className="bc-field"><span>{label}</span>{mono ? <code>{value}</code> : <strong>{value}</strong>}</div>;
}

function Pill({ tone, children }: { tone: "ok" | "bad" | "wait" | "info"; children: string }) {
  return <span className={`bc-pill bc-${tone}`}>{children}</span>;
}

function ProofCard({ title, description, proof, fileName, extra }: { title: string; description: string; proof: Proof; fileName: string; extra: Record<string, unknown> }) {
  const [result, setResult] = useState<{ altered: boolean; computed: string } | null>(null);
  const run = (altered: boolean) => setResult({ altered, computed: computeMerkleRoot(altered ? flipLastNibble(proof.leaf) : proof.leaf, proof.path) });
  const download = () => {
    const content = JSON.stringify({ algorithm: "keccak256, leaf=0x00||leaf, node=0x01||min||max", ...extra, ...proof }, null, 2);
    const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  };
  const matched = result?.computed.toLowerCase() === proof.root.toLowerCase();
  return <article className="bc-box">
    <div className="bc-row"><h4>{title}</h4><Pill tone={proof.verified ? "ok" : "bad"}>{proof.verified ? "Hợp đồng xác nhận hợp lệ" : "Hợp đồng từ chối"}</Pill></div>
    <p className="bc-muted">{description}</p>
    <ol className="bc-path">
      <li><span>Lá Merkle</span><code title={proof.leaf}>{short(proof.leaf)}</code></li>
      {proof.path.map((node, i) => <li key={i}><span>Ghép với nút anh em {i + 1}</span><code title={node}>{short(node)}</code></li>)}
      <li className="bc-root"><span>Gốc Merkle trên blockchain</span><code title={proof.root}>{short(proof.root)}</code></li>
    </ol>
    <div className="bc-actions">
      <button type="button" className="secondary-button" onClick={() => run(false)}>Tự kiểm chứng trên trình duyệt</button>
      <button type="button" className="secondary-button" onClick={() => run(true)}>Thử sửa 1 ký tự</button>
      <button type="button" className="secondary-button" onClick={download}>Tải bằng chứng</button>
    </div>
    {result && <div className={`bc-result ${matched ? "bc-ok" : "bc-bad"}`} role="status">
      <strong>{matched ? "Khớp: gốc tính lại trùng với gốc trên blockchain." : "Không khớp: chỉ cần sửa một ký tự là bằng chứng bị từ chối."}</strong>
      <code>{result.computed}</code>
    </div>}
  </article>;
}

const TECHNOLOGIES = [
  ["Hợp đồng thông minh", "ElectionMerkleLedger viết bằng Solidity, chỉ cho phép ghi thêm và tự khóa sau khi chốt sổ."],
  ["Cây Merkle", "Gom hàng nghìn cử tri và biên nhận thành một mã gốc 32 byte, vẫn chứng minh được từng phần tử."],
  ["Chuỗi băm Keccak-256", "Mỗi mốc chứa mã băm của mốc trước. Sửa một mốc sẽ làm đứt cả chuỗi."],
  ["Chữ ký số ECDSA", "Người chứng kiến ký xác nhận trạng thái sổ cái bằng ví. Hợp đồng tự khôi phục địa chỉ người ký."],
  ["Bảo vệ phiếu kín", "Dữ liệu được băm bằng HMAC-SHA256 với khóa bí mật mã hóa AES-256-GCM. Danh tính và lựa chọn không lên chuỗi."]
];

export default function BlockchainPage({ token, isAdmin }: { token: string; isAdmin: boolean }) {
  const [network, setNetwork] = useState<Network | null>(null);
  const [elections, setElections] = useState<ElectionOption[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [view, setView] = useState<LedgerView | null>(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [tamper, setTamper] = useState<Tamper | null>(null);
  const [txInput, setTxInput] = useState("");
  const [tx, setTx] = useState<Transaction | null>(null);
  const [txError, setTxError] = useState("");
  const [reload, setReload] = useState(0);
  const [inWitness, setInWitness] = useState(false);
  const txRef = useRef<HTMLElement>(null);

  const loadOverview = useCallback(async () => {
    const [net, list] = await Promise.all([api<Network>(token, "/network"), api<ElectionOption[]>(token, "/elections")]);
    setNetwork(net.data);
    setElections(list.data);
    setSelectedId(current => current || (list.data.find(e => e.sealed) ?? list.data.find(e => e.status === "OPEN") ?? list.data[0])?.id || "");
  }, [token]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadOverview().catch(e => { setInWitness(false); setError(errorText(e)); });
  }, [loadOverview, reload]);

  const online = network?.available === true;
  useEffect(() => {
    if (!selectedId || !online) return;
    let cancelled = false;
    api<LedgerView>(token, `/elections/${selectedId}`)
      .then(r => { if (!cancelled) setView(r.data); })
      .catch(e => { if (!cancelled) { setInWitness(false); setError(errorText(e)); } });
    return () => { cancelled = true; };
  }, [token, selectedId, online, reload]);

  async function act(name: string, task: () => Promise<void>) {
    setBusy(name); setMessage(""); setError(""); setInWitness(name.startsWith("sign"));
    try { await task(); } catch (e) { setError(errorText(e)); } finally { setBusy(""); }
  }

  async function write(path: string, body: unknown = {}) {
    const result = await api<LedgerView>(token, `/elections/${selectedId}/${path}`, body);
    setView(result.data);
    setTamper(null);
    setMessage(result.message || "Hoàn tất.");
    await loadOverview();
  }

  function sign(ledger: Ledger) {
    return act("sign", async () => {
      const digest = witnessDigest(ledger.chainId, ledger.contractAddress, ledger.electionRef, ledger.head);
      if (digest !== ledger.witnessMessage) throw new Error("Nội dung cần ký không khớp với trạng thái sổ cái đang hiển thị.");
      await write("witnesses", await signWitness(digest));
    });
  }

  async function lookup(hash: string) {
    setTxInput(hash); setTx(null); setTxError("");
    txRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    if (!/^0x[a-fA-F0-9]{64}$/.test(hash.trim())) { setTxError("Mã giao dịch phải gồm 0x và 64 ký tự thập lục phân."); return; }
    try { setTx((await api<Transaction>(token, `/transactions/${hash.trim()}`)).data); } catch (e) { setTxError(errorText(e)); }
  }

  const txLink = (hash: string) => <button type="button" className="bc-link" title={hash} onClick={() => void lookup(hash)}>{short(hash)}</button>;

  const current = view && view.election.id === selectedId ? view : null;
  const ledger = current?.ledger ?? null;
  const last = ledger?.checkpoints[ledger.checkpoints.length - 1];
  const closed = current?.election.status === "CLOSED";
  const proofMeta = ledger ? { chainId: ledger.chainId, contractAddress: ledger.contractAddress, electionRef: ledger.electionRef } : {};
  const receipt = ledger?.proofs?.receipt;
  const feedback = <>
    {error && <div className="alert-error" role="alert">{error}</div>}
    {message && <div className="alert-success" role="status">{message}</div>}
  </>;

  return <div className="bc-page">
    <section className="panel-card">
      <div className="panel-heading">
        <div><h3>Sổ cái bầu cử trên blockchain</h3><p>{isAdmin ? "Niêm phong cuộc bầu cử, ghi các mốc bỏ phiếu và kiểm tra tính toàn vẹn của dữ liệu." : "Tự kiểm chứng quyền bầu cử và biên nhận của bạn trên blockchain."}</p></div>
        <button type="button" className="secondary-button" disabled={!!busy} onClick={() => { setMessage(""); setError(""); setTamper(null); setReload(n => n + 1); }}>↻ Làm mới</button>
      </div>

      {network && !network.available && <div className="alert-error" role="alert">{network.message}</div>}
      {!(inWitness && ledger) && feedback}
      {!elections && !error && <div className="empty-state">Đang kết nối blockchain...</div>}
      {elections?.length === 0 && <div className="empty-state">Chưa có cuộc bầu cử nào đang mở hoặc đã đóng.</div>}

      {online && elections && elections.length > 0 && <>
        <label className="bc-select">Cuộc bầu cử
          <select value={selectedId} disabled={!!busy} onChange={e => { setSelectedId(e.target.value); setMessage(""); setError(""); setTamper(null); }}>
            {elections.map(e => <option key={e.id} value={e.id}>{e.title} · {STATUS_LABELS[e.status]}{e.sealed ? " · Đã niêm phong" : ""}</option>)}
          </select>
        </label>

        {!current && !error && <div className="empty-state">Đang đọc sổ cái...</div>}

        {current && !ledger && <div className="bc-box bc-empty">
          <h4>Cuộc bầu cử chưa được niêm phong</h4>
          {isAdmin ? <>
            <p className="bc-muted">Khi niêm phong, hệ thống ghi lên blockchain mã băm thông tin cuộc bầu cử, danh sách ứng viên và gốc Merkle của danh sách cử tri.{closed ? " Vì cuộc bầu cử đã đóng, sổ cái sẽ được chốt ngay." : ""}</p>
            <button type="button" className="primary-button" disabled={!!busy} onClick={() => void act("seal", () => write("seal"))}>{busy === "seal" ? "Đang ghi lên blockchain..." : "Niêm phong lên blockchain"}</button>
          </> : <p className="bc-muted">Bằng chứng Merkle sẽ xuất hiện sau khi quản trị viên niêm phong cuộc bầu cử này.</p>}
        </div>}

        {ledger && <>
          <div className="bc-row bc-status">
            <Pill tone={ledger.valid ? "ok" : "bad"}>{ledger.valid ? "Dữ liệu toàn vẹn" : "Phát hiện sai lệch"}</Pill>
            <Pill tone={ledger.finalized ? "info" : "wait"}>{ledger.finalized ? "Đã chốt sổ" : "Đang ghi sổ"}</Pill>
          </div>
          <div className="bc-kpis">
            <div><span>Cử tri đã niêm phong</span><strong>{ledger.eligibleCount}</strong></div>
            <div><span>Phiếu đã ghi sổ</span><strong>{last?.ballotCount ?? 0}</strong></div>
            <div><span>Phiếu chờ ghi sổ</span><strong>{ledger.pendingBallots}</strong></div>
            <div><span>Số mốc trong chuỗi</span><strong>{ledger.checkpoints.length}</strong></div>
          </div>

          {isAdmin && <div className="bc-actions">
            {!ledger.finalized && <button type="button" className="primary-button" disabled={!!busy || !ledger.valid || (!!last && ledger.pendingBallots === 0 && !closed)} onClick={() => void act("checkpoint", () => write("checkpoints"))}>
              {busy === "checkpoint" ? "Đang ghi lên blockchain..." : closed ? "Chốt sổ cái" : "Ghi mốc mới"}
            </button>}
            <button type="button" className="secondary-button" disabled={!!busy || !last?.ballotCount} onClick={() => void act("tamper", async () => setTamper((await api<Tamper>(token, `/elections/${selectedId}/tamper-demo`, {})).data))}>Mô phỏng sửa một lá phiếu</button>
            {ledger.canRestart && !ledger.valid && <button type="button" className="secondary-button" disabled={!!busy} onClick={() => {
              if (window.confirm("Mở một sổ cái mới từ dữ liệu hiện tại? Sổ cái cũ vẫn được giữ nguyên trên blockchain.")) void act("seal", () => write("seal", { restart: true }));
            }}>{busy === "seal" ? "Đang ghi lên blockchain..." : "Mở sổ cái mới (thử nghiệm)"}</button>}
          </div>}
          {isAdmin && !ledger.finalized && ledger.valid && last && ledger.pendingBallots === 0 && !closed && <p className="bc-muted">Chưa có phiếu mới. Nút ghi mốc sẽ bật khi có thêm phiếu, ví dụ sau khi chạy giả lập ở mục Báo cáo & thống kê.</p>}
          {isAdmin && ledger.canRestart && !ledger.valid && <p className="bc-muted">Nếu bạn vừa trả dữ liệu giả lập về gốc, các phiếu đã ghi sổ bị xóa cũng được tính là sai lệch.</p>}

          {tamper && <div className="bc-result bc-bad" role="status">
            <strong>{tamper.detected ? "Đã phát hiện can thiệp" : "Không phát hiện thay đổi"} tại mốc #{tamper.checkpointIndex + 1}</strong>
            <span>Hệ thống thử đổi lựa chọn của một lá phiếu trong bộ nhớ. Dữ liệu thật không bị thay đổi.</span>
            <span>Gốc trên blockchain:</span><code>{tamper.onChainRoot}</code>
            <span>Gốc sau khi sửa phiếu:</span><code>{tamper.forgedRoot}</code>
          </div>}

          <h4 className="bc-subtitle">Chuỗi các mốc ghi sổ</h4>
          <ol className="bc-chain">
            <li>
              <strong>Khối khởi tạo</strong>
              <span>Niêm phong {ledger.eligibleCount} cử tri</span>
              <span>Gốc cử tri <code title={ledger.voterRoot}>{short(ledger.voterRoot)}</code></span>
              <span>Mã băm <code>{short(ledger.checkpoints[0]?.previousHash ?? ledger.head)}</code></span>
              <small>Khối #{ledger.blockNumber} · {time(ledger.createdAt)}</small>
              {txLink(ledger.transactionHash)}
            </li>
            {ledger.checkpoints.map(c => <li key={c.index} className={c.finalized ? "bc-final" : ""}>
              <strong>{c.finalized ? `Mốc chốt sổ #${c.index + 1}` : `Mốc #${c.index + 1}`}</strong>
              <span>{c.ballotCount} phiếu</span>
              <span>Mốc trước <code title={c.previousHash}>{short(c.previousHash)}</code></span>
              <span>Mã băm <code title={c.chainHash}>{short(c.chainHash)}</code></span>
              <small>Khối #{c.blockNumber} · {time(c.createdAt)}</small>
              {txLink(c.transactionHash)}
            </li>)}
          </ol>

          <details className="bc-details">
            <summary>Xem đầy đủ các mã băm</summary>
            <div className="bc-fields">
              <Field label="Mã tham chiếu trên chuỗi" value={ledger.electionRef} />
              <Field label="Đầu chuỗi hiện tại" value={ledger.head} />
              <Field label="Mã băm thông tin bầu cử" value={ledger.setupHash} />
              <Field label="Gốc Merkle danh sách cử tri" value={ledger.voterRoot} />
              {last && <Field label="Gốc Merkle biên nhận" value={last.receiptRoot} />}
              {last && <Field label="Gốc Merkle phiếu ẩn danh" value={last.ballotRoot} />}
            </div>
          </details>
        </>}
      </>}
    </section>

    {ledger && <section className="panel-card">
      <div className="panel-heading"><div><h3>Bằng chứng Merkle</h3><p>Chứng minh một bản ghi nằm trong sổ cái mà không cần tiết lộ toàn bộ danh sách.</p></div></div>
      <div className="bc-grid">
        {ledger.proofs && <>
          <ProofCard key={ledger.proofs.voter.leaf} title="Quyền bầu cử của bạn" description="Bạn có tên trong danh sách cử tri đã niêm phong." proof={ledger.proofs.voter} fileName="bang-chung-quyen-bau-cu.json" extra={{ ...proofMeta, method: "verifyVoter" }} />
          {receipt?.included && receipt.root
            ? <ProofCard key={receipt.leaf + receipt.root} title="Biên nhận bỏ phiếu của bạn" description={`Biên nhận ${receipt.receiptId} đã có trong mốc #${(receipt.checkpointIndex ?? 0) + 1}. Bằng chứng không chứa lựa chọn của bạn.`} proof={{ root: receipt.root, leaf: receipt.leaf, path: receipt.path, verified: receipt.verified }} fileName="bang-chung-bien-nhan.json" extra={{ ...proofMeta, method: "verifyReceipt", checkpointIndex: receipt.checkpointIndex, receiptId: receipt.receiptId }} />
            : <article className="bc-box"><h4>Biên nhận bỏ phiếu của bạn</h4><p className="bc-muted">{receipt ? "Bạn đã bỏ phiếu. Biên nhận đang chờ quản trị viên ghi vào mốc tiếp theo." : "Bạn chưa bỏ phiếu trong cuộc bầu cử này."}</p></article>}
        </>}
        {isAdmin && (ledger.sampleProof
          ? <ProofCard key={ledger.sampleProof.leaf + ledger.sampleProof.root} title="Biên nhận mẫu" description={`Một biên nhận ẩn danh trong mốc #${ledger.sampleProof.checkpointIndex + 1}.`} proof={ledger.sampleProof} fileName="bang-chung-merkle-mau.json" extra={{ ...proofMeta, method: "verifyReceipt", checkpointIndex: ledger.sampleProof.checkpointIndex }} />
          : <div className="bc-box"><p className="bc-muted">Cần ít nhất một phiếu đã ghi sổ để tạo bằng chứng mẫu.</p></div>)}
        <article className="bc-box">
          <h4>Kiểm tra toàn vẹn</h4>
          <ul className="bc-checks">
            {ledger.checks.map(c => <li key={c.key}><span>{c.label}</span><Pill tone={c.passed ? "ok" : "bad"}>{c.passed ? "Đạt" : "Lỗi"}</Pill></li>)}
          </ul>
        </article>
      </div>
    </section>}

    {ledger && <section className="panel-card">
      <div className="panel-heading"><div><h3>Chữ ký chứng kiến</h3><p>Ký xác nhận trạng thái hiện tại của sổ cái. Hệ thống trả phí gas thay bạn và không gắn chữ ký với tài khoản.</p></div><Pill tone="info">{`${ledger.witnessCount} ví đã ký`}</Pill></div>
      <div className="bc-actions">
        <button type="button" className="primary-button" disabled={!!busy || !ledger.valid} onClick={() => void sign(ledger)}>{busy === "sign" ? "Đang ký..." : "Ký xác nhận"}</button>
      </div>
      <p className="bc-muted">Khóa ký được tạo tự động ngay trên trình duyệt và chỉ dùng cho phiên này.</p>
      {inWitness && feedback}
      {ledger.witnesses.length > 0 && <ul className="bc-checks">
        {ledger.witnesses.map(w => <li key={w.transactionHash}>
          <div><code>{w.walletAddress}</code><small>{time(w.createdAt)} · Khối #{w.blockNumber} · {txLink(w.transactionHash)}</small></div>
          <Pill tone={w.current ? "ok" : "wait"}>{w.current ? "Trạng thái hiện tại" : "Trạng thái trước"}</Pill>
        </li>)}
      </ul>}
    </section>}

    {network?.available && <section className="panel-card" ref={txRef}>
      <div className="panel-heading"><div><h3>Tra cứu giao dịch</h3><p>Dán mã giao dịch hoặc bấm vào một mã trên trang này.</p></div></div>
      <form className="bc-search" onSubmit={(e: FormEvent) => { e.preventDefault(); void lookup(txInput); }}>
        <input aria-label="Mã giao dịch" placeholder="0x..." value={txInput} onChange={e => setTxInput(e.target.value)} spellCheck={false} />
        <button className="primary-button">Tra cứu</button>
      </form>
      {txError && <div className="alert-error" role="alert">{txError}</div>}
      {tx && <div className="bc-fields">
        <Field mono={false} label="Kết quả" value={tx.success ? "Thành công" : "Thất bại"} />
        <Field mono={false} label="Hợp đồng" value={tx.contractName} />
        <Field mono={false} label="Khối / số xác nhận" value={`#${tx.blockNumber} · ${tx.confirmations} xác nhận`} />
        <Field mono={false} label="Gas đã dùng" value={tx.gasUsed.toLocaleString("vi-VN")} />
        <Field mono={false} label="Thời gian" value={tx.timestamp ? time(tx.timestamp) : "—"} />
        <Field label="Địa chỉ hợp đồng" value={tx.contract} />
        <Field label="Mã giao dịch" value={tx.hash} />
        <Field label="Mã băm khối" value={tx.blockHash} />
      </div>}
    </section>}

    {network?.available && <section className="panel-card">
      <div className="panel-heading"><div><h3>Mạng blockchain</h3><p>Thông tin đọc trực tiếp từ nút blockchain.</p></div><Pill tone="ok">Đang kết nối</Pill></div>
      <div className="bc-fields">
        <Field mono={false} label="Mạng" value={network.chainId === 31337 ? "Hardhat cục bộ (31337)" : network.chainId === 11155111 ? "Sepolia (11155111)" : `Chain ID ${network.chainId}`} />
        <Field mono={false} label="Khối mới nhất" value={`#${network.blockNumber}`} />
        <Field mono={!!network.ledgerAddress} label="Hợp đồng sổ cái Merkle" value={network.ledgerAddress ?? "Sẽ triển khai khi niêm phong lần đầu"} />
        <Field label="Hợp đồng kiểm toán kết quả" value={network.auditAddress} />
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>Khối</th><th>Mã băm</th><th>Mã băm khối cha</th><th>Giao dịch</th><th>Thời gian</th></tr></thead>
        <tbody>{network.blocks.map(b => <tr key={b.number}><td>#{b.number}</td><td><code title={b.hash}>{short(b.hash)}</code></td><td><code title={b.parentHash}>{short(b.parentHash)}</code></td><td>{b.transactionCount}</td><td>{time(b.timestamp)}</td></tr>)}</tbody>
      </table></div>
    </section>}

    <section className="panel-card">
      <div className="panel-heading"><div><h3>Công nghệ được sử dụng</h3><p>Các kỹ thuật blockchain trong sổ cái bầu cử.</p></div></div>
      <div className="bc-tech">{TECHNOLOGIES.map(([title, text]) => <div className="bc-box" key={title}><strong>{title}</strong><p className="bc-muted">{text}</p></div>)}</div>
    </section>
  </div>;
}
