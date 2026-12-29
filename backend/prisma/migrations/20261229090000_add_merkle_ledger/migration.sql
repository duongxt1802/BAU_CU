-- CreateTable
CREATE TABLE "LedgerDeployment" (
    "id" UUID NOT NULL,
    "chainId" BIGINT NOT NULL,
    "contractAddress" VARCHAR(42) NOT NULL,
    "codeHash" VARCHAR(66) NOT NULL,
    "transactionHash" VARCHAR(66) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerDeployment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ElectionLedger" (
    "id" UUID NOT NULL,
    "electionId" UUID NOT NULL,
    "electionRef" VARCHAR(66) NOT NULL,
    "chainId" BIGINT NOT NULL,
    "contractAddress" VARCHAR(42) NOT NULL,
    "encryptedSalt" TEXT NOT NULL,
    "setupHash" VARCHAR(66) NOT NULL,
    "voterRoot" VARCHAR(66) NOT NULL,
    "voterLeaves" JSONB NOT NULL,
    "eligibleCount" INTEGER NOT NULL,
    "transactionHash" VARCHAR(66) NOT NULL,
    "blockNumber" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ElectionLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerCheckpoint" (
    "id" UUID NOT NULL,
    "ledgerId" UUID NOT NULL,
    "index" INTEGER NOT NULL,
    "receiptRoot" VARCHAR(66) NOT NULL,
    "ballotRoot" VARCHAR(66) NOT NULL,
    "receiptLeaves" JSONB NOT NULL,
    "ballotLeaves" JSONB NOT NULL,
    "ballotCount" INTEGER NOT NULL,
    "previousHash" VARCHAR(66) NOT NULL,
    "chainHash" VARCHAR(66) NOT NULL,
    "finalized" BOOLEAN NOT NULL DEFAULT false,
    "transactionHash" VARCHAR(66) NOT NULL,
    "blockNumber" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerCheckpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerWitness" (
    "id" UUID NOT NULL,
    "ledgerId" UUID NOT NULL,
    "walletAddress" VARCHAR(42) NOT NULL,
    "head" VARCHAR(66) NOT NULL,
    "signature" VARCHAR(132) NOT NULL,
    "transactionHash" VARCHAR(66) NOT NULL,
    "blockNumber" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerWitness_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LedgerDeployment_chainId_createdAt_idx" ON "LedgerDeployment"("chainId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ElectionLedger_electionRef_key" ON "ElectionLedger"("electionRef");

-- CreateIndex
CREATE INDEX "ElectionLedger_electionId_createdAt_idx" ON "ElectionLedger"("electionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerCheckpoint_ledgerId_index_key" ON "LedgerCheckpoint"("ledgerId", "index");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerWitness_ledgerId_walletAddress_head_key" ON "LedgerWitness"("ledgerId", "walletAddress", "head");

-- AddForeignKey
ALTER TABLE "ElectionLedger" ADD CONSTRAINT "ElectionLedger_electionId_fkey" FOREIGN KEY ("electionId") REFERENCES "Election"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerCheckpoint" ADD CONSTRAINT "LedgerCheckpoint_ledgerId_fkey" FOREIGN KEY ("ledgerId") REFERENCES "ElectionLedger"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerWitness" ADD CONSTRAINT "LedgerWitness_ledgerId_fkey" FOREIGN KEY ("ledgerId") REFERENCES "ElectionLedger"("id") ON DELETE CASCADE ON UPDATE CASCADE;

