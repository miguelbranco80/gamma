// Observe fresh verification databases only. These triggers and their
// rows belong to the connection. They share the real outer transaction
// and savepoints, so an aborted retirement leaves no change here either.
import { requireThat,same } from "../model/load.mjs";

const watch = `
  CREATE TEMP TABLE changes_outbox (
    instanceId TEXT, attemptId INTEGER, claimGen INTEGER, status TEXT,
    prevGen INTEGER, prevStatus TEXT, kind TEXT, payload TEXT,
    readonly INTEGER, timeoutMs INTEGER, safeUntilMs INTEGER, revision INTEGER
  );
  CREATE TEMP TRIGGER issued AFTER INSERT ON main.outbox BEGIN
    INSERT INTO changes_outbox VALUES
      (NEW.instance_id, NEW.attempt_id, NEW.claim_gen, NEW.status, NULL, NULL,
       NEW.kind, NEW.payload_json, NEW.readonly, NEW.timeout_ms, NEW.safe_until_ms, NULL);
  END;
  CREATE TEMP TRIGGER changed AFTER UPDATE ON main.outbox BEGIN
    INSERT INTO changes_outbox (instanceId,attemptId,claimGen,status,prevGen,prevStatus,revision)
    VALUES (OLD.instance_id, OLD.attempt_id, NEW.claim_gen,
      CASE WHEN NEW.instance_id IS OLD.instance_id AND NEW.attempt_id IS OLD.attempt_id
            AND NEW.kind IS OLD.kind AND NEW.payload_json IS OLD.payload_json
            AND NEW.readonly IS OLD.readonly AND NEW.timeout_ms IS OLD.timeout_ms
            AND NEW.safe_until_ms IS OLD.safe_until_ms THEN NEW.status ELSE 'Rewritten' END,
      OLD.claim_gen, OLD.status, (SELECT ver FROM envelopes WHERE id = OLD.instance_id));
  END;
  CREATE TEMP TRIGGER deleted AFTER DELETE ON main.outbox BEGIN
    INSERT INTO changes_outbox (instanceId,attemptId,claimGen,status)
      VALUES (OLD.instance_id, OLD.attempt_id, OLD.claim_gen, 'Deleted');
  END;`;

export function outboxJournal({shared=false}={}) {
  const entries = [], actions = [];
  let db,cursor,read,revision,all,boots = 0;
  function mark(instanceId,type,rows,atMs) {
    requireThat(db && !db.isTransaction,"Worker action outside a committed revision");
    const {after} = revision.get(instanceId);
    const requests = rows.map(({attemptId,claimGen})=>({attemptId,claimGen}));
    const entry = {instanceId,type,after,requests,...(atMs !== undefined && {atMs})};
    if (shared) {
      // Own revision alone cannot say whether another caller has arrived.
      entry.order = actions.length;
      entry.revisions = all.all().map(r=>[r.id,r.ver]);
    }
    actions.push(entry);
    return after;
  }
  // Drain before a call, before an observation and before each close.
  // The adapter marks a point in that order without writing to SQLite.
  function drain() {
    if (!db) return;
    requireThat(!db.isTransaction,"Outbox observed inside an open transaction");
    for (const row of read.all(cursor)) {
      const {seq,instanceId,attemptId,claimGen,status,prevGen,prevStatus,kind,payload,readonly,timeoutMs,safeUntilMs} = row;
      cursor = seq;
      const item = {instanceId,attemptId,claimGen,status};
      if (kind !== null) {
        requireThat(readonly === 0 || readonly === 1,"Invalid outbox mode");
        item.command = {attemptId,kind,payload:JSON.parse(payload),readonly:!!readonly,timeoutMs,safeUntilMs};
      } else Object.assign(item,{prevGen,prevStatus});
      if (status === "Dispatched" || status === "Pending" && prevStatus) item.after = row.revision;
      entries.push(item);
    }
  }
  return {
    attach(store) {
      requireThat(!db,"Outbox journal already attached");
      db = store.db;
      db.exec(watch);
      read = db.prepare("SELECT rowid AS seq, * FROM changes_outbox WHERE rowid > ? ORDER BY rowid");
      cursor = 0;
      revision = db.prepare("SELECT ver AS after FROM envelopes WHERE id=?");
      if (shared) all = db.prepare("SELECT id,ver FROM envelopes ORDER BY id");
      if (boots++) for (const {id} of db.prepare("SELECT id FROM envelopes ORDER BY id").all())
        mark(id,"Restart",[]);
    },
    claim(rows,atMs) { mark(rows[0].instanceId,"Claim",rows,atMs); },
    reset(id,attemptId,claimGen,atMs) { mark(id,"Reclaim",[{attemptId,claimGen}],atMs); },
    invoke({instanceId,attemptId,claimGen},atMs) {
      requireThat(db,"Handoff outside an observed boot");
      drain();
      const after = mark(instanceId,"Handoff",[{attemptId,claimGen}],atMs);
      entries.push({instanceId,attemptId,claimGen,status:"Invoked",after});
    },
    detach() { drain(); db = read = revision = all = undefined; },
    forInstance(id) {
      drain();
      const own = e=>e.instanceId === id;
      return {changes:entries.filter(own),work:actions.filter(own)};
    }
  };
}

