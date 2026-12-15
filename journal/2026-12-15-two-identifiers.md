# Two identifiers and one send

I was following a reply value from a state binding to a later request. A smaller program put the string `"saved"` into `Ready` and named the payload `saved_id`. A different machine argument, `savedId`, held `"different"`. Checking succeeded. Executing `send Log.save(saved_id, ...)` sent `"different"`.

The [TypeScript generator](../compiler/src/codegen_ts.rs) printed the state binding literally and converted the reference to camel case. That reference found the argument in an enclosing scope. The old [forwarding analysis](../compiler/src/verify/forward.rs) made the same choice. Agreement between these two tools gave no evidence that either respected the source program.

Local identifiers now have their own spelling in the generated code. The prefix uses a character that cannot appear in a Gamma identifier. Public names at the host boundary still use camel case. The analysis tracks the original identifier until it needs an external key. The [Payout regression](../04-bench/outcomes.test.mjs) expects the authorized ID on both direct and recovery paths. Changing just the send to use the other variable fails.

A separate experiment returned a record with fields `saved_id` and `savedId`. Only the second survived. The host needs an unambiguous field name for each one.
