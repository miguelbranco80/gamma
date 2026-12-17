import { mock } from "node:test"
import { setImmediate as turn } from "node:timers/promises"
import { isDeepStrictEqual } from "node:util"

function optional(field) {
  if (field.tag === "None") return null
  if (field.tag === "Some") return field.value
  throw new Error("Unknown board field")
}

// Drive only client methods, the public view and the meter adapter. Stop at
// the first owner-visible deviation in each independent SQLite history.
export async function trace(api, db, steps, fault = null) {
  const key = "bench-7", seen = []
  let clock = 1_700_000_000_000, boot = 0, calls = [], reply, settle, pending
  const meter = {
    async read({ batch, chip }, context) {
      if (fault === "swapped") [batch, chip] = [chip, batch]
      calls.push([batch, chip, context.timeoutMs])
      return reply
    }
  }
  const open = () => api.createTint({
    db, bootId: "boot-" + ++boot, nowMs: () => clock, externals: { Meter: meter }
  })
  let client = open()

  function board() {
    const saved = client.get(key)
    if (saved === null) return null
    const view = api.tintViews.v1(saved.state)
    const worst = optional(view.worst)
    return [view.stage, optional(view.chip), fault === "zero" ? worst || null : worst]
  }

  async function act({ op, input, id }, index) {
    const opts = { eventId: id ?? "action-" + index }
    switch (op) {
      case "create": return client.create(key, input)
      case "scan": return client.scan(key, input, opts)
      case "release": return client.release(key, input, opts)
      case "discard": return client.discard(key, opts)
      case "restart":
        await client.close()
        client = open()
        break
      case "pump":
        reply = input
        await client.runner.pump(key)
        break
      case "hold":
        reply = new Promise(resolve => { settle = resolve })
        pending = client.runner.pump(key)
        await turn()
        break
      case "tick":
        clock += input
        mock.timers.tick(input)
        await turn()
        break
      case "finish":
        settle(input)
        await pending
        pending = null
        await turn()
        break
      default: throw new Error("Unknown action " + op)
    }
  }

  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    for (const [index, step] of steps.entries()) {
      calls = []
      let result = "ok"
      try {
        if ((await act(step, index))?.duplicate) result = "duplicate"
      } catch (error) {
        if (!["RefinementError", "ProtocolError"].includes(error.name)) throw error
        result = "invalid"
      }
      const actual = { board: board(), calls, result }
      seen.push(actual)
      if (!isDeepStrictEqual(actual, step.want)) break
    }
    return seen
  } finally {
    try {
      if (pending) {
        settle({ tag: "Missing" })
        await pending
      }
    } finally {
      mock.timers.reset()
      await client.close()
    }
  }
}
