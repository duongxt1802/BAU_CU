import { network } from "hardhat";

const { ethers } = await network.create();
const [deployer] = await ethers.getSigners();
const ledger = await ethers.deployContract("ElectionMerkleLedger");
await ledger.waitForDeployment();

const contractAddress = await ledger.getAddress();
const chain = await ethers.provider.getNetwork();
process.stdout.write(JSON.stringify({
  contract: "ElectionMerkleLedger",
  chainId: chain.chainId.toString(),
  owner: deployer.address,
  contractAddress,
  runtimeCodeHash: ethers.keccak256(await ethers.provider.getCode(contractAddress))
}, null, 2) + "\n");
