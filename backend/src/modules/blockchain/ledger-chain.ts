import { Contract, ContractFactory, JsonRpcProvider, Wallet, getAddress, keccak256, type InterfaceAbi } from "ethers";
import { prisma } from "../../config/database.js";
import { env, isAuditPublisherConfigured } from "../../config/env.js";
import { LEDGER_ABI, LEDGER_BYTECODE, LEDGER_CODE_HASH } from "./ledger-artifact.js";

const abi = LEDGER_ABI as unknown as InterfaceAbi;

export class LedgerError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export type ChainSession = {
  provider: JsonRpcProvider;
  wallet: Wallet;
  chainId: number;
  confirmations: number;
  address: string | null;
  contract: Contract | null;
};

export function isLocalDevChain() {
  return env.NODE_ENV !== "production" && env.AUDIT_CHAIN_ID === 31337;
}

let queue: Promise<unknown> = Promise.resolve();

/** Serializes writes so transactions from the single publisher wallet keep ordered nonces. */
export function withWriteLock<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

async function hasLedgerCode(provider: JsonRpcProvider, address: string) {
  const code = await provider.getCode(address);
  return code !== "0x" && keccak256(code) === LEDGER_CODE_HASH;
}

async function resolveAddress(provider: JsonRpcProvider, chainId: number) {
  if (env.LEDGER_CONTRACT_ADDRESS) {
    const address = getAddress(env.LEDGER_CONTRACT_ADDRESS);
    if (!await hasLedgerCode(provider, address)) {
      throw new LedgerError(503, "Mã hợp đồng tại LEDGER_CONTRACT_ADDRESS không khớp với ElectionMerkleLedger.");
    }
    return address;
  }
  const deployment = await prisma.ledgerDeployment.findFirst({
    where: { chainId: BigInt(chainId), codeHash: LEDGER_CODE_HASH },
    orderBy: { createdAt: "desc" }
  });
  if (deployment && await hasLedgerCode(provider, deployment.contractAddress)) return deployment.contractAddress;
  return null;
}

export async function withChain<T>(task: (session: ChainSession) => Promise<T>): Promise<T> {
  if (!isAuditPublisherConfigured()) {
    throw new LedgerError(503, "Chưa cấu hình kết nối blockchain trong backend/.env.");
  }
  try {
    const probe = await fetch(env.AUDIT_RPC_URL!, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: AbortSignal.timeout(4000)
    });
    const body = await probe.json() as { result?: string };
    if (!body.result || Number(BigInt(body.result)) !== env.AUDIT_CHAIN_ID) {
      throw new LedgerError(503, "Mã mạng blockchain không khớp với cấu hình.");
    }
  } catch (error) {
    if (error instanceof LedgerError) throw error;
    throw new LedgerError(503, "Không kết nối được tới nút blockchain. Hãy khởi động nút Hardhat cục bộ.");
  }

  const chainId = env.AUDIT_CHAIN_ID!;
  const provider = new JsonRpcProvider(env.AUDIT_RPC_URL!, chainId, { staticNetwork: true, cacheTimeout: -1 });
  provider.pollingInterval = 300;
  try {
    const wallet = new Wallet(env.AUDIT_PUBLISHER_PRIVATE_KEY!, provider);
    const address = await resolveAddress(provider, chainId);
    const contract = address ? new Contract(address, abi, wallet) : null;
    return await task({ provider, wallet, chainId, confirmations: env.AUDIT_CONFIRMATIONS, address, contract });
  } finally {
    provider.destroy();
  }
}

/** Deploys the ledger automatically on the local development chain only. */
export async function ensureLedgerContract(session: ChainSession) {
  if (session.contract && session.address) return { contract: session.contract, address: session.address };
  if (!isLocalDevChain()) {
    throw new LedgerError(503, "Chưa cấu hình LEDGER_CONTRACT_ADDRESS cho hợp đồng sổ cái.");
  }
  // Keep the audit registry's expected address free on a freshly started local node.
  if (await session.provider.getCode(env.AUDIT_CONTRACT_ADDRESS!) === "0x") {
    throw new LedgerError(503, "Hãy triển khai hợp đồng kiểm toán trước bằng lệnh npm run deploy:audit-registry:localhost.");
  }
  const deployed = await new ContractFactory(abi, LEDGER_BYTECODE, session.wallet).deploy();
  const receipt = await deployed.deploymentTransaction()!.wait(session.confirmations);
  if (!receipt?.contractAddress || receipt.status !== 1) throw new LedgerError(502, "Triển khai hợp đồng sổ cái thất bại.");
  const address = getAddress(receipt.contractAddress);
  await prisma.ledgerDeployment.create({
    data: { chainId: BigInt(session.chainId), contractAddress: address, codeHash: LEDGER_CODE_HASH, transactionHash: receipt.hash }
  });
  return { contract: new Contract(address, abi, session.wallet), address };
}

export async function sendLedgerTx(session: ChainSession, contract: Contract, method: string, args: unknown[]) {
  const tx = await contract.getFunction(method)(...args);
  const receipt = await tx.wait(session.confirmations);
  if (!receipt || receipt.status !== 1) throw new LedgerError(502, "Giao dịch blockchain không thành công.");
  return { transactionHash: String(receipt.hash), blockNumber: Number(receipt.blockNumber) };
}

export function callLedger(contract: Contract, method: string, ...args: unknown[]): Promise<any> {
  return contract.getFunction(method).staticCall(...args);
}
