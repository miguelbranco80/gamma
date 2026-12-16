// Private trial design. Each candidate starts from the same unmodified source.
export function edits(original) {
  const versions = []
  function edit(intent, reason, example, replacements, witness, policy) {
    let source = original
    for (const [from, to, count = 1] of replacements) {
      if (source.split(from).length !== count + 1) throw Error("Unexpected edit target " + from)
      source = source.replaceAll(from, to)
    }
    versions.push({ source, intent, reason, example, witness, policy })
  }

  edit("refactor",
    "Apply one ratio even when the picture already fits. The target equals the longest edge in that case, making the ratio exactly one.",
    null, [[`  if longest <= limit { edge }
  else {
    let scaled = edge * limit / longest
    if scaled == 0 { 1 } else { scaled }
  }`, `  let target = if longest < limit { longest } else { limit }
  let scaled = edge * target / longest
  if scaled == 0 { 1 } else { scaled }`]])

  edit("refactor",
    "Fit the stored dimensions before swapping axes. A swap preserves the maximum and each output uses the same ratio and lower bound.",
    null, [[`  let width = if image.sideways { image.height } else { image.width }
  let height = if image.sideways { image.width } else { image.height }
  let longest = if width > height { width } else { height }`, `  let longest = if image.width > image.height { image.width } else { image.height }
  let width = fit(image.width, longest, limit)
  let height = fit(image.height, longest, limit)`],
    ["width: fit(width, longest, limit)", "width: if image.sideways { height } else { width }"],
    ["height: fit(height, longest, limit)", "height: if image.sideways { width } else { height }"]])

  edit("refactor",
    "Express pixel limits as strict integral bounds. A nonnegative integral scale result is below one exactly when zero.",
    null, [["self >= 1 && self <= 100000", "self > 0 && self < 100001"],
      ["if scaled == 0", "if scaled < 1"]])

  edit("refactor",
    "Normalize both definitive responses to the presence or absence of a file before displaying the result. Only rejection feeds None.",
    null, [["external Album {", `fn settlement(recipe: Recipe, file: Option<String>) -> Progress {
  match file {
    Some(reference) => ready(reference, recipe)
    None => Failed
  }
}

external Album {`],
      ["enter Finished(ready(file, recipe))", "enter Finished(settlement(recipe, Some(file)))", 2],
      ["enter Finished(Failed)", "enter Finished(settlement(recipe, None))", 2]])

  edit("policy",
    "Use a larger 2048-pixel standard export for tablets. Compact exports keep the old cap.",
    "A 2400 by 1800 noncompact image becomes 2048 by 1536 instead of 1600 by 1200.",
    [["else { 1600 }", "else { 2048 }"]], ["2400x1800-standard", "actions"], { sizes: {
      "2400x1800-standard": [2048, 1536, "jpeg"],
      "1800x2400-standard": [1536, 2048, "png"],
      "1601x1600-standard": [1601, 1600, "jpeg"],
      "100000x1-standard": [1, 2048, "jpeg"]
    }})

  edit("policy",
    "Round scaled lengths to the nearest pixel with ties going up. Keep the one-pixel minimum.",
    "At 1280 by 3, compact mode produces 640 by 2 instead of 640 by 1.",
    [["edge * limit / longest", "(edge * limit + longest / 2) / longest"]],
    ["1280x3-compact", "actions"], { sizes: {
      "1280x3-compact": [640, 2, "jpeg"], "3200x19-compact": [4, 640, "png"]
    }})

  edit("policy",
    "Use lossless PNG for icons up to 256 pixels on each axis, including opaque ones.",
    "A 101 by 73 opaque source now saves as PNG.",
    [["if image.transparent", "if image.transparent || (width <= 256 && height <= 256)"]],
    ["101x73-standard", "actions"], { sizes: {
      "101x73-standard": [101, 73, "png"], "101x73-compact": [73, 101, "png"],
      "1x1-compact": [1, 1, "png"], "256x256-compact": [256, 256, "png"]
    }})

  edit("policy",
    "Check unresolved requests automatically after a minute of inactivity. Keep manual checks available immediately.",
    "After a negative lookup and sixty idle seconds the next pump asks the library again without a tap.",
    [[`state Waiting(recipe) {
    ignore Cancel`, `state Waiting(recipe) after 60s => Poll {
    ignore Cancel
    on Poll => {
      send Album.find(request, timeout: 5s)
      enter LookingUp(recipe)
    }`]], ["quiet-minute", "actions"], { poll: true })

  edit("policy",
    "Allow the owner to stop watching an unconfirmed copy without claiming the remote save was cancelled.",
    "After a missing lookup, Cancel ends tracking as StoppedWatching.",
    [["| Unconfirmed | Ready", "| Unconfirmed | StoppedWatching | Ready"],
      ["state Waiting(recipe) {\n    ignore Cancel", "state Waiting(recipe) {\n    on Cancel => enter Finished(StoppedWatching)"]],
    ["cancel-waiting", "view"], { stop: true })

  edit("mistake",
    "Removing the lower bound can produce a forbidden zero-pixel edge and roll back a valid job.",
    "For a 1 by 100000 image, compact mode needs a 1 by 640 copy.",
    [[`    let scaled = edge * limit / longest
    if scaled == 0 { 1 } else { scaled }`, "    edge * limit / longest"]],
    ["1x100000-compact", "exception", message => message.includes("Pixels") && message.includes("received 0")])

  edit("mistake",
    "Only the manual lookup accidentally switches from the request ID to the photo ID.",
    "After a save timeout and a missing record, tap CheckAgain with different source and export IDs.",
    [[`on CheckAgain => {
      send Album.find(request,`, `on CheckAgain => {
      send Album.find(photo,`]],
    ["late", "actions", actions => actions[3]?.[1].request === "été/雪.raw"])

  edit("mistake",
    "Recovered success displays the export ID in place of the returned file. Direct success is unaffected.",
    "After save timeout, find(export-84) returns offline/93 but Ready points to export-84.",
    [["Found(file) => enter Finished(ready(file,", "Found(file) => enter Finished(ready(request,"]],
    ["lookup", "view", result => result.value?.file === "export-84"])

  edit("mistake",
    "Treating an absent record as a definitive rejection hides a late success.",
    "The first lookup misses, then the record appears. The owner must still be able to request a lookup.",
    [["on Album.find::{Missing | TimedOut} => enter Waiting(recipe)", `on Album.find::Missing => enter Finished(Failed)
    on Album.find::TimedOut => enter Waiting(recipe)`]], ["late", "view", result => result.tag === "Failed"])

  edit("mistake",
    "Repeating the write after a crash can create a second copy. The recipient has no deduplication guarantee.",
    "Kill the worker after the library records the save but before the answer. Restarting should only look it up.",
    [["on Album.save::{TimedOut | UncertainCrash} => {", `on Album.save::UncertainCrash => {
      send Album.save(request, recipe, timeout: 30s)
      enter Rendering(recipe)
    }
    on Album.save::TimedOut => {`]], ["restart", "actions", actions => actions.filter(([op]) => op === "save").length === 2])

  edit("mistake",
    "Extending cancellation into an active render can hide a completed copy from the owner.",
    "Cancel inside the save adapter after it records a copy and before it returns Saved.",
    [["state Rendering(recipe) {\n    ignore Cancel", "state Rendering(recipe) {\n    on Cancel => enter Finished(Cancelled)"]],
    ["cancel-sent", "view", result => result.tag === "Cancelled"])

  return versions
}
