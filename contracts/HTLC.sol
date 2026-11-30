// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title HTLC: one leg of a cross-ledger DvP (hash time-locked contract)
/// @notice Deployed once on each ledger. The seller locks bonds on the bond ledger and the buyer
///         locks cash on the cash ledger under the same hash. Revealing the secret to claim one leg
///         lets the other party claim the other leg. Each lock can be refunded after its timelock.
///         Used only to test cross-ledger settlement risk (Bech et al., 2020); not a production design.
contract HTLC is ReentrancyGuard {
    struct Lock {
        address token;
        address sender;
        address recipient;
        uint256 amount;
        bytes32 hashlock;   // sha256(preimage)
        uint64 timelock;    // unix time after which the sender may refund
        bool claimed;
        bool refunded;
    }

    mapping(bytes32 => Lock) public locks;

    event Locked(bytes32 indexed id, address indexed sender, address indexed recipient, address token, uint256 amount, bytes32 hashlock, uint64 timelock);
    event Claimed(bytes32 indexed id, bytes32 preimage);
    event Refunded(bytes32 indexed id);

    function lock(address token, address recipient, uint256 amount, bytes32 hashlock, uint64 timelock)
        external nonReentrant returns (bytes32 id)
    {
        require(amount > 0, "HTLC: zero amount");
        require(timelock > block.timestamp, "HTLC: timelock in past");
        id = keccak256(abi.encode(token, msg.sender, recipient, amount, hashlock, timelock));
        require(locks[id].sender == address(0), "HTLC: exists");
        locks[id] = Lock(token, msg.sender, recipient, amount, hashlock, timelock, false, false);
        require(IERC20(token).transferFrom(msg.sender, address(this), amount), "HTLC: lock failed");
        emit Locked(id, msg.sender, recipient, token, amount, hashlock, timelock);
    }

    function claim(bytes32 id, bytes32 preimage) external nonReentrant {
        Lock storage l = locks[id];
        require(l.sender != address(0), "HTLC: unknown lock");
        require(!l.claimed && !l.refunded, "HTLC: closed");
        require(block.timestamp < l.timelock, "HTLC: expired");
        require(sha256(abi.encodePacked(preimage)) == l.hashlock, "HTLC: bad preimage");
        l.claimed = true;
        require(IERC20(l.token).transfer(l.recipient, l.amount), "HTLC: claim transfer failed");
        emit Claimed(id, preimage);
    }

    function refund(bytes32 id) external nonReentrant {
        Lock storage l = locks[id];
        require(l.sender != address(0), "HTLC: unknown lock");
        require(!l.claimed && !l.refunded, "HTLC: closed");
        require(block.timestamp >= l.timelock, "HTLC: not expired");
        l.refunded = true;
        require(IERC20(l.token).transfer(l.sender, l.amount), "HTLC: refund transfer failed");
        emit Refunded(id);
    }
}
