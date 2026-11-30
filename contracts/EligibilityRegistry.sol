// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "@openzeppelin/contracts/access/AccessControl.sol";

/// @title EligibilityRegistry (P-ELIG, P-ROLE)
/// @notice Holds the result of an off-chain eligibility assessment. The assessment itself
///         (good repute, competence, KYC/AML, sanctions screening) happens outside the system;
///         a separate registrar records the outcome here and the bond token reads it on every transfer.
/// Requirements addressed: EU-T1, EU-T4, EU-T5, UK-T1, US-T1 (transfer controls).
contract EligibilityRegistry is AccessControl {
    bytes32 public constant REGISTRAR_ROLE = keccak256("REGISTRAR_ROLE");

    struct Entry {
        bool eligible;
        uint64 validUntil; // unix time; re-assessment needed after this
        bytes32 category;  // e.g. "PROFESSIONAL"; recorded, not interpreted by code
    }

    mapping(address => Entry) private _entries;

    event EligibilitySet(address indexed account, uint64 validUntil, bytes32 category, address indexed registrar);
    event EligibilityRevoked(address indexed account, address indexed registrar);

    constructor(address admin, address registrar) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(REGISTRAR_ROLE, registrar);
    }

    function setEligibility(address account, uint64 validUntil, bytes32 category) external onlyRole(REGISTRAR_ROLE) {
        require(account != address(0), "Registry: zero address");
        require(validUntil > block.timestamp, "Registry: expiry in past");
        _entries[account] = Entry(true, validUntil, category);
        emit EligibilitySet(account, validUntil, category, msg.sender);
    }

    function revoke(address account) external onlyRole(REGISTRAR_ROLE) {
        _entries[account].eligible = false;
        emit EligibilityRevoked(account, msg.sender);
    }

    function isEligible(address account) public view returns (bool) {
        Entry memory e = _entries[account];
        return e.eligible && block.timestamp <= e.validUntil;
    }

    function entryOf(address account) external view returns (Entry memory) {
        return _entries[account];
    }
}
