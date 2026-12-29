import { AbiCoder, Wallet, concat, getBytes, keccak256 } from "ethers";

const DEMO_KEY = "evoting_demo_witness_key";

export function computeMerkleRoot(leaf: string, path: string[]) {
  return path.reduce((node, sibling) => {
    const [left, right] = node.toLowerCase() < sibling.toLowerCase() ? [node, sibling] : [sibling, node];
    return keccak256(concat(["0x01", left, right]));
  }, keccak256(concat(["0x00", leaf])));
}

export function flipLastNibble(hash: string) {
  const last = (parseInt(hash.slice(-1), 16) ^ 1).toString(16);
  return hash.slice(0, -1) + last;
}

/** Rebuilt in the browser so the wallet signs exactly the ledger state shown on screen. */
export function witnessDigest(chainId: number, contract: string, electionRef: string, head: string) {
  return keccak256(AbiCoder.defaultAbiCoder().encode(
    ["string", "uint256", "address", "bytes32", "bytes32"],
    ["E-VOTING-WITNESS-V1", chainId, contract, electionRef, head]
  ));
}

export async function signWitness(digest: string) {
  let key = sessionStorage.getItem(DEMO_KEY);
  if (!key) {
    key = Wallet.createRandom().privateKey;
    sessionStorage.setItem(DEMO_KEY, key);
  }
  const wallet = new Wallet(key);
  return { address: wallet.address, signature: await wallet.signMessage(getBytes(digest)) };
}
