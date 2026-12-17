import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const [root, ...ids] = process.argv.slice(2)
const sql = new DatabaseSync(':memory:')
sql.exec(readFileSync('cases.sql','utf8'))
const cases = sql.prepare('SELECT * FROM expectations ORDER BY id').all()

function request(method, payload) {
  return [method, payload]
}
function view(status, ticket = '') {
  return ['display', {status, ticket}, status === 'Pending' ? 'RunnableNow' : 'Blocked']
}
function expected(c) {
  const rows = [view('Pending')]
  for (let i=0; i<c.tests; i++) {
    rows.push(request('Lab.test',{lot:c.lot}))
    if (i+1 < c.tests || c.withdrawal==='lab' || c.route==='Reserve') rows.push(view('Pending'))
  }
  if (c.withdrawal!=='none') {
    rows.push(['withdraw'])
    if (c.withdrawal==='yard') rows.push(view('Pending'))
  }
  if (c.route==='Reserve') {
    rows.push(request('Yard.reserve',{lot:c.lot, bin:c.bin, spaces:c.spaces}))
  }
  rows.push(view(c.status,c.ticket))
  return rows
}

async function run(app, control) {
  let rows, c, reads, writes
  const client = app.createIntake({db:':memory:', externals:{
    Lab:{async test(args) {
      rows.push(request('Lab.test',args))
      if (++reads === 1 && c.retry) return {tag:'TimedOut'}
      if (c.observation==='match' || c.observation==='other') {
        const lot = c.observation==='match' ? c.lot : 'NEIGHBOR'
        return {tag:'Measured',value:{lot,tenths:c.wet}}
      }
      return {tag:c.observation}
    }},
    Yard:{async reserve(args) {
      if (control==='bin') args = {...args,bin:'BIN-OTHER'}
      rows.push(request('Yard.reserve',args))
      if (++writes>1) return {tag:'Booked',value:'SECOND'}
      return c.yard==='Booked' ? {tag:'Booked',value:c.receipt} : {tag:c.yard}
    }},
  }})
  const results = []
  try {
    for (c of cases) {
      const id = String(c.id)
      rows = []
      reads = writes = 0
      let withdrawn = false
      const record = () => {
        const snap = client.get(id)
        const display = app.intakeViews.v1(snap.state)
        if (control==='ticket' && display.status==='Ready') display.ticket=''
        rows.push(['display',display,snap.wake.kind])
        return snap.wake.kind==='RunnableNow'
      }
      try {
        client.create(id,{lot:c.lot,bin:c.bin,kg:c.kg,seed:!!c.seed})
        let pending = record()
        for (let i=0; i<6 && pending; i++) {
          const before = c.withdrawal==='lab' ? c.retry : c.retry+1
          if (!withdrawn && c.withdrawal!=='none' && reads===before && writes===0) {
            withdrawn = true
            rows.push(['withdraw'])
            client.withdraw(id,{eventId:'withdraw-1'})
          } else {
            await client.runner.pump(id)
          }
          pending = record()
        }
        if (pending) rows.push(['sweep limit'])
      } catch (err) {
        // Surface unexpected exceptions instead of treating harness bugs as failures.
        if (err.name!=='RefinementError') throw err
        rows.push(['error',err.name,err.message])
      }
      const want = expected(c)
      if (!isDeepStrictEqual(want,rows)) results.push({id:c.id,actual:rows})
    }
  } finally {
    await client.close()
  }
  return results
}

const path = (file) => resolve(root,file)
const save = (file,obj) => writeFileSync(path(file), JSON.stringify(obj,null,2)+'\n')
save('expected.json',cases.map(c=>({scenario:c,trace:expected(c)})))
const totals = {}
for (const id of ids) {
  const app = await import(pathToFileURL(path(id+'/generated.ts')))
  const diffs = await run(app)
  if (id==='base') {
    assert.deepEqual(diffs,[])
    for (const control of ['bin','ticket']) {
      const failures = (await run(app,control)).map(x=>x.id)
      const target = cases.filter(c=>control==='bin' ? c.route==='Reserve' : c.status==='Ready').map(c=>c.id)
      assert(target.length>0)
      assert.deepEqual(failures,target)
    }
  }
  totals[id]=diffs.length
  save(id+'/differences.json',diffs)
}
console.log(JSON.stringify({scenarios:cases.length,totals}))
sql.close()
