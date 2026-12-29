// SPDX-License-Identifier: MIT
pragma solidity ^0.8.39;

/// @title ElectionMerkleLedger
/// @notice Append-only, hash-chained ledger of Merkle roots for an election.
/// @dev Only salted hashes and aggregate counts are stored. Voter identities and choices stay off-chain.
contract ElectionMerkleLedger {
    struct Ledger {
        bytes32 setupHash;
        bytes32 voterRoot;
        bytes32 head;
        uint64 eligibleCount;
        uint64 ballotCount;
        uint64 sealedAt;
        bool finalized;
    }

    struct Checkpoint {
        bytes32 receiptRoot;
        bytes32 ballotRoot;
        bytes32 previousHash;
        bytes32 chainHash;
        uint64 ballotCount;
        uint64 recordedAt;
        uint64 blockNumber;
        bool finalized;
    }

    uint256 private constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    address public owner;
    uint256 public ledgerCount;

    mapping(bytes32 => Ledger) private ledgers;
    mapping(bytes32 => Checkpoint[]) private checkpoints;
    mapping(bytes32 => mapping(address => bytes32)) public witnessedHead;
    mapping(bytes32 => uint256) public witnessCount;

    error Unauthorized();
    error InvalidInput();
    error LedgerExists();
    error LedgerNotFound();
    error LedgerFinalized();
    error InvalidBallotCount();
    error InvalidCheckpoint();
    error InvalidSignature();
    error AlreadyWitnessed();

    event LedgerSealed(bytes32 indexed electionRef, bytes32 setupHash, bytes32 voterRoot, uint64 eligibleCount);
    event CheckpointRecorded(
        bytes32 indexed electionRef,
        uint256 indexed index,
        bytes32 chainHash,
        uint64 ballotCount,
        bool finalized
    );
    event LedgerWitnessed(bytes32 indexed electionRef, address indexed witness, bytes32 head);

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier ledgerExists(bytes32 electionRef) {
        if (ledgers[electionRef].sealedAt == 0) revert LedgerNotFound();
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    /// @notice Seals the election setup and the voter roll before checkpoints are accepted.
    function sealLedger(bytes32 electionRef, bytes32 setupHash, bytes32 voterRoot, uint64 eligibleCount)
        external
        onlyOwner
    {
        if (electionRef == bytes32(0) || setupHash == bytes32(0) || voterRoot == bytes32(0) || eligibleCount == 0) {
            revert InvalidInput();
        }
        if (ledgers[electionRef].sealedAt != 0) revert LedgerExists();

        bytes32 genesis = keccak256(abi.encode(electionRef, setupHash, voterRoot, eligibleCount));
        ledgers[electionRef] = Ledger(setupHash, voterRoot, genesis, eligibleCount, 0, uint64(block.timestamp), false);
        ledgerCount++;
        emit LedgerSealed(electionRef, setupHash, voterRoot, eligibleCount);
    }

    /// @notice Appends a checkpoint linked to the previous hash. Counts can only grow.
    function recordCheckpoint(
        bytes32 electionRef,
        bytes32 receiptRoot,
        bytes32 ballotRoot,
        uint64 ballotCount,
        bool finalize
    ) external onlyOwner ledgerExists(electionRef) returns (uint256 index) {
        if (receiptRoot == bytes32(0) || ballotRoot == bytes32(0)) revert InvalidInput();
        Ledger storage ledger = ledgers[electionRef];
        if (ledger.finalized) revert LedgerFinalized();
        if (ballotCount < ledger.ballotCount || ballotCount > ledger.eligibleCount) revert InvalidBallotCount();

        bytes32 previousHash = ledger.head;
        uint64 recordedAt = uint64(block.timestamp);
        bytes32 chainHash = _link(previousHash, receiptRoot, ballotRoot, ballotCount, recordedAt, finalize);

        index = checkpoints[electionRef].length;
        checkpoints[electionRef].push(
            Checkpoint(receiptRoot, ballotRoot, previousHash, chainHash, ballotCount, recordedAt, uint64(block.number), finalize)
        );
        ledger.head = chainHash;
        ledger.ballotCount = ballotCount;
        ledger.finalized = finalize;
        emit CheckpointRecorded(electionRef, index, chainHash, ballotCount, finalize);
    }

    /// @notice Digest a witness signs to acknowledge the current ledger head.
    function witnessDigest(bytes32 electionRef, bytes32 head) public view returns (bytes32) {
        bytes32 inner = keccak256(abi.encode("E-VOTING-WITNESS-V1", block.chainid, address(this), electionRef, head));
        return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", inner));
    }

    /// @notice Records an ECDSA witness signature over the current head. The owner relays it.
    function witness(bytes32 electionRef, bytes calldata signature)
        external
        onlyOwner
        ledgerExists(electionRef)
        returns (address signer)
    {
        bytes32 head = ledgers[electionRef].head;
        signer = recoverSigner(witnessDigest(electionRef, head), signature);
        if (witnessedHead[electionRef][signer] == head) revert AlreadyWitnessed();
        if (witnessedHead[electionRef][signer] == bytes32(0)) witnessCount[electionRef]++;
        witnessedHead[electionRef][signer] = head;
        emit LedgerWitnessed(electionRef, signer, head);
    }

    function recoverSigner(bytes32 digest, bytes calldata signature) public pure returns (address signer) {
        if (signature.length != 65) revert InvalidSignature();
        bytes32 r = bytes32(signature[0:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if (v < 27) v += 27;
        if ((v != 27 && v != 28) || uint256(s) > HALF_N) revert InvalidSignature();
        signer = ecrecover(digest, v, r, s);
        if (signer == address(0)) revert InvalidSignature();
    }

    function getLedger(bytes32 electionRef) external view ledgerExists(electionRef) returns (Ledger memory) {
        return ledgers[electionRef];
    }

    function hasLedger(bytes32 electionRef) external view returns (bool) {
        return ledgers[electionRef].sealedAt != 0;
    }

    function checkpointCount(bytes32 electionRef) external view returns (uint256) {
        return checkpoints[electionRef].length;
    }

    function getCheckpoint(bytes32 electionRef, uint256 index) external view returns (Checkpoint memory) {
        if (index >= checkpoints[electionRef].length) revert InvalidCheckpoint();
        return checkpoints[electionRef][index];
    }

    function verifyVoter(bytes32 electionRef, bytes32 leaf, bytes32[] calldata proof)
        external
        view
        ledgerExists(electionRef)
        returns (bool)
    {
        return _verify(ledgers[electionRef].voterRoot, leaf, proof);
    }

    function verifyReceipt(bytes32 electionRef, uint256 index, bytes32 leaf, bytes32[] calldata proof)
        external
        view
        returns (bool)
    {
        if (index >= checkpoints[electionRef].length) revert InvalidCheckpoint();
        return _verify(checkpoints[electionRef][index].receiptRoot, leaf, proof);
    }

    /// @notice Recomputes every link from genesis to head.
    function verifyChain(bytes32 electionRef) external view ledgerExists(electionRef) returns (bool) {
        Ledger memory ledger = ledgers[electionRef];
        bytes32 running = keccak256(abi.encode(electionRef, ledger.setupHash, ledger.voterRoot, ledger.eligibleCount));
        Checkpoint[] storage list = checkpoints[electionRef];
        for (uint256 i = 0; i < list.length; i++) {
            Checkpoint memory item = list[i];
            if (item.previousHash != running) return false;
            running = _link(running, item.receiptRoot, item.ballotRoot, item.ballotCount, item.recordedAt, item.finalized);
            if (item.chainHash != running) return false;
        }
        return running == ledger.head;
    }

    function _link(bytes32 previousHash, bytes32 receiptRoot, bytes32 ballotRoot, uint64 ballotCount, uint64 recordedAt, bool finalized)
        private
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(previousHash, receiptRoot, ballotRoot, ballotCount, recordedAt, finalized));
    }

    function _verify(bytes32 root, bytes32 leaf, bytes32[] calldata proof) private pure returns (bool) {
        // Domain separation keeps inner nodes from being accepted as leaves.
        bytes32 computed = keccak256(abi.encodePacked(bytes1(0x00), leaf));
        for (uint256 i = 0; i < proof.length; i++) {
            bytes32 sibling = proof[i];
            computed = computed < sibling
                ? keccak256(abi.encodePacked(bytes1(0x01), computed, sibling))
                : keccak256(abi.encodePacked(bytes1(0x01), sibling, computed));
        }
        return computed == root;
    }
}
