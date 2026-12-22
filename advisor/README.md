# Gamma Advisor

Which properties are we missing? The [Advisor](advise.mjs) asks a language model for a few candidate properties or tests. Each proposal includes a reason, an edit meant to break it and the assumptions it needs. A person decides whether that is the intended behavior.

## Try it offline

Use Node 24 from the checkout root. There is no build or installed model requirement for this example.

```sh
app=04-bench/exp4-payments
node advisor/advise.mjs prompt "$app/writer.gamma" "$app/protocol.gamma"
node advisor/advise.mjs suggest example "$app/writer.gamma" "$app/protocol.gamma" <<'JSON'
{"proposals":[{"target":"spec","text":"invariant single_submission: always (sent(Storage.write) <= 1)","why":"A lost receipt should trigger another read.","falsify":"Submit the batch again on a watch timeout.","assumptions":["One batch per Writer instance."]}]}
JSON
node --test advisor/advise.test.mjs
```

The command reads the response from standard input. For an actual model, choose a trusted program that accepts the entire prompt on stdin and returns one JSON object on stdout. With `MODEL_COMMAND` set to its executable and `MODEL_NAME` set to the model version to record, run

```sh
node advisor/advise.mjs suggest "$MODEL_NAME" "$app/writer.gamma" "$app/protocol.gamma" -- "$MODEL_COMMAND"
```

Additional arguments after the executable are passed directly to it. The prompt contains only the files named on the command line. Include imports, accepted specifications, tests or written intent explicitly. The command runs with your ordinary environment and permissions. Inspect the prompt before using a provider that sends source off the machine.

## What to keep

The output is a draft for human review. Only its JSON shape and basic field limits are checked. An invented property, invalid name or incorrectly stated assumption may still appear. A model label is supplied by the operator. The prompt and file digests identify the inputs. Identical proposal text and target keep the same ID across runs, even when the rationale or assumptions change.

For the example above, ask whether a second **issued request** is forbidden. Replaying a request inside an adapter would be a different question. If accepted, place the clause in the owner's inline or [companion contract](../QUICKSTART.md#a-required-specification-file). Place a concrete history in [a test](../QUICKSTART.md#a-test-runs-particular-inputs). Check the intended mistake and pin the accepted property in CI. A later suggestion cannot edit or remove an earlier decision.

The tool writes only to stdout and stderr. Gamma has no dependency on this folder. The [interface tests](advise.test.mjs) use a deterministic stand-in and require no network.
