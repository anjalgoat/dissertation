// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";
import "./EligibilityRegistry.sol";

/// @title BondToken: fictional fixed-coupon corporate bond (P-OWN, P-CAP, P-FRZ, P-ROLE, P-LOG)
/// @notice The token contract is the ownership record: one unit = one bond of `denomination`.
///         Coupon and redemption are recorded as terms only (out of scope in the specification).
contract BondToken is ERC20, AccessControl {
    bytes32 public constant ISSUER_ROLE = keccak256("ISSUER_ROLE");
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");

    /// EU-T2: Regulation (EU) 2022/858 Art. 3(1)(b): bond issue below EUR 1bn.
    uint256 public constant PILOT_ISSUE_LIMIT_EUR = 1_000_000_000;

    EligibilityRegistry public immutable registry;
    uint256 public immutable denominationEUR; // face value per unit, whole EUR
    uint256 public immutable issueCapUnits;   // P-CAP
    uint16 public immutable couponBps;        // terms only
    uint64 public immutable maturityDate;     // terms only

    bool public issuanceClosed;
    bool public transfersPaused;
    mapping(address => bool) public frozen;

    bool private _forced; // set only inside forcedTransfer

    event IssuanceClosed(uint256 totalIssued);
    event AccountFrozen(address indexed account, bool frozen, bytes32 reason);
    event TransfersPaused(bool paused, bytes32 reason);
    event ForcedTransfer(address indexed from, address indexed to, uint256 amount, bytes32 reason, address indexed operator);
    event Reconciled(uint256 sumOfBalances, uint256 totalSupply, bool matched, uint256 holdersChecked);

    constructor(
        string memory name_,
        string memory symbol_,
        EligibilityRegistry registry_,
        uint256 denominationEUR_,
        uint256 issueFaceValueEUR_,
        uint16 couponBps_,
        uint64 maturityDate_,
        address admin,
        address issuer,
        address operator
    ) ERC20(name_, symbol_) {
        require(issueFaceValueEUR_ < PILOT_ISSUE_LIMIT_EUR, "Bond: issue size >= EUR 1bn");
        require(denominationEUR_ > 0 && issueFaceValueEUR_ % denominationEUR_ == 0, "Bond: bad denomination");
        registry = registry_;
        denominationEUR = denominationEUR_;
        issueCapUnits = issueFaceValueEUR_ / denominationEUR_;
        couponBps = couponBps_;
        maturityDate = maturityDate_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ISSUER_ROLE, issuer);
        _grantRole(OPERATOR_ROLE, operator);
    }

    function decimals() public pure override returns (uint8) {
        return 0;
    }

    // ---------- Issuance (EU-O8, UK-O2, EU-T2) ----------
    function issue(address to, uint256 units) external onlyRole(ISSUER_ROLE) {
        require(!issuanceClosed, "Bond: issuance closed");
        require(totalSupply() + units <= issueCapUnits, "Bond: issue cap exceeded");
        _mint(to, units);
    }

    function closeIssuance() external onlyRole(ISSUER_ROLE) {
        issuanceClosed = true;
        emit IssuanceClosed(totalSupply());
    }

    // ---------- Operator controls on external direction (UK-T2, US-T2, UK-O7) ----------
    function setFrozen(address account, bool isFrozen, bytes32 reason) external onlyRole(OPERATOR_ROLE) {
        frozen[account] = isFrozen;
        emit AccountFrozen(account, isFrozen, reason);
    }

    function setTransfersPaused(bool paused, bytes32 reason) external onlyRole(OPERATOR_ROLE) {
        transfersPaused = paused;
        emit TransfersPaused(paused, reason);
    }

    /// @notice Rectification / reversal. Recipient must still be eligible and not frozen.
    function forcedTransfer(address from, address to, uint256 units, bytes32 reason) external onlyRole(OPERATOR_ROLE) {
        require(reason != bytes32(0), "Bond: reason required");
        _forced = true;
        _transfer(from, to, units);
        _forced = false;
        emit ForcedTransfer(from, to, units, reason, msg.sender);
    }

    // ---------- Reconciliation (EU-O6, UK-O1) ----------
    function reconcile(address[] calldata holders) external returns (bool matched) {
        uint256 sum;
        for (uint256 i = 0; i < holders.length; i++) {
            for (uint256 j = 0; j < i; j++) require(holders[i] != holders[j], "Bond: duplicate holder");
            sum += balanceOf(holders[i]);
        }
        matched = (sum == totalSupply());
        emit Reconciled(sum, totalSupply(), matched, holders.length);
    }

    // ---------- Transfer controls on every state change (EU-T1, EU-T4, UK-T1, US-T1) ----------
    function _update(address from, address to, uint256 value) internal virtual override {
        if (from == address(0)) {
            // issuance
            require(registry.isEligible(to), "Bond: recipient not eligible");
            require(!frozen[to], "Bond: recipient frozen");
        } else if (to == address(0)) {
            revert("Bond: redemption out of scope");
        } else if (_forced) {
            require(registry.isEligible(to), "Bond: recipient not eligible");
            require(!frozen[to], "Bond: recipient frozen");
        } else {
            require(!transfersPaused, "Bond: transfers paused");
            require(registry.isEligible(from), "Bond: sender not eligible");
            require(registry.isEligible(to), "Bond: recipient not eligible");
            require(!frozen[from], "Bond: sender frozen");
            require(!frozen[to], "Bond: recipient frozen");
        }
        super._update(from, to, value); // reverts on insufficient balance (no overdraft)
    }
}
