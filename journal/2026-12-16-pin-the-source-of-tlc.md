# A release name did not pin TLC

16 December 2026

The first verification pushes failed before Gamma ran. The archive called `tla2tools.jar` had changed at the same release URL. The [upstream workflow](https://github.com/tlaplus/tlaplus/blob/7c00e6c4f31e587b17fdd8a9a619ddd150d2bd6e/.github/workflows/main.yml#L271-L297) moves the `v1.8.0` tag. Our old copy came from `5e4bb0c`. Today's copy came from `7c00e6c`. Its SHA-256 matched the release asset metadata and its SHA-1 matched the [release notes](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0).

I kept both reviewed binary hashes for the quick local install. CI now uses [an exact source revision](../scripts/prepare-tlc.mjs). A sparse checkout supplies upstream's compiler sources and bundled dependencies, and Ant builds the distribution with the installed JDK. A source build can have different bytes from the distributed jar. Its identity is the source revision and toolchain. The installer refuses to replace an existing jar.

The release and the source build each passed all nine [temporal controls](../04-bench/exp7-pi/driver/model/tiny.mjs). They include cases where the expected result is a counterexample. Keep those controls ahead of the application proofs. They catch a different failure from choosing the wrong bytes.
