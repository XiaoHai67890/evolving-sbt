pragma circom 2.2.3;

include "Binding.circom";
include "Eligibility.circom";

// All three M1 trees are fixed depth. The low bit chooses the leaf's side.
template MerkleRoot(depth, tag) {
    signal input leaf;
    signal input index;
    signal input siblings[depth];
    signal output root;

    signal bits[depth] <== Num2Bits(depth)(index);
    signal nodes[depth + 1];
    signal left[depth];
    nodes[0] <== leaf;
    for (var k = 0; k < depth; k++) {
        left[k] <== nodes[k] + bits[k] * (siblings[k] - nodes[k]);
        nodes[k + 1] <== Poseidon(3)([tag, left[k], nodes[k] + siblings[k] - left[k]]);
    }
    root <== nodes[depth];
}

template PrivateAdmission() {
    signal output nullifier;
    signal input holderRoot;
    signal input archiveRoot;
    signal input validityRoot;
    signal input policyTag;
    signal input scope;
    signal input threshold;
    signal input deadline;
    signal input sessionDigestField;

    signal input nk;
    signal input trapdoor;
    signal input holder;
    signal input holderIndex;
    signal input holderSiblings[16];
    signal input tokenId;
    signal input statusWord;
    signal input validitySiblings[16];
    signal input archiveIndex[2];
    signal input archiveSiblings[2][21];
    signal input recordIndex[2];
    signal input expOrdinal[2];
    signal input recordValidUntil[2];
    signal input contentHi[2];
    signal input contentLo[2];

    var HOLDER = 295698173644194845522155184104802098042589164003163033318721720431766131270;
    var RECORD = 104547412977782648499039670542824516533250932241026533318289973153441318899;
    var LIVE = 123572302668420506111493698878565782650915761522280480723160607519495476981;
    var NULLIFIER = 164940115049568024471309361352331877847218034018460711470860673579211006141;
    var NODE_H = 319149225020036191052076594611345601526413693149064264663477589346893027381;
    var NODE_A = 86407611553436168301734501318582333557846877267541556054078542975917483035;
    var NODE_V = 282286613474037482287751680498629965629168341181648043297137028057933929355;

    _ <== Num2Bits(248)(policyTag);
    _ <== Num2Bits(248)(scope);
    _ <== Num2Bits(248)(sessionDigestField);
    _ <== Num2Bits(160)(holder);
    signal zeroHolder <== IsZero()(holder);
    zeroHolder === 0;

    signal commitment <== Binding()(nk, trapdoor);
    signal holderLeaf <== Poseidon(3)([HOLDER, holder, commitment]);
    signal computedH <== MerkleRoot(16, NODE_H)(holderLeaf, holderIndex, holderSiblings);
    computedH === holderRoot;
    nullifier <== Poseidon(3)([NULLIFIER, nk, scope]);

    // The validity path also constrains tokenId to 1..65536.
    signal liveLeaf <== Poseidon(3)([LIVE, tokenId, statusWord]);
    signal computedV <== MerkleRoot(16, NODE_V)(liveLeaf, tokenId - 1, validitySiblings);
    computedV === validityRoot;

    // Exactly the fields committed in the leaves enter the policy check.
    signal single <== Eligibility()(statusWord, threshold, deadline, recordIndex,
        expOrdinal, recordValidUntil);

    signal zeroContent[2];
    signal archiveLeaf[2];
    signal computedA[2];
    for (var k = 0; k < 2; k++) {
        _ <== Num2Bits(128)(contentHi[k]);
        _ <== Num2Bits(128)(contentLo[k]);
        zeroContent[k] <== IsZero()(contentHi[k] + contentLo[k]);
        zeroContent[k] === 0;

        // Both openings share holder, token and policy by construction.
        archiveLeaf[k] <== Poseidon(9)([RECORD, policyTag, tokenId, holder, recordIndex[k],
            expOrdinal[k], recordValidUntil[k], contentHi[k], contentLo[k]]);
        computedA[k] <== MerkleRoot(21, NODE_A)(archiveLeaf[k], archiveIndex[k], archiveSiblings[k]);
        computedA[k] === archiveRoot;
    }

    // The single-contribution case also duplicates the entire archive opening.
    single * (contentHi[0] - contentHi[1]) === 0;
    single * (contentLo[0] - contentLo[1]) === 0;
    single * (archiveIndex[0] - archiveIndex[1]) === 0;
    for (var i = 0; i < 21; i++) {
        single * (archiveSiblings[0][i] - archiveSiblings[1][i]) === 0;
    }
}

component main {public [holderRoot, archiveRoot, validityRoot, policyTag, scope,
    threshold, deadline, sessionDigestField]} = PrivateAdmission();
