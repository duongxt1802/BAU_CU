import { Signature, getAddress, getBytes, verifyMessage, type Contract } from "ethers";
import { prisma } from "../../config/database.js";
import { env } from "../../config/env.js";
import {
  canonicalJson, createAuditCommitment, createAuditSalt, createElectionReference,
  decryptVerificationPayload, encryptVerificationPayload
} from "../audit/audit-commitment.js";
import { LedgerError, callLedger, ensureLedgerContract, isLocalDevChain, sendLedgerTx, withChain, withWriteLock, type ChainSession } from "./ledger-chain.js";
import { buildMerkleTree, keyedLeaf, witnessMessage } from "./merkle.js";

type Viewer = { id: string; role: "ADMIN" | "STUDENT" };

const ledgerInclude = {
  checkpoints: { orderBy: { index: "asc" as const } },
  witnesses: { orderBy: { createdAt: "desc" as const } }
};

function asLeaves(value: unknown) {
  return Array.isArray(value) ? value.map(String).filter(leaf => /^0x[a-f0-9]{64}$/.test(leaf)) : [];
}

function same(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase();
}

async function loadSnapshot(electionId: string) {
  return prisma.$transaction(async tx => {
    const election = await tx.election.findUnique({
      where: { id: electionId },
      include: {
        candidates: { orderBy: { candidateCode: "asc" } },
        eligibilities: { select: { id: true, studentId: true } },
        participations: { select: { id: true, studentId: true, createdAt: true } },
        ballots: { select: { id: true, candidateId: true, createdAt: true } }
      }
    });
    if (!election) throw new LedgerError(404, "Không tìm thấy cuộc bầu cử.");
    return election;
  }, { isolationLevel: "RepeatableRead" });
}

type Snapshot = Awaited<ReturnType<typeof loadSnapshot>>;

const voterLeaf = (salt: string, item: { id: string; studentId: string }) => keyedLeaf(salt, "voter", `${item.id}:${item.studentId}`);
const receiptLeaf = (salt: string, item: { id: string; createdAt: Date }) => keyedLeaf(salt, "receipt", `${item.id}:${item.createdAt.toISOString()}`);
const ballotLeaf = (salt: string, item: { id: string; candidateId: string | null; createdAt: Date }) =>
  keyedLeaf(salt, "ballot", `${item.id}:${item.candidateId ?? "BLANK"}:${item.createdAt.toISOString()}`);

function digest(snapshot: Snapshot, salt: string) {
  return {
    setupHash: createAuditCommitment({
      schema: "e-voting-setup-v1",
      title: snapshot.title,
      description: snapshot.description ?? "",
      electionType: snapshot.electionType,
      startAt: snapshot.startAt.toISOString(),
      endAt: snapshot.endAt.toISOString(),
      candidates: snapshot.candidates.map(c => canonicalJson([c.id, c.candidateCode, c.fullName, c.manifesto ?? ""]))
    }, salt),
    voters: buildMerkleTree(snapshot.eligibilities.map(item => voterLeaf(salt, item))),
    receipts: buildMerkleTree(snapshot.participations.map(item => receiptLeaf(salt, item))),
    ballots: buildMerkleTree(snapshot.ballots.map(item => ballotLeaf(salt, item)))
  };
}

function findLedger(electionId: string, session: ChainSession) {
  if (!session.address) return Promise.resolve(null);
  return prisma.electionLedger.findFirst({
    where: { electionId, chainId: BigInt(session.chainId), contractAddress: session.address },
    orderBy: { createdAt: "desc" },
    include: ledgerInclude
  });
}

type StoredLedger = NonNullable<Awaited<ReturnType<typeof findLedger>>>;

/** A restarted local node forgets its state, so a stored ledger may no longer exist on-chain. */
async function activeLedger(electionId: string, session: ChainSession) {
  const ledger = await findLedger(electionId, session);
  if (!ledger || !session.contract) return null;
  if (await callLedger(session.contract, "hasLedger", ledger.electionRef)) return ledger;
  if (isLocalDevChain()) return null;
  throw new LedgerError(409, "Không tìm thấy sổ cái đã lưu trên blockchain.");
}

