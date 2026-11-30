// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title ReentrantCash: ADVERSARIAL test token (never deploy)
/// @notice A cash token whose transferFrom tries to re-enter the settlement contract while the
///         cash leg is being paid: first through settle(), then through executeAtomic().
contract ReentrantCash is ERC20 {
    address public target;
    uint256 public tradeId;
    bool public armed;
    uint256 public reentryAttempts;
    uint256 public reentryBlocked;

    constructor() ERC20("Reentrant Cash (test)", "rEUR") {}

    function decimals() public pure override returns (uint8) { return 2; }

    function mint(address to, uint256 amount) external { _mint(to, amount); }

    function arm(address target_, uint256 tradeId_) external {
        target = target_;
        tradeId = tradeId_;
        armed = true;
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        if (armed) {
            armed = false;
            reentryAttempts += 2;
            (bool ok1, ) = target.call(abi.encodeWithSignature("settle(uint256)", tradeId));
            if (!ok1) reentryBlocked += 1;
            (bool ok2, ) = target.call(abi.encodeWithSignature("executeAtomic(uint256)", tradeId));
            if (!ok2) reentryBlocked += 1;
        }
        return super.transferFrom(from, to, value);
    }
}
