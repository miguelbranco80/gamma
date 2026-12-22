// A finite script for the public runner. There is deliberately no expression
// evaluator, callback or way to fabricate a timer, route or local completion.
import { dirname, resolve } from "node:path";
import { hash, read, requireThat } from "./model/load.mjs";

const units = { ms:1, s:1000, m:60000, h:3600000, d:86400000 };
const word = /^[a-zA-Z_]\w*$/;
const token = /\s+|\/\/[^\n]*|"(?:[^"\\\r\n]|\\.)*"|-?\d+|[a-zA-Z_]\w*|::|==|[{}().,:\[\]]|./gy;

export function scenarios(file) {
  requireThat(file.endsWith(".test.gamma"), "Expected a .test.gamma file");
  const input = read(file);
  const tokens = [];
  let line = 1;
  for (const [text] of input.matchAll(token)) {
    if (!/^\s|^\/\//.test(text)) tokens.push({text, line});
    line += text.split("\n").length - 1;
  }
  tokens.push({text:"",line});
  let at = 0;
  function peek() { return tokens[at].text; }
  function problem(message) { throw new Error(file+":"+tokens[at].line+" "+message); }
  function eat(text) { if (text !== peek()) return false; at++; return true; }
  function need(text) { if (!eat(text)) problem("Expected "+text+", found "+(peek() || "end of file")); }
  function name() { if (!word.test(peek())) problem("Expected a name"); return tokens[at++].text; }
  function route() { let text = name(); need("."); text += "."+name(); if (eat(".")) text += "."+name(); return text; }
  function number() {
    if (!/^-?(0|[1-9]\d*)$/.test(peek()) || !Number.isSafeInteger(Number(peek()))) problem("Expected a safe integer");
    return Number(tokens[at++].text);
  }
  function string() {
    if (!peek().startsWith('"')) problem("Expected a quoted string");
    let value;
    try { value = JSON.parse(peek()); } catch { problem("Invalid string"); }
    at++;
    return value;
  }
  function record() {
    const fields = new Map();
    need("{");
    while (!eat("}")) {
      const key = peek().startsWith('"') ? string() : name();
      if (fields.has(key)) problem("Repeated field "+key);
      need(":");
      fields.set(key,value());
      if (peek() !== "}") need(",");
    }
    return Object.fromEntries(fields);
  }
  function value() {
    if (peek() === "{") return record();
    if (eat("[")) {
      const xs = [];
      while (!eat("]")) { xs.push(value()); if (peek() !== "]") need(","); }
      return xs;
    }
    if (peek().startsWith('"')) return string();
    if (eat("true")) return true;
    if (eat("false")) return false;
    if (eat("null")) return null;
    return number();
  }
  function step() {
    const line = tokens[at].line, op = name();
    const s = {line,op};
    switch (op) {
      case "start": s.id = peek() === "{" ? "main" : name(); s.args = record(); break;
      case "select": case "flush": s.id = name(); break;
      case "send":
        s.kind = name();
        if (eat("(")) { s.payload = value(); need(")"); }
        else if (peek() === "{") s.payload = record();
        break;
      case "reply":
        s.kind = route(); need("::"); s.tag = name();
        if (eat("(")) { s.value = value(); need(")"); }
        break;
      case "allow": s.subject = record(); need("with"); s.evidence = record(); break;
      case "advance": {
        const n = number(), u = name();
        if (!(n > 0 && Object.hasOwn(units,u) && Number.isSafeInteger(n*units[u]))) problem("Expected a positive duration");
        s.ms = n*units[u]; break;
      }
      case "pump": case "restart": break;
      case "expect":
        s.what = name();
        if (s.what === "state") s.tag = name();
        else if (s.what === "view") { s.view = name(); need("=="); s.value = value(); }
        else if (s.what === "pending") { s.kind = route(); if (peek() === "{") s.payload = record(); }
        else if (s.what === "count") {
          s.kind = route(); need("=="); s.count = number();
          if (s.count < 0) problem("Negative count");
        } else if (s.what === "no_pending") { /* no active outbox rows */ }
        else problem("Unknown expectation "+s.what);
        break;
      default: problem("Unknown test step "+op);
    }
    return s;
  }

  const uses = [];
  while (eat("use")) {
    const entry = string();
    if (!entry.endsWith(".gamma") || uses.length === 2) problem("Use a program and optionally its local Writer");
    uses.push(resolve(dirname(file),entry));
  }
  if (!uses.length) problem('Begin with use "./program.gamma"');
  const cases = [], seen = new Set();
  while (peek()) {
    need("test");
    const id = name();
    if (seen.has(id)) problem("Repeated test "+id);
    seen.add(id);
    need("{");
    let schedules = [[]], checks = 0;
    while (!eat("}")) {
      if (eat("any_order")) {
        need("{");
        const actions = [];
        while (!eat("}")) {
          if (actions.length === 5 || !["reply","send","advance"].includes(peek())) problem("Use 2–5 sends, replies or advances per any_order");
          actions.push(step());
        }
        if (actions.length < 2) problem("any_order needs at least two actions");
        const orders = permutations(actions);
        if (orders.length*schedules.length > 120) problem("Exceeded 120 orders per test");
        schedules = schedules.flatMap(prefix => orders.map(order => [...prefix,...order]));
      } else {
        const action = step();
        checks += Number(action.op === "expect");
        for (const order of schedules) order.push(action);
      }
    }
    if (!checks) problem("Test "+id+" needs an expectation");
    cases.push({id,schedules});
  }
  if (!cases.length) problem("Expected at least one test");
  return {uses,cases,digest:hash(input)};
}

function permutations(items) {
  if (items.length === 1) return [items];
  return items.flatMap((s,i) => permutations(items.filter((_,j) => i!==j)).map(rest => [s,...rest]));
}