function saltOf(ledger: StoredLedger) {
  return decryptVerificationPayload(ledger.encryptedSalt, env.AUDIT_ENCRYPTION_KEY!).salt;
}

function assertAccess(snapshot: Snapshot, viewer: Viewer) {
  if (viewer.role !== "ADMIN" && !snapshot.eligibilities.some(item => item.studentId === viewer.id)) {
    throw new LedgerError(403, "Bạn không có trong danh sách cử tri của cuộc bầu cử này.");
  }
}

function missingCount(recorded: unknown, current: string[]) {
  const present = new Set(current);
  return asLeaves(recorded).filter(leaf => !present.has(leaf)).length;
}

async function inspect(contract: Contract, ledger: StoredLedger, snapshot: Snapshot) {
  const now = digest(snapshot, saltOf(ledger));
  const onChain = await callLedger(contract, "getLedger", ledger.electionRef);
  const count = Number(await callLedger(contract, "checkpointCount", ledger.electionRef));
  const chainValid = Boolean(await callLedger(contract, "verifyChain", ledger.electionRef));
  const last = ledger.checkpoints[ledger.checkpoints.length - 1];

  let recordsMatch = count === ledger.checkpoints.length
    && same(onChain.setupHash, ledger.setupHash)
    && same(onChain.voterRoot, ledger.voterRoot)
    && Number(onChain.eligibleCount) === ledger.eligibleCount
    && same(buildMerkleTree(asLeaves(ledger.voterLeaves)).root, onChain.voterRoot);
  const storedCheckpoints = recordsMatch
    ? await Promise.all(ledger.checkpoints.map((_, index) => callLedger(contract, "getCheckpoint", ledger.electionRef, index)))
    : [];
  recordsMatch = recordsMatch && ledger.checkpoints.every((item, index) => {
    const stored = storedCheckpoints[index];
    return item.index === index
      && same(stored.chainHash, item.chainHash)
      && same(stored.previousHash, item.previousHash)
      && same(stored.receiptRoot, item.receiptRoot)
      && same(stored.ballotRoot, item.ballotRoot)
      && same(stored.receiptRoot, buildMerkleTree(asLeaves(item.receiptLeaves)).root)
      && same(stored.ballotRoot, buildMerkleTree(asLeaves(item.ballotLeaves)).root)
      && Number(stored.ballotCount) === item.ballotCount
      && Boolean(stored.finalized) === item.finalized;
  });

  const recordedReceipts = last ? asLeaves(last.receiptLeaves) : [];
  const recordedBallots = last ? asLeaves(last.ballotLeaves) : [];
  const lostReceipts = missingCount(recordedReceipts, now.receipts.leaves);
  const lostBallots = missingCount(recordedBallots, now.ballots.leaves);
  const pending = now.ballots.leaves.length - (recordedBallots.length - lostBallots);
  const finalized = Boolean(onChain.finalized);

  const checks = [
    { key: "chain", label: "Chuỗi băm trên hợp đồng thông minh liền mạch", passed: chainValid },
    { key: "records", label: "Bản ghi trong cơ sở dữ liệu khớp với blockchain", passed: recordsMatch },
    { key: "setup", label: "Thông tin cuộc bầu cử và ứng viên không bị sửa", passed: same(now.setupHash, onChain.setupHash) },
    { key: "voters", label: "Danh sách cử tri khớp với gốc Merkle đã niêm phong", passed: same(now.voters.root, onChain.voterRoot) },
    { key: "receipts", label: "Các biên nhận đã ghi sổ còn nguyên vẹn", passed: lostReceipts === 0 },
    { key: "ballots", label: "Các lá phiếu ẩn danh đã ghi sổ còn nguyên vẹn", passed: lostBallots === 0 },
    { key: "counts", label: "Số biên nhận bằng số lá phiếu", passed: snapshot.participations.length === snapshot.ballots.length }
  ];
  if (finalized) checks.push({ key: "final", label: "Không phát sinh phiếu sau khi chốt sổ", passed: pending === 0 });

  return { now, onChain, last, checks, pending, finalized, valid: checks.every(check => check.passed) };
}

