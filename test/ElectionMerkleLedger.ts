import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

const ref = ethers.id("ledger-ref");
const setup = ethers.id("setup");
const leaves = ["a", "b", "c"].map(value => ethers.id(value));

function leafHash(leaf: string) {
  return ethers.solidityPackedKeccak256(["bytes1", "bytes32"], ["0x00", leaf]);
}
function nodeHash(a: string, b: string) {
  const [left, right] = a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
  return ethers.solidityPackedKeccak256(["bytes1", "bytes32", "bytes32"], ["0x01", left, right]);
}
const [h0, h1, h2] = leaves.map(leafHash);
const root = nodeHash(nodeHash(h0, h1), h2);

async function deployLedger() {
  const [owner, other] = await ethers.getSigners();
  const ledger = await ethers.deployContract("ElectionMerkleLedger");
  await ledger.sealLedger(ref, setup, root, 3);
  return { ledger, owner, other };
}

describe("ElectionMerkleLedger", function () {
  it("only lets the owner seal a ledger once", async function () {
    const { ledger, other } = await networkHelpers.loadFixture(deployLedger);
    await expect(ledger.connect(other).sealLedger(ethers.id("x"), setup, root, 1)).to.be.revertedWithCustomError(ledger, "Unauthorized");
    await expect(ledger.sealLedger(ref, setup, root, 3)).to.be.revertedWithCustomError(ledger, "LedgerExists");
    await expect(ledger.sealLedger(ethers.ZeroHash, setup, root, 3)).to.be.revertedWithCustomError(ledger, "InvalidInput");
  });

  it("verifies Merkle proofs on-chain", async function () {
    const { ledger } = await networkHelpers.loadFixture(deployLedger);
    expect(await ledger.verifyVoter(ref, leaves[0], [h1, h2])).to.equal(true);
    expect(await ledger.verifyVoter(ref, leaves[2], [nodeHash(h0, h1)])).to.equal(true);
    expect(await ledger.verifyVoter(ref, ethers.id("intruder"), [h1, h2])).to.equal(false);
    await ledger.recordCheckpoint(ref, root, setup, 3, false);
    expect(await ledger.verifyReceipt(ref, 0, leaves[1], [h0, h2])).to.equal(true);
  });

  it("chains checkpoints and enforces count limits", async function () {
    const { ledger } = await networkHelpers.loadFixture(deployLedger);
    await expect(ledger.recordCheckpoint(ref, root, setup, 2, false)).to.emit(ledger, "CheckpointRecorded");
    await expect(ledger.recordCheckpoint(ref, root, setup, 1, false)).to.be.revertedWithCustomError(ledger, "InvalidBallotCount");
    await expect(ledger.recordCheckpoint(ref, root, setup, 4, false)).to.be.revertedWithCustomError(ledger, "InvalidBallotCount");
    await ledger.recordCheckpoint(ref, root, setup, 3, true);
    const first = await ledger.getCheckpoint(ref, 0);
    const second = await ledger.getCheckpoint(ref, 1);
    expect(second.previousHash).to.equal(first.chainHash);
    expect(await ledger.verifyChain(ref)).to.equal(true);
    await expect(ledger.recordCheckpoint(ref, root, setup, 3, false)).to.be.revertedWithCustomError(ledger, "LedgerFinalized");
  });

  it("accepts a witness signature bound to the current head", async function () {
    const { ledger, other } = await networkHelpers.loadFixture(deployLedger);
    const { head } = await ledger.getLedger(ref);
    const { chainId } = await ethers.provider.getNetwork();
    const inner = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
      ["string", "uint256", "address", "bytes32", "bytes32"],
      ["E-VOTING-WITNESS-V1", chainId, await ledger.getAddress(), ref, head]
    ));
    const signature = await other.signMessage(ethers.getBytes(inner));
    await expect(ledger.witness(ref, signature)).to.emit(ledger, "LedgerWitnessed").withArgs(ref, other.address, head);
    expect(await ledger.witnessCount(ref)).to.equal(1n);
    await expect(ledger.witness(ref, signature)).to.be.revertedWithCustomError(ledger, "AlreadyWitnessed");
    await expect(ledger.witness(ref, "0x1234")).to.be.revertedWithCustomError(ledger, "InvalidSignature");
  });
});
