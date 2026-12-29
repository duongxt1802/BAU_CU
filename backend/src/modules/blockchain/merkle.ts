import { createHmac } from "node:crypto";
import { AbiCoder, concat, keccak256, toUtf8Bytes } from "ethers";

export const EMPTY_ROOT = keccak256(toUtf8Bytes("E-VOTING-EMPTY-TREE"));

export function keyedLeaf(salt: string, domain: string, value: string) {
  return "0x" + createHmac("sha256", salt).update(`${domain}\n${value}`).digest("hex");
}

function hashLeaf(leaf: string) {
  return keccak256(concat(["0x00", leaf]));
}

function hashPair(a: string, b: string) {
  const [left, right] = a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
  return keccak256(concat(["0x01", left, right]));
}

export type MerkleTree = { root: string; leaves: string[]; proof: (leaf: string) => string[] | null };

/** Sorted-pair Merkle tree compatible with ElectionMerkleLedger. An odd node moves up unchanged. */
export function buildMerkleTree(input: string[]): MerkleTree {
  const leaves = [...new Set(input.map(leaf => leaf.toLowerCase()))].sort();
  if (leaves.length === 0) return { root: EMPTY_ROOT, leaves, proof: () => null };

  const levels: string[][] = [leaves.map(hashLeaf)];
  while (levels[levels.length - 1].length > 1) {
    const level = levels[levels.length - 1];
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(i + 1 < level.length ? hashPair(level[i], level[i + 1]) : level[i]);
    }
    levels.push(next);
  }
  const positions = new Map(leaves.map((leaf, index) => [leaf, index]));

  return {
    root: levels[levels.length - 1][0],
    leaves,
    proof(leaf) {
      let index = positions.get(leaf.toLowerCase());
      if (index === undefined) return null;
      const path: string[] = [];
      for (let depth = 0; depth < levels.length - 1; depth += 1) {
        const sibling = levels[depth][index ^ 1];
        if (sibling !== undefined) path.push(sibling);
        index = Math.floor(index / 2);
      }
      return path;
    }
  };
}

export function verifyMerkleProof(root: string, leaf: string, proof: string[]) {
  return proof.reduce(hashPair, hashLeaf(leaf)).toLowerCase() === root.toLowerCase();
}

export function witnessMessage(chainId: number | bigint, contract: string, electionRef: string, head: string) {
  return keccak256(AbiCoder.defaultAbiCoder().encode(
    ["string", "uint256", "address", "bytes32", "bytes32"],
    ["E-VOTING-WITNESS-V1", chainId, contract, electionRef, head]
  ));
}
