# Thirteen questions for the checker

Before upgrading TLC I wanted cases where we could work out the answers by hand. A bit starts false and can flip. Without fairness it can keep the same value forever. Requiring the continuously available flip to run eventually rules out both ways of getting stuck. Nothing can make a true bit lead to a false *constant* once the bit has become true.

I ran the [thirteen cases](../04-bench/exp7-pi/driver/model/README.md#a-toolchain-control) against the previous CI release, a December 6 development build and [v1.8.0](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0). The previous release gave four false alarms on constant expressions. The other two agreed with the predictions, including all the deliberate failures. This comparison says little about other expressions.

The new release also passed 135 checks on `ed452e0`. I verified the published jar and exercised offline installation with the [new SHA-256 pin](../scripts/prepare-tlc.mjs). Existing local copies stay in place. CI now reruns the tiny model and keeps the results alongside Gamma's evidence. Having a few independently answerable questions about the checker itself helped distinguish a tool issue from a defect in a generated specification.
