const [bindings, host, root, millis, id] = process.argv.slice(2)
const api = await import(bindings)
const { openDesk } = await import(host)
const desk = openDesk({ root, boot: 'interrupted', now: () => Number(millis), api, answer: 'crash' })
try {
  await desk.client.runner.pump(id)
  throw new Error('Worker returned without stopping at board commit')
} finally {
  await desk.close()
}
