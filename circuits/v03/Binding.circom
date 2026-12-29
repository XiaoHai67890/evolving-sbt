pragma circom 2.2.3;

include "circomlib/circuits/poseidon.circom";
include "circomlib/circuits/bitify.circom";
include "circomlib/circuits/comparators.circom";

// Tags are the high 248 bits of keccak256("ERC8498/v03/" + name).
// They are circuit constants, independently checked against the M0 vectors.
template Binding() {
    signal input nk;
    signal input trapdoor;
    signal output commitment;

    _ <== Num2Bits(248)(nk);
    _ <== Num2Bits(248)(trapdoor);
    signal zeroKey <== IsZero()(nk);
    signal zeroTrap <== IsZero()(trapdoor);
    zeroKey === 0;
    zeroTrap === 0;

    var COMMIT = 372304117547397322158108837378700262857981523805198546201890800296638928977;
    commitment <== Poseidon(3)([COMMIT, nk, trapdoor]);
}