async function appendCheckpoint(session: ChainSession, contract: Contract, ledger: { id: string; electionRef: string }, now: ReturnType<typeof digest>, index: number, finalize: boolean) {
  const ballotCount = now.ballots.leaves.length;
  const tx = await sendLedgerTx(session, contract, "recordCheckpoint", [ledger.electionRef, now.receipts.root, now.ballots.root, ballotCount, finalize]);
  const stored = await callLedger(contract, "getCheckpoint", ledger.electionRef, index);
  await prisma.ledgerCheckpoint.create({
    data: {
      ledgerId: ledger.id, index, ballotCount, finalized: finalize, ...tx,
      receiptRoot: now.receipts.root, ballotRoot: now.ballots.root,
      receiptLeaves: now.receipts.leaves, ballotLeaves: now.ballots.leaves,
      previousHash: String(stored.previousHash), chainHash: String(stored.chainHash)
    }
  });
}

export function sealElection(electionId: string, restart: boolean) {
  return withWriteLock(() => withChain(async session => {
    const snapshot = await loadSnapshot(electionId);
    if (snapshot.status !== "OPEN" && snapshot.status !== "CLOSED") {
      throw new LedgerError(409, "Chỉ niêm phong cuộc bầu cử đang mở hoặc đã đóng.");
    }
    if (snapshot.eligibilities.length === 0) throw new LedgerError(409, "Cuộc bầu cử chưa có cử tri.");
    if (snapshot.participations.length !== snapshot.ballots.length) {
      throw new LedgerError(409, "Số biên nhận và số lá phiếu không khớp.");
    }
    if (snapshot.ballots.length > snapshot.eligibilities.length) {
      throw new LedgerError(409, "Số lá phiếu vượt quá số cử tri.");
    }
    const existing = await activeLedger(electionId, session);
    if (existing && !restart) throw new LedgerError(409, "Cuộc bầu cử này đã được niêm phong.");
    if (existing && !isLocalDevChain()) throw new LedgerError(403, "Chỉ được mở sổ cái mới trên mạng thử nghiệm cục bộ.");

    const { contract, address } = await ensureLedgerContract(session);
    const salt = createAuditSalt();
    const electionRef = createElectionReference();
    const now = digest(snapshot, salt);
    const eligibleCount = now.voters.leaves.length;
    const tx = await sendLedgerTx(session, contract, "sealLedger", [electionRef, now.setupHash, now.voters.root, eligibleCount]);
    const ledger = await prisma.electionLedger.create({
      data: {
        electionId, electionRef, chainId: BigInt(session.chainId), contractAddress: address,
        encryptedSalt: encryptVerificationPayload({ snapshot: { electionRef }, salt }, env.AUDIT_ENCRYPTION_KEY!),
        setupHash: now.setupHash, voterRoot: now.voters.root, voterLeaves: now.voters.leaves, eligibleCount, ...tx
      }
    });
    await appendCheckpoint(session, contract, ledger, now, 0, snapshot.status === "CLOSED");
  }));
}

export function recordCheckpoint(electionId: string) {
  return withWriteLock(() => withChain(async session => {
    const ledger = await activeLedger(electionId, session);
    if (!ledger || !session.contract) throw new LedgerError(409, "Cuộc bầu cử chưa được niêm phong.");
    const snapshot = await loadSnapshot(electionId);
    const state = await inspect(session.contract, ledger, snapshot);
    if (state.finalized) throw new LedgerError(409, "Sổ cái đã được chốt, không thể ghi thêm.");
    if (!state.valid) throw new LedgerError(409, "Dữ liệu không khớp với sổ cái nên không thể ghi thêm mốc mới.");
    const finalize = snapshot.status === "CLOSED";
    if (state.last && state.pending === 0 && !finalize) throw new LedgerError(409, "Chưa có phiếu mới để ghi vào sổ cái.");
    await appendCheckpoint(session, session.contract, ledger, state.now, ledger.checkpoints.length, finalize);
  }));
}

