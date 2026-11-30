// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "./BondToken.sol";

/// @title BondTokenMutant: NEGATIVE CONTROL for the test suite (never deploy)
/// @notice Identical to BondToken except that every transfer control is removed from _update.
///         The invariant tests should detect violations against this contract; if they did not,
///         the tests would be too weak to support the claims made for BondToken.
contract BondTokenMutant is BondToken {
    constructor(
        string memory name_, string memory symbol_, EligibilityRegistry registry_,
        uint256 denominationEUR_, uint256 issueFaceValueEUR_, uint16 couponBps_, uint64 maturityDate_,
        address admin, address issuer, address operator
    ) BondToken(name_, symbol_, registry_, denominationEUR_, issueFaceValueEUR_, couponBps_, maturityDate_, admin, issuer, operator) {}

    function _update(address from, address to, uint256 value) internal override {
        ERC20._update(from, to, value); // mutation: registry, freeze and pause checks skipped
    }
}
