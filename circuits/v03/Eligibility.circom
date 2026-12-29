pragma circom 2.2.3;

include "circomlib/circuits/bitify.circom";
include "circomlib/circuits/comparators.circom";

// A binary mux uses each already-constrained index bit once per level.
template Select32() {
    signal input values[32];
    signal input bits[5];
    signal output selected;
    signal nodes[63];
    for (var i = 0; i < 32; i++) nodes[31 + i] <== values[i];
    for (var level = 0; level < 5; level++) {
        var width = 1 << (4 - level);
        for (var i = width - 1; i < 2 * width - 1; i++) {
            nodes[i] <== nodes[2*i + 1] + bits[level] * (nodes[2*i + 2] - nodes[2*i + 1]);
        }
    }
    selected <== nodes[0];
}

// Both operands are range checked at the caller. Zero has no expiry.
template CoversDeadline() {
    signal input until;
    signal input deadline;
    signal expired <== LessThan(64)([until, deadline]);
    expired * until === 0;
}

// Predicate over two authenticated slots and a status word. The caller opens
// the same inputs against A and V. "single" controls full padding in the caller.
template Eligibility() {
    signal input statusWord;
    signal input threshold;
    signal input deadline;
    signal input recordIndex[2];
    signal input expOrdinal[2];
    signal input recordValidUntil[2];
    signal output single;

    _ <== Num2Bits(64)(deadline);
    (threshold - 1) * (threshold - 2) === 0;
    signal status[161] <== Num2Bits(161)(statusWord);
    status[0] === 1;
    var namespaceUntil = 0;
    for (var bit = 0; bit < 64; bit++) namespaceUntil += (1 << bit) * status[1 + bit];
    component namespaceExpiry = CoversDeadline();
    namespaceExpiry.until <== namespaceUntil;
    namespaceExpiry.deadline <== deadline;

    // A nonnegative sum is zero exactly when both version bits are clear.
    signal versionFlags[32];
    signal experienceFlags[32];
    for (var j = 0; j < 32; j++) {
        versionFlags[j] <== status[65 + j] + status[97 + j];
        experienceFlags[j] <== status[129 + j];
    }

    signal slotBits[2][5];
    signal ordinalBits[2][5];
    signal badVersion[2];
    signal badExperience[2];
    component expiry[2];
    for (var k = 0; k < 2; k++) {
        slotBits[k] <== Num2Bits(5)(recordIndex[k]);
        ordinalBits[k] <== Num2Bits(5)(expOrdinal[k]);
        _ <== Num2Bits(5)(recordIndex[k] - expOrdinal[k]);
        _ <== Num2Bits(64)(recordValidUntil[k]);
        expiry[k] = CoversDeadline();
        expiry[k].until <== recordValidUntil[k];
        expiry[k].deadline <== deadline;
        badVersion[k] <== Select32()(versionFlags, slotBits[k]);
        badExperience[k] <== Select32()(experienceFlags, ordinalBits[k]);
        badVersion[k] === 0;
        badExperience[k] === 0;
    }

    single <== 2 - threshold;
    signal sameSlot <== IsEqual()([recordIndex[0], recordIndex[1]]);
    signal sameExperience <== IsEqual()([expOrdinal[0], expOrdinal[1]]);
    sameSlot === single;
    sameExperience === single;
    single * (recordValidUntil[0] - recordValidUntil[1]) === 0;
}