// Group worker calls at the saved revision they actually observed.
// A reservation may contain multiple requests. Preserve that boundary
// while comparing its members with the ordered, committed SQL changes.
export function workByRevision({id,changes,work,calls}) {
  requireThat(Array.isArray(work) && Array.isArray(changes),"Missing worker order");
  const updates = changes.filter(e=>e.status === "Dispatched" || e.status === "Invoked" ||
    e.status === "Pending" && !e.command);
  let pos = 0, previous = 0, handed = 0, boot = 1;
  const groups = new Map();
  for (const item of work) {
    const {instanceId,type,requests,after,atMs} = item;
    requireThat(id === instanceId && Number.isSafeInteger(after) && after >= 1 && after >= previous &&
      (atMs === undefined || Number.isSafeInteger(atMs) && atMs >= 0),"Invalid worker revision or time");
    previous = after;
    const size = requests.length;
    requireThat(type === "Claim" ? size > 0 : type === "Restart" ? !size :
      ["Reclaim","Handoff"].includes(type) && size === 1,"Invalid worker action");
    if (type === "Restart") boot++;
    if (type === "Handoff") {
      const c = calls[handed++];
      requireThat(c && c.atMs === atMs && (c.boot === undefined || c.boot === boot),
        "Different handoff time or boot");
    }
    for (const r of requests) {
      const expected = type === "Claim" ? "Dispatched" : type === "Reclaim" ? "Pending" : "Invoked";
      const e = updates[pos++];
      requireThat(e?.status === expected && e.after === after && e.attemptId === r.attemptId &&
        e.claimGen === r.claimGen,"Worker order differs from observed changes");
    }
    if (!groups.has(after)) groups.set(after,[]);
    groups.get(after).push(item);
  }
  requireThat(pos === updates.length && handed === calls.length,"Missing observed worker action");
  return groups;
}

// Check each immutable request from issue to reopen. Compare against
// reservations, adapter entries and delivered inputs recorded outside
// the database. A reset leaves the generation unchanged until claim.
export function checkOutbox({transport,history,checkpoints}) {
  const {id,rows,claims,calls,changes} = transport;
  const commands = checkpoints.at(-1).commands;
  const replies = history.filter(h=>!h.rolledBack && h.input.event?.attemptId !== undefined)
    .map(h=>h.input.event);
  const states = new Map();
  const matches = (a,b)=>a && a.attemptId === b.attemptId && a.claimGen === b.claimGen;
  let issued = 0, reserved = 0, invoked = 0, settled = 0;
  requireThat(Array.isArray(changes),"Missing outbox history");
  for (const e of changes) {
    const {instanceId,attemptId,claimGen:g,status,command} = e;
    requireThat(instanceId === id,"Different outbox instance");
    const prev = states.get(attemptId);
    if (!prev) {
      requireThat(status === "Pending" && g === 0 && command?.attemptId === attemptId &&
        same(command,commands[issued++]),"Different initial outbox entry");
      states.set(attemptId,{command,status,g,called:false});
      continue;
    }
    requireThat(!command,"Repeated outbox insert");
    const live = prev.status === "Dispatched";
    if (status === "Invoked") {
      requireThat(live && !prev.called && g === prev.g && matches(calls[invoked++],e),
        "Handoff outside the current reservation");
      prev.called = true;
      continue;
    }
    requireThat(prev.g === e.prevGen && prev.status === e.prevStatus,"Missing outbox change");
    if (status === "Dispatched") {
      requireThat(prev.status === "Pending" && g === prev.g+1 && matches(claims[reserved++],e),
        "Different outbox reservation");
      prev.called = false;
    } else {
      requireThat(g === prev.g,"Generation changed outside a reservation");
      if (status === "Settled") requireThat(live && matches(replies[settled++],e),"Different outbox retirement");
      else if (status === "Pending") requireThat(live && prev.command.readonly,"Illegal outbox reset");
      else requireThat(status === "Cancelled" && (live || prev.status === "Pending"),"Illegal outbox change");
    }
    prev.status = status;
    prev.g = g;
  }
  requireThat(issued === commands.length && reserved === claims.length &&
    invoked === calls.length && settled === replies.length,"Incomplete outbox history");
  const groups = workByRevision(transport);
  for (const v of groups.keys()) requireThat(v <= checkpoints.at(-1).current.version,"Worker after final cut");
  for (const row of rows) {
    const s = states.get(row.attemptId);
    requireThat(s?.g === row.claimGen && s.status === row.status,"Outbox history differs after reopen");
  }
}
