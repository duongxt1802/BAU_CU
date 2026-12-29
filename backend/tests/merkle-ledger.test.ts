import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_ROOT, buildMerkleTree, keyedLeaf, verifyMerkleProof } from "../src/modules/blockchain/merkle.js";

const leaves = (count: number) => Array.from({ length: count }, (_, i) => keyedLeaf("salt", "receipt", String(i)));

test("every leaf of trees with odd and even sizes has a valid proof", () => {
  for (const size of [1, 2, 3, 5, 8, 13]) {
    const tree = buildMerkleTree(leaves(size));
    for (const leaf of tree.leaves) {
      const proof = tree.proof(leaf);
      assert.ok(proof);
      assert.equal(verifyMerkleProof(tree.root, leaf, proof), true);
      assert.equal(verifyMerkleProof(tree.root, keyedLeaf("salt", "receipt", "x"), proof), false);
    }
  }
});

test("merkle root ignores input order and depends on salt and domain", () => {
  assert.equal(buildMerkleTree(leaves(6)).root, buildMerkleTree(leaves(6).reverse()).root);
  assert.equal(buildMerkleTree([]).root, EMPTY_ROOT);
  assert.equal(buildMerkleTree(leaves(2)).proof(keyedLeaf("other", "receipt", "0")), null);
  assert.notEqual(keyedLeaf("salt", "voter", "0"), keyedLeaf("salt", "receipt", "0"));
});
