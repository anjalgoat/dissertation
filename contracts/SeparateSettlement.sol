// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title SeparateSettlement (baseline for failure tests)
/// @notice Delivery and payment are two independent transactions. Each party performs its own
///         leg; nothing links the two. Used only to compare behaviour with DvPSettlement under
///         the same failure conditions (specification, Objective 6).
contract SeparateSettlement {
    struct Trade {
        address seller;
        address buyer;
        uint256 bondUnits;
        uint256 cashAmount;
        bool delivered;
        bool paid;
    }

    IERC20 public immutable bond;
    IERC20 public immutable cash;
    uint256 public nextTradeId = 1;
    mapping(uint256 => Trade) public trades;

    event Delivered(uint256 indexed id);
    event Paid(uint256 indexed id);

    constructor(IERC20 bond_, IERC20 cash_) {
        bond = bond_;
        cash = cash_;
    }

    function enterTrade(address buyer, uint256 bondUnits, uint256 cashAmount) external returns (uint256 id) {
        id = nextTradeId++;
        trades[id] = Trade(msg.sender, buyer, bondUnits, cashAmount, false, false);
    }

    function deliver(uint256 id) external {
        Trade storage t = trades[id];
        require(msg.sender == t.seller && !t.delivered, "Sep: cannot deliver");
        t.delivered = true;
        require(bond.transferFrom(t.seller, t.buyer, t.bondUnits), "Sep: bond leg failed");
        emit Delivered(id);
    }

    function pay(uint256 id) external {
        Trade storage t = trades[id];
        require(msg.sender == t.buyer && !t.paid, "Sep: cannot pay");
        t.paid = true;
        require(cash.transferFrom(t.buyer, t.seller, t.cashAmount), "Sep: cash leg failed");
        emit Paid(id);
    }
}