const witnessAttempts = new Map<string, number[]>();

/** Relayed witness transactions cost the publisher gas, so each account gets a small budget. */
function takeWitnessBudget(userId: string) {
  const now = Date.now();
  const recent = (witnessAttempts.get(userId) ?? []).filter(at => now - at < 10 * 60_000);
  if (recent.length >= 10) throw new LedgerError(429, "Bạn đã gửi quá nhiều chữ ký. Vui lòng thử lại sau ít phút.");
  witnessAttempts.set(userId, [...recent, now]);
}

export function addWitness(electionId: string, viewer: Viewer, address: string, signature: string) {
  takeWitnessBudget(viewer.id);
  return withWriteLock(() => withChain(async session => {
    const ledger = await activeLedger(electionId, session);
    if (!ledger || !session.contract) throw new LedgerError(409, "Cuộc bầu cử chưa được niêm phong.");
    const snapshot = await loadSnapshot(electionId);
    assertAccess(snapshot, viewer);
    if (!(await inspect(session.contract, ledger, snapshot)).valid) {
      throw new LedgerError(409, "Không thể ký xác nhận khi dữ liệu không khớp với sổ cái.");
    }
    const head = String((await callLedger(session.contract, "getLedger", ledger.electionRef)).head);
    let walletAddress: string;
    let normalized: string;
    try {
      normalized = Signature.from(signature).serialized;
      walletAddress = verifyMessage(getBytes(witnessMessage(session.chainId, ledger.contractAddress, ledger.electionRef, head)), normalized);
      if (walletAddress !== getAddress(address)) throw new Error("mismatch");
    } catch {
      throw new LedgerError(400, "Chữ ký không hợp lệ hoặc sổ cái vừa thay đổi. Hãy làm mới và ký lại.");
    }
    if (ledger.witnesses.some(item => item.walletAddress === walletAddress && same(item.head, head))) {
      throw new LedgerError(409, "Ví này đã ký xác nhận trạng thái hiện tại của sổ cái.");
    }
    if (ledger.witnesses.length >= 200) throw new LedgerError(429, "Sổ cái đã đạt giới hạn số chữ ký xác nhận.");
    const tx = await sendLedgerTx(session, session.contract, "witness", [ledger.electionRef, normalized]);
    await prisma.ledgerWitness.create({ data: { ledgerId: ledger.id, walletAddress, head, signature: normalized, ...tx } });
  }));
}

