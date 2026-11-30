// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title DvPSettlement (P-DVP)
/// @notice Settles bond against cash in ONE transaction: both legs move or neither does.
/// Requirements addressed: EU-S1 (confirmation; prevent or address fails), EU-S4 (timing),
/// EU-S5 and UK-S3 (DvP), UK-S1 (moment of entry and irrevocability), UK-S2 (intraday finality).
contract DvPSettlement is ReentrancyGuard {
    enum Status { None, Pending, Settled, Cancelled }

    struct Trade {
        address seller;
        address buyer;
        uint256 bondUnits;
        uint256 cashAmount;
        bool buyerConfirmed;
        Status status;
        uint64 enteredAt;  // UK-S1: moment of entry = seller submission
        uint64 settledAt;  // UK-S1/UK-S2: irrevocable once included in a block
        uint32 failedAttempts;
    }

    IERC20 public immutable bond;
    IERC20 public immutable cash;
    uint256 public nextTradeId = 1;
    mapping(uint256 => Trade) public trades;

    event TradeEntered(uint256 indexed id, address indexed seller, address indexed buyer, uint256 bondUnits, uint256 cashAmount);
    event TradeConfirmed(uint256 indexed id, address indexed buyer);
    event TradeSettled(uint256 indexed id, uint64 settledAt);
    event SettlementFailed(uint256 indexed id, string reason);
    event TradeCancelled(uint256 indexed id, address indexed by);

    constructor(IERC20 bond_, IERC20 cash_) {
        bond = bond_;
        cash = cash_;
    }

    function enterTrade(address buyer, uint256 bondUnits, uint256 cashAmount) external returns (uint256 id) {
        require(buyer != address(0) && buyer != msg.sender, "DvP: bad buyer");
        require(bondUnits > 0 && cashAmount > 0, "DvP: zero amount");
        id = nextTradeId++;
        trades[id] = Trade(msg.sender, buyer, bondUnits, cashAmount, false, Status.Pending, uint64(block.timestamp), 0, 0);
        emit TradeEntered(id, msg.sender, buyer, bondUnits, cashAmount);
    }

    /// EU-S1: matching confirmation by the counterparty before settlement.
    function confirmTrade(uint256 id) external {
        Trade storage t = trades[id];
        require(t.status == Status.Pending, "DvP: not pending");
        require(msg.sender == t.buyer, "DvP: only buyer confirms");
        t.buyerConfirmed = true;
        emit TradeConfirmed(id, msg.sender);
    }

    /// @notice Attempts atomic settlement. A failure leaves the trade pending and records
    ///         the reason (EU-S1 "address" a fail) without moving either leg.
    function settle(uint256 id) external nonReentrant returns (bool ok) {
        Trade storage t = trades[id];
        require(t.status == Status.Pending, "DvP: not pending");
        require(t.buyerConfirmed, "DvP: not confirmed");
        require(msg.sender == t.seller || msg.sender == t.buyer, "DvP: not a party");
        try this.executeAtomic(id) {
            t.status = Status.Settled;
            t.settledAt = uint64(block.timestamp);
            emit TradeSettled(id, t.settledAt);
            return true;
        } catch Error(string memory reason) {
            t.failedAttempts += 1;
            emit SettlementFailed(id, reason);
            return false;
        } catch (bytes memory) {
            t.failedAttempts += 1;
            emit SettlementFailed(id, "custom error");
            return false;
        }
    }

    /// @dev Both legs inside one call frame: if either reverts, both are undone.
    function executeAtomic(uint256 id) external {
        require(msg.sender == address(this), "DvP: internal only");
        Trade storage t = trades[id];
        require(bond.transferFrom(t.seller, t.buyer, t.bondUnits), "DvP: bond leg failed");
        require(cash.transferFrom(t.buyer, t.seller, t.cashAmount), "DvP: cash leg failed");
    }

    function cancel(uint256 id) external {
        Trade storage t = trades[id];
        require(t.status == Status.Pending, "DvP: not pending");
        require(msg.sender == t.seller || msg.sender == t.buyer, "DvP: not a party");
        t.status = Status.Cancelled;
        emit TradeCancelled(id, msg.sender);
    }
}
