// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";

/// @title MockCash (P-CASH)
/// @notice Stands in for the cash leg (tokenised central bank money, tokenised deposit or
///         e-money token under EU Art. 5(8); Bank accounts or approved alternatives under UK 40.1-40.2).
///         Which settlement asset is used is decided outside the system (EU-S2, UK-S4).
contract MockCash is ERC20, AccessControl {
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");

    constructor(address admin, address minter) ERC20("Mock Cash Token (EUR)", "mEUR") {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(MINTER_ROLE, minter);
    }

    function decimals() public pure override returns (uint8) {
        return 2; // cents
    }

    function mint(address to, uint256 amount) external onlyRole(MINTER_ROLE) {
        _mint(to, amount);
    }
}
