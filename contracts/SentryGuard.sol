// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title SentryGuard — a treasury that a single laptop can't empty on its own.
/// @notice Three roles:
///   - operator: the work laptop's ops wallet. It can REQUEST withdrawals.
///   - reporter: the Sentinel Sentry agent. It posts device-health reports and can freeze.
///   - owner:    a second device (e.g. a phone wallet). Only it can approve held
///               withdrawals, unfreeze, or change limits.
/// A withdrawal only goes out straight away when the laptop's latest health report is
/// healthy and recent, the guard isn't frozen, and the amount is within the limits.
/// Bigger amounts wait for the owner. Everything else is refused — and the refusal is
/// recorded on-chain as an event instead of reverting, so it stays visible on the explorer.
contract SentryGuard {
    enum Outcome { Sent, Held, Blocked }

    struct Pending {
        address to;
        uint256 amount;
        bool done;
    }

    address public owner;
    address public operator;
    address public reporter;
    address public tripwire;

    uint256 public perTxLimit;
    uint256 public dailyLimit;
    uint256 public maxReportAge;

    bool public frozen;
    string public freezeReason;

    bool public lastHealthy;
    uint256 public lastReportAt;
    bytes32 public lastReportHash;

    uint256 public spentToday;
    uint256 public dayStart;

    Pending[] public pending;

    event Deposited(address indexed from, uint256 amount);
    event HealthReported(bytes32 indexed reportHash, bool healthy, uint256 timestamp);
    event Frozen(address indexed by, string reason);
    event Unfrozen(address indexed by);
    event WithdrawalSent(address indexed to, uint256 amount, uint256 pendingId);
    event WithdrawalHeld(uint256 indexed pendingId, address indexed to, uint256 amount, string reason);
    event WithdrawalBlocked(address indexed to, uint256 amount, string reason);
    event WithdrawalRejected(uint256 indexed pendingId);
    event LimitsChanged(uint256 perTxLimit, uint256 dailyLimit, uint256 maxReportAge);

    error NotOwner();
    error NotOperator();
    error NotReporter();
    error IsFrozen();
    error BadPending();
    error SendFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(
        address _owner,
        address _operator,
        address _reporter,
        address _tripwire,
        uint256 _perTxLimit,
        uint256 _dailyLimit,
        uint256 _maxReportAge
    ) payable {
        owner = _owner;
        operator = _operator;
        reporter = _reporter;
        tripwire = _tripwire;
        perTxLimit = _perTxLimit;
        dailyLimit = _dailyLimit;
        maxReportAge = _maxReportAge;
        dayStart = block.timestamp;
        if (msg.value > 0) emit Deposited(msg.sender, msg.value);
    }

    receive() external payable {
        emit Deposited(msg.sender, msg.value);
    }

    // ---------------------------------------------------------------- reporter

    /// @notice The Sentry agent posts the SHA-256 of its latest device report.
    /// An unhealthy report freezes the guard immediately.
    function reportHealth(bytes32 reportHash, bool healthy) external {
        if (msg.sender != reporter) revert NotReporter();
        lastHealthy = healthy;
        lastReportAt = block.timestamp;
        lastReportHash = reportHash;
        emit HealthReported(reportHash, healthy, block.timestamp);
        if (!healthy && !frozen) _freeze("Device health check failed");
    }

    /// @notice The reporter (e.g. when the tripwire fires) or the owner can freeze.
    function freeze(string calldata reason) external {
        if (msg.sender != reporter && msg.sender != owner) revert NotReporter();
        if (!frozen) _freeze(reason);
    }

    // ---------------------------------------------------------------- operator

    /// @notice The laptop asks to withdraw. Never reverts on a policy refusal:
    /// the outcome is recorded as an event so it is visible on-chain.
    function withdraw(address to, uint256 amount) external returns (Outcome) {
        if (msg.sender != operator) revert NotOperator();

        if (frozen) return _block(to, amount, string.concat("Guard is frozen: ", freezeReason));
        if (!lastHealthy) return _block(to, amount, "Latest device report is not healthy");
        if (block.timestamp - lastReportAt > maxReportAge) return _block(to, amount, "No recent device health report");
        if (amount > address(this).balance) return _block(to, amount, "Not enough funds in the guard");

        _rollDay();
        if (amount > perTxLimit) return _hold(to, amount, "Above the per-payment limit: needs the second device");
        if (spentToday + amount > dailyLimit) return _hold(to, amount, "Above the daily limit: needs the second device");

        spentToday += amount;
        _send(to, amount);
        emit WithdrawalSent(to, amount, type(uint256).max);
        return Outcome.Sent;
    }

    // ---------------------------------------------------------------- owner (second device)

    function approve(uint256 id) external onlyOwner {
        if (frozen) revert IsFrozen();
        if (id >= pending.length || pending[id].done) revert BadPending();
        Pending storage p = pending[id];
        p.done = true;
        _send(p.to, p.amount);
        emit WithdrawalSent(p.to, p.amount, id);
    }

    function reject(uint256 id) external onlyOwner {
        if (id >= pending.length || pending[id].done) revert BadPending();
        pending[id].done = true;
        emit WithdrawalRejected(id);
    }

    function unfreeze() external onlyOwner {
        frozen = false;
        freezeReason = "";
        emit Unfrozen(msg.sender);
    }

    function setLimits(uint256 _perTxLimit, uint256 _dailyLimit, uint256 _maxReportAge) external onlyOwner {
        perTxLimit = _perTxLimit;
        dailyLimit = _dailyLimit;
        maxReportAge = _maxReportAge;
        emit LimitsChanged(_perTxLimit, _dailyLimit, _maxReportAge);
    }

    // ---------------------------------------------------------------- views

    function pendingCount() external view returns (uint256) {
        return pending.length;
    }

    function reportIsFresh() external view returns (bool) {
        return lastHealthy && block.timestamp - lastReportAt <= maxReportAge;
    }

    // ---------------------------------------------------------------- internal

    function _freeze(string memory reason) internal {
        frozen = true;
        freezeReason = reason;
        emit Frozen(msg.sender, reason);
    }

    function _block(address to, uint256 amount, string memory reason) internal returns (Outcome) {
        emit WithdrawalBlocked(to, amount, reason);
        return Outcome.Blocked;
    }

    function _hold(address to, uint256 amount, string memory reason) internal returns (Outcome) {
        pending.push(Pending({to: to, amount: amount, done: false}));
        emit WithdrawalHeld(pending.length - 1, to, amount, reason);
        return Outcome.Held;
    }

    function _rollDay() internal {
        if (block.timestamp >= dayStart + 1 days) {
            dayStart = block.timestamp;
            spentToday = 0;
        }
    }

    function _send(address to, uint256 amount) internal {
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert SendFailed();
    }
}
