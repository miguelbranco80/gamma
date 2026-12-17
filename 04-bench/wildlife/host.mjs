// Adapt the camera's shutter request and receipt to the compiled client.
export function connect(camera) {
  return {
    Camera: {
      async take({ shot }) {
        const result = await camera.expose({
          station: shot.station,
          episode: shot.episode,
          direction: shot.direction,
          frames: shot.frames,
        })
        if (result.full) return { tag: "Full" }
        if (result.timeout) return { tag: "TimedOut" }
        return { tag: "Saved", value: result.receipt }
      },
    },
  }
}
