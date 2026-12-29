import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { authenticate, requireAdmin } from "../middleware/auth.middleware.js";
import { LedgerError } from "../modules/blockchain/ledger-chain.js";
import {
  addWitness, getLedgerView, getNetworkOverview, listLedgerElections,
  lookupTransaction, recordCheckpoint, sealElection, simulateTampering
} from "../modules/blockchain/ledger-service.js";

const router = Router();
router.use(authenticate);

function electionId(req: Request) {
  const parsed = z.string().uuid().safeParse(req.params.id);
  if (!parsed.success) throw new LedgerError(400, "Mã cuộc bầu cử không hợp lệ.");
  return parsed.data;
}

router.get("/network", async (_req, res) => {
  res.json({ data: await getNetworkOverview() });
});

router.get("/transactions/:hash", async (req, res) => {
  const hash = String(req.params.hash);
  if (!/^0x[a-fA-F0-9]{64}$/.test(hash)) throw new LedgerError(400, "Mã giao dịch phải gồm 0x và 64 ký tự thập lục phân.");
  res.json({ data: await lookupTransaction(hash) });
});

router.get("/elections", async (req, res) => {
  res.json({ data: await listLedgerElections(req.user!) });
});

router.get("/elections/:id", async (req, res) => {
  res.json({ data: await getLedgerView(electionId(req), req.user!) });
});

router.post("/elections/:id/seal", requireAdmin, async (req, res) => {
  const id = electionId(req);
  await sealElection(id, req.body?.restart === true);
  res.status(201).json({ message: "Đã niêm phong cuộc bầu cử trên blockchain.", data: await getLedgerView(id, req.user!) });
});

router.post("/elections/:id/checkpoints", requireAdmin, async (req, res) => {
  const id = electionId(req);
  await recordCheckpoint(id);
  const data = await getLedgerView(id, req.user!);
  res.status(201).json({ message: data.ledger?.finalized ? "Đã chốt sổ cái trên blockchain." : "Đã ghi mốc mới vào sổ cái.", data });
});

router.post("/elections/:id/tamper-demo", requireAdmin, async (req, res) => {
  res.json({ data: await simulateTampering(electionId(req)) });
});

const witnessSchema = z.object({
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  signature: z.string().regex(/^0x[a-fA-F0-9]{130}$/)
});

router.post("/elections/:id/witnesses", async (req, res) => {
  const id = electionId(req);
  const parsed = witnessSchema.safeParse(req.body);
  if (!parsed.success) throw new LedgerError(400, "Địa chỉ ví hoặc chữ ký không đúng định dạng.");
  await addWitness(id, req.user!, parsed.data.address, parsed.data.signature);
  res.status(201).json({ message: "Chữ ký xác nhận đã được ghi lên blockchain.", data: await getLedgerView(id, req.user!) });
});

router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (error instanceof LedgerError) return res.status(error.status).json({ message: error.message });
  next(error);
});

export default router;