export function getLedgerView(electionId: string, viewer: Viewer) {
  return withChain(async session => {
    const snapshot = await loadSnapshot(electionId);
    assertAccess(snapshot, viewer);
    const election = { id: snapshot.id, title: snapshot.title, status: snapshot.status };
    const ledger = await activeLedger(electionId, session);
    if (!ledger || !session.contract) return { election, ledger: null };

    const contract = session.contract;
    const state = await inspect(contract, ledger, snapshot);
    const head = String(state.onChain.head);

    let proofs = null;
    let sampleProof = null;
    if (viewer.role === "ADMIN" && state.last) {
      // The first sorted leaf is an anonymous receipt; no identity is attached.
      const tree = buildMerkleTree(asLeaves(state.last.receiptLeaves));
      const leaf = tree.leaves[0];
      if (leaf) {
        const path = tree.proof(leaf) ?? [];
        sampleProof = {
          checkpointIndex: state.last.index, root: state.last.receiptRoot, leaf, path,
          verified: Boolean(await callLedger(contract, "verifyReceipt", ledger.electionRef, state.last.index, leaf, path))
        };
      }
    }
    if (viewer.role === "STUDENT") {
      const salt = saltOf(ledger);
      const voterTree = buildMerkleTree(asLeaves(ledger.voterLeaves));
      const vLeaf = voterLeaf(salt, snapshot.eligibilities.find(item => item.studentId === viewer.id)!);
      const vPath = voterTree.proof(vLeaf);
      const voter = {
        root: String(state.onChain.voterRoot), leaf: vLeaf, path: vPath ?? [],
        verified: vPath ? Boolean(await callLedger(contract, "verifyVoter", ledger.electionRef, vLeaf, vPath)) : false
      };
      const participation = snapshot.participations.find(item => item.studentId === viewer.id);
      let receipt = null;
      if (participation) {
        const rLeaf = receiptLeaf(salt, participation);
        const target = state.last;
        const rPath = target ? buildMerkleTree(asLeaves(target.receiptLeaves)).proof(rLeaf) : null;
        receipt = {
          receiptId: participation.id, checkpointIndex: target?.index ?? null,
          root: target?.receiptRoot ?? null, leaf: rLeaf, path: rPath ?? [],
          included: Boolean(rPath),
          verified: target && rPath ? Boolean(await callLedger(contract, "verifyReceipt", ledger.electionRef, target.index, rLeaf, rPath)) : false
        };
      }
      proofs = { voter, receipt };
    }

    return {
      election,
      ledger: {
        electionRef: ledger.electionRef, contractAddress: ledger.contractAddress,
        setupHash: ledger.setupHash, voterRoot: ledger.voterRoot, eligibleCount: ledger.eligibleCount,
        transactionHash: ledger.transactionHash, blockNumber: ledger.blockNumber, createdAt: ledger.createdAt.toISOString(),
        chainId: session.chainId, head, finalized: state.finalized, valid: state.valid, pendingBallots: state.pending, checks: state.checks,
        canRestart: viewer.role === "ADMIN" && isLocalDevChain(),
        witnessCount: Number(await callLedger(contract, "witnessCount", ledger.electionRef)),
        sampleProof,
        witnessMessage: witnessMessage(session.chainId, ledger.contractAddress, ledger.electionRef, head),
        checkpoints: ledger.checkpoints.map(item => ({
          index: item.index, receiptRoot: item.receiptRoot, ballotRoot: item.ballotRoot, ballotCount: item.ballotCount,
          previousHash: item.previousHash, chainHash: item.chainHash, finalized: item.finalized,
          transactionHash: item.transactionHash, blockNumber: item.blockNumber, createdAt: item.createdAt.toISOString()
        })),
        witnesses: ledger.witnesses.slice(0, 20).map(item => ({
          walletAddress: item.walletAddress, head: item.head, current: same(item.head, head),
          transactionHash: item.transactionHash, blockNumber: item.blockNumber, createdAt: item.createdAt.toISOString()
        })),
        proofs
      }
    };
  });
}

export async function listLedgerElections(viewer: Viewer) {
  const elections = await prisma.election.findMany({
    where: {
      status: { in: ["OPEN", "CLOSED"] },
      ...(viewer.role === "ADMIN" ? {} : { eligibilities: { some: { studentId: viewer.id } } })
    },
    select: {
      id: true, title: true, status: true,
      _count: { select: { eligibilities: true, ballots: true } },
      merkleLedgers: { select: { electionRef: true, contractAddress: true }, orderBy: { createdAt: "desc" }, take: 1 }
    },
    orderBy: { createdAt: "desc" }
  });
  const sealed = new Set<string>();
  if (elections.some(item => item.merkleLedgers.length > 0)) {
    try {
      await withChain(async session => {
        const contract = session.contract;
        if (!contract || !session.address) return;
        await Promise.all(elections.map(async item => {
          const ledger = item.merkleLedgers[0];
          if (ledger && same(ledger.contractAddress, session.address!) && await callLedger(contract, "hasLedger", ledger.electionRef)) {
            sealed.add(item.id);
          }
        }));
      });
    } catch (error) {
      if (!(error instanceof LedgerError)) throw error;
    }
  }
  return elections.map(item => ({
    id: item.id, title: item.title, status: item.status, sealed: sealed.has(item.id),
    eligibleCount: item._count.eligibilities,
    ballotCount: viewer.role === "ADMIN" ? item._count.ballots : null
  }));
}

