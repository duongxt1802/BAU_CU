import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Wallet, getBytes } from "ethers";
import jwt from "jsonwebtoken";

test("Merkle ledger seals, checkpoints, proves, detects tampering and finalizes", {
  skip: process.env.EVOTING_LEDGER_INTEGRATION !== "1"
}, async () => {
  const { default: app } = await import("../src/app.js");
  const { env } = await import("../src/config/env.js");
  const { prisma } = await import("../src/config/database.js");
  const suffix = randomUUID().slice(0, 8);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/blockchain`;
  const studentIds: string[] = [];
  let electionId: string | undefined;

  const call = async (token: string, path: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() as any };
  };

  try {
    for (const n of [1, 2, 3]) {
      const student = await prisma.student.create({
        data: { studentCode: `LEDGER${suffix}${n}`, fullName: "Ledger Test", email: `ledger-${suffix}-${n}@example.test`, passwordHash: "x" }
      });
      studentIds.push(student.id);
    }
    const sign = (sub: string, role: string) => jwt.sign({ studentCode: "T", role }, env.JWT_SECRET, { subject: sub, expiresIn: "5m" });
    const admin = sign(randomUUID(), "ADMIN");
    const voter = sign(studentIds[0], "STUDENT");
    const outsider = sign(studentIds[2], "STUDENT");

    const election = await prisma.election.create({
      data: {
        title: `Ledger ${suffix}`, status: "OPEN", createdById: studentIds[0],
        startAt: new Date(Date.now() - 60_000), endAt: new Date(Date.now() + 3_600_000),
        candidates: { create: [{ candidateCode: "A", fullName: "Ứng viên A" }, { candidateCode: "B", fullName: "Ứng viên B" }] },
        eligibilities: { create: studentIds.slice(0, 2).map(studentId => ({ studentId })) }
      },
      include: { candidates: { orderBy: { candidateCode: "asc" } } }
    });
    electionId = election.id;
    const path = `/elections/${electionId}`;
    const vote = async (studentId: string) => {
      await prisma.voteParticipation.create({ data: { electionId: election.id, studentId } });
      return prisma.ballot.create({ data: { electionId: election.id, candidateId: election.candidates[0].id } });
    };

    assert.equal((await call(admin, "/network")).body.data.available, true);
    assert.equal((await call(voter, `${path}/seal`, {})).status, 403);
    assert.equal((await call(outsider, path)).status, 403);

    const sealed = await call(admin, `${path}/seal`, {});
    assert.equal(sealed.status, 201, JSON.stringify(sealed.body));
    assert.equal(sealed.body.data.ledger.valid, true);
    assert.equal((await call(admin, `${path}/seal`, {})).status, 409);
    assert.equal((await call(admin, `${path}/checkpoints`, {})).status, 409);

    const ballot = await vote(studentIds[0]);
    assert.equal((await call(voter, path)).body.data.ledger.proofs.receipt.included, false);
    assert.equal((await call(admin, `${path}/checkpoints`, {})).status, 201);

    const view = (await call(voter, path)).body.data.ledger;
    assert.equal(view.proofs.voter.verified, true);
    assert.equal(view.proofs.receipt.verified, true);
    assert.equal(JSON.stringify(view).includes(ballot.id), false);

    const wallet = Wallet.createRandom();
    const signature = await wallet.signMessage(getBytes(view.witnessMessage));
    assert.equal((await call(voter, `${path}/witnesses`, { address: Wallet.createRandom().address, signature })).status, 400);
    const witnessed = await call(voter, `${path}/witnesses`, { address: wallet.address, signature });
    assert.equal(witnessed.status, 201, JSON.stringify(witnessed.body));
    assert.equal(witnessed.body.data.ledger.witnessCount, 1);
    assert.equal((await call(voter, `${path}/witnesses`, { address: wallet.address, signature })).status, 409);
    assert.equal((await call(voter, `/transactions/${view.transactionHash}`)).body.data.success, true);

    assert.equal((await call(admin, `${path}/tamper-demo`, {})).body.data.detected, true);
    await prisma.ballot.update({ where: { id: ballot.id }, data: { candidateId: election.candidates[1].id } });
    const tampered = (await call(admin, path)).body.data.ledger;
    assert.equal(tampered.valid, false);
    assert.equal(tampered.checks.find((c: any) => c.key === "ballots").passed, false);
    await prisma.ballot.update({ where: { id: ballot.id }, data: { candidateId: election.candidates[0].id } });

    await prisma.election.update({ where: { id: electionId }, data: { status: "CLOSED" } });
    const final = await call(admin, `${path}/checkpoints`, {});
    assert.equal(final.body.data.ledger.finalized, true);
    assert.equal(final.body.data.ledger.valid, true);
    assert.equal((await call(admin, `${path}/checkpoints`, {})).status, 409);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    if (electionId) {
      await prisma.ballot.deleteMany({ where: { electionId } });
      await prisma.election.delete({ where: { id: electionId } });
    }
    await prisma.student.deleteMany({ where: { id: { in: studentIds } } });
    await prisma.$disconnect();
  }
});
