pragma circom 2.2.3;

include "Binding.circom";

template HolderBind() {
    signal output C;
    signal input bindingContext;
    signal input nk;
    signal input trapdoor;

    // The registry reconstructs this value from the chain, registry and caller.
    _ <== Num2Bits(248)(bindingContext);
    C <== Binding()(nk, trapdoor);
}

component main {public [bindingContext]} = HolderBind();