/** Alters one recorded ballot in memory to show that the on-chain root no longer matches. */
export function simulateTampering(electionId: string) {
  return withChain(async session => {
    const ledger = await activeLedger(electionId, session);
    if (!ledger || !session.contract) throw new LedgerError(409, "Cuộc bầu cử chưa được niêm phong.");
    const last = ledger.checkpoints[ledger.checkpoints.length - 1];
    const recorded = new Set(asLeaves(last?.ballotLeaves));
    const salt = saltOf(ledger);
    const snapshot = await loadSnapshot(electionId);
    const target = snapshot.ballots.find(item => recorded.has(ballotLeaf(salt, item)));
    if (!last || !target) throw new LedgerError(409, "Cần ít nhất một lá phiếu nguyên vẹn đã ghi sổ để mô phỏng.");

    const replacement = snapshot.candidates.find(c => c.id !== target.candidateId)?.id ?? null;
    const forgedLeaf = ballotLeaf(salt, { ...target, candidateId: replacement ?? "FORGED" });
    const originalLeaf = ballotLeaf(salt, target);
    const forgedRoot = buildMerkleTree([...recorded].map(leaf => leaf === originalLeaf ? forgedLeaf : leaf)).root;
    const onChainRoot = String((await callLedger(session.contract, "getCheckpoint", ledger.electionRef, last.index)).ballotRoot);
    return { checkpointIndex: last.index, onChainRoot, forgedRoot, detected: !same(forgedRoot, onChainRoot) };
  });
}

export async function getNetworkOverview() {
  try {
    return await withChain(async session => {
      const latest = await session.provider.getBlockNumber();
      const numbers = Array.from({ length: Math.min(8, latest + 1) }, (_, i) => latest - i);
      const blocks = await Promise.all(numbers.map(n => session.provider.getBlock(n)));
      const ledgerCount = session.contract ? Number(await callLedger(session.contract, "ledgerCount")) : 0;
      return {
        available: true, message: null, chainId: session.chainId, blockNumber: latest,
        ledgerAddress: session.address, auditAddress: env.AUDIT_CONTRACT_ADDRESS!,
        publisherAddress: session.wallet.address, ledgerCount,
        blocks: blocks.filter(block => block !== null).map(block => ({
          number: block.number, hash: block.hash, parentHash: block.parentHash,
          timestamp: new Date(block.timestamp * 1000).toISOString(),
          transactionCount: block.transactions.length, gasUsed: Number(block.gasUsed)
        }))
      };
    });
  } catch (error) {
    if (error instanceof LedgerError) return { available: false, message: error.message };
    throw error;
  }
}

export function lookupTransaction(hash: string) {
  return withChain(async session => {
    const receipt = await session.provider.getTransactionReceipt(hash);
    const known = [session.address, env.AUDIT_CONTRACT_ADDRESS].filter(Boolean).map(a => a!.toLowerCase());
    const target = (receipt?.to ?? receipt?.contractAddress ?? "").toLowerCase();
    if (!receipt || !known.includes(target)) throw new LedgerError(404, "Không tìm thấy giao dịch của hệ thống bầu cử với mã này.");
    const block = await session.provider.getBlock(receipt.blockNumber);
    const latest = await session.provider.getBlockNumber();
    return {
      hash: receipt.hash, success: receipt.status === 1, blockNumber: receipt.blockNumber, blockHash: receipt.blockHash,
      contract: getAddress(target), contractName: session.address && same(session.address, target) ? "ElectionMerkleLedger" : "ElectionAuditRegistry",
      gasUsed: Number(receipt.gasUsed), confirmations: latest - receipt.blockNumber + 1,
      timestamp: block ? new Date(block.timestamp * 1000).toISOString() : null
    };
  });
}
