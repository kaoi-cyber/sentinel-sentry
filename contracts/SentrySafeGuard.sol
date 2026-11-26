// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Minimal view of a Safe (v1.4.1) used by the guard.
interface ISafe {
    function nonce() external view returns (uint256);
    function isOwner(address owner) external view returns (bool);
    function getTransactionHash(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        uint256 _nonce
    ) external view returns (bytes32);
}

/// @title SentrySafeGuard — the Sentinel Sentry agent as a co-signer with a veto on a Safe multisig.
/// @notice Attach with Safe.setGuard(). Before ANY Safe transaction executes:
///   1. delegatecall is refused unless the target is on the allowlist (e.g. MultiSendCallOnly).
///      This is the Bybit pattern: signers approved a delegatecall that replaced the wallet's logic.
///   2. The exact Safe transaction hash must have been approved by the Sentry agent, which decodes
///      the raw transaction itself instead of trusting what the signers' screens showed.
/// The humans keep the final word: if Sentry is wrong or offline, any Safe owner can request an
/// override, which only works after a public delay — so a bypass can never happen silently.
contract SentrySafeGuard {
    address public immutable sentinel;
    uint256 public immutable overrideDelay;
    mapping(address => bool) public delegateAllowed;

    mapping(address => mapping(bytes32 => bool)) public approved;
    mapping(address => mapping(bytes32 => string)) public flagReason;
    mapping(address => mapping(bytes32 => uint256)) public overrideRequestedAt;

    event SentryApproved(address indexed safe, bytes32 indexed safeTxHash);
    event SentryFlagged(address indexed safe, bytes32 indexed safeTxHash, string reason);
    event OverrideRequested(address indexed safe, bytes32 indexed safeTxHash, address indexed owner, uint256 executableAt);
    event OverrideUsed(address indexed safe, bytes32 indexed safeTxHash);
    event Executed(address indexed safe, bytes32 indexed safeTxHash, bool success);

    error NotSentinel();
    error NotSafeOwner();

    constructor(address _sentinel, uint256 _overrideDelay, address[] memory _delegateAllowed) {
        sentinel = _sentinel;
        overrideDelay = _overrideDelay;
        for (uint256 i = 0; i < _delegateAllowed.length; i++) delegateAllowed[_delegateAllowed[i]] = true;
    }

    // ------------------------------------------------------------ the agent

    function approveTx(address safe, bytes32 safeTxHash) external {
        if (msg.sender != sentinel) revert NotSentinel();
        approved[safe][safeTxHash] = true;
        delete flagReason[safe][safeTxHash];
        emit SentryApproved(safe, safeTxHash);
    }

    function flagTx(address safe, bytes32 safeTxHash, string calldata reason) external {
        if (msg.sender != sentinel) revert NotSentinel();
        approved[safe][safeTxHash] = false;
        flagReason[safe][safeTxHash] = reason;
        emit SentryFlagged(safe, safeTxHash, reason);
    }

    // ------------------------------------------------------------ the humans' escape hatch

    function requestOverride(address safe, bytes32 safeTxHash) external {
        if (!ISafe(safe).isOwner(msg.sender)) revert NotSafeOwner();
        if (overrideRequestedAt[safe][safeTxHash] == 0) overrideRequestedAt[safe][safeTxHash] = block.timestamp;
        emit OverrideRequested(safe, safeTxHash, msg.sender, overrideRequestedAt[safe][safeTxHash] + overrideDelay);
    }

    // ------------------------------------------------------------ Safe Guard interface

    function checkTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address payable refundReceiver,
        bytes calldata, /* signatures */
        address /* msgSender */
    ) external {
        // Rule 1 (on-chain, no exceptions): no delegatecall to unknown code.
        require(operation == 0 || delegateAllowed[to], "Sentry: delegatecall to an unapproved contract");

        // The Safe has already increased its nonce, so the hash uses nonce - 1.
        bytes32 h = ISafe(msg.sender).getTransactionHash(to, value, data, operation, safeTxGas, baseGas, gasPrice, gasToken, refundReceiver, ISafe(msg.sender).nonce() - 1);

        // Rule 2: Sentry approved this exact transaction…
        if (approved[msg.sender][h]) {
            delete approved[msg.sender][h];
            return;
        }
        // …or the owners requested an override and waited out the public delay.
        uint256 requested = overrideRequestedAt[msg.sender][h];
        if (requested != 0 && block.timestamp >= requested + overrideDelay) {
            delete overrideRequestedAt[msg.sender][h];
            emit OverrideUsed(msg.sender, h);
            return;
        }
        string memory reason = flagReason[msg.sender][h];
        if (bytes(reason).length > 0) revert(string.concat("Sentry blocked: ", reason));
        revert("Sentry has not approved this transaction");
    }

    function checkAfterExecution(bytes32 txHash, bool success) external {
        emit Executed(msg.sender, txHash, success);
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0xe6d7a83a /* Safe Guard */ || interfaceId == 0x01ffc9a7 /* ERC165 */;
    }
}
