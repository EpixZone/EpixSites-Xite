const assert = require("node:assert/strict");
const test = require("node:test");
const {HYBRID} = require("./xite-addresses.cjs");
const Registry = require("../js/utils/RemovalRegistry.js");
const Client = require("../js/utils/RemovalPolicy.js");

const AUTHORITY = "epix1searchd8hcnyfacvklmszzxwx9ptnf5rde04xf";
const TARGET = "epix12fdtj0j77kltvdw2eqfzw392mr34r2al22mqrf";
const OTHER = "epix1p0stmcza0xjkvv0vnjlk0ypr7xsunt4lxkhgcm";
const POLICY = "epix-xite-removal-v1", NOW = 1793210400;
const clone = value => JSON.parse(JSON.stringify(value));
function snapshot(sequence = 1, action = "remove") {
  return Registry.buildSnapshot({policyId: POLICY, authority: AUTHORITY, sequence,
    issuedAt: NOW - 10, expiresAt: 0, records: [{
      removedKey: Registry.targetKey(POLICY, "address", TARGET), policyId: POLICY,
      subjectKind: "address", action, reasonCode: action === "remove" ? "malware" : "reinstated",
      decisionId: "R-" + sequence, revision: sequence, authority: AUTHORITY
    }]});
}
function info(data) {
  return {content: {address: AUTHORITY, settings: {removals: {
    policyId: POLICY, snapshot: "removals.json", checkpoint: data.checkpoint
  }}}};
}
function setup(data = snapshot(), overrides = {}) {
  const calls = [];
  const page = {local_storage: {theme: "dark"}, cmd(command, params, callback) {
    calls.push({command, params});
    if (overrides[command]) return overrides[command](params, callback);
    if (command === "fileGet") callback(JSON.stringify(data));
    else if (command === "wrapperSetLocalStorage") callback(undefined);
    else if (command === "resolveStatus") callback(null);
    else throw new Error("Unexpected command");
  }};
  const client = new Client(() => page, {now: () => NOW, timeout: 100});
  return {page, calls, client};
}

test("policy fails closed until the root-pinned snapshot and persisted checkpoint are ready", async () => {
  let save;
  const data = snapshot(), {client, page} = setup(data, {
    wrapperSetLocalStorage(params, cb) { save = cb; }
  });
  assert.equal(client.check(OTHER).status, "verification_unavailable");
  const loading = client.configure(info(data));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(client.check(TARGET).status, "removed");
  assert.equal(client.check(OTHER).status, "verification_unavailable");
  save(undefined);
  await loading;
  assert.equal(client.check(OTHER).status, "allowed");
  assert.equal(page.local_storage.theme, "dark");
  assert.equal(page.local_storage.removal_checkpoints[AUTHORITY + ":" + POLICY].sequence, 1);
  const publicRows = JSON.stringify(client.records());
  assert.ok(!publicRows.includes(TARGET));
  assert.ok(!client.message(client.check(TARGET)).includes(TARGET));
});

test("root configuration cannot delegate trust to a different authority or snapshot", async () => {
  const data = snapshot(), {client, calls} = setup(data);
  for (const mutate of [
    config => { config.checkpoint.authority = OTHER; },
    config => { config.snapshot = "data/users/attacker.json"; },
    config => { config.checkpoint.root = "bad"; },
    config => { config.policyId = "other"; },
    config => { config.extra = "untrusted"; }
  ]) {
    const next = clone(info(data)); mutate(next.content.settings.removals);
    await client.configure(next);
    assert.equal(client.check(TARGET).status, "verification_unavailable");
  }
  assert.equal(calls.length, 0);
});

test("snapshot refresh failure preserves known removals while preventing new allowed decisions", async () => {
  const data = snapshot(), {client, page} = setup(data);
  await client.configure(info(data));
  page.cmd = (command, params, cb) => cb({error: "unavailable"});
  await client.refresh();
  assert.equal(client.check(TARGET).status, "removed");
  assert.equal(client.check(OTHER).status, "verification_unavailable");
  await client.configure({});
  assert.equal(client.check(TARGET).status, "removed");
  assert.equal(client.check(OTHER).status, "verification_unavailable");
});

test("saved sequence prevents rollback across reloads and rejects corrupt caches", async () => {
  const data = snapshot(), {client, page} = setup(data);
  page.local_storage.removal_checkpoints = {[AUTHORITY + ":" + POLICY]: {
    sequence: 2, root: snapshot(2, "reinstate").checkpoint.root, snapshot: snapshot(2, "reinstate")
  }};
  await client.configure(info(data));
  assert.equal(client.check(OTHER).status, "verification_unavailable");
  assert.equal(client.error, "checkpoint_rollback");
  const bad = setup(data);
  bad.page.local_storage.removal_checkpoints = "bad";
  await bad.client.configure(info(data));
  assert.equal(bad.client.error, "invalid_sequence_cache");
});

test("only a newer explicit reinstatement restores access", async () => {
  let data = snapshot();
  const {client} = setup(data, {fileGet(params, cb) { cb(JSON.stringify(data)); }});
  await client.configure(info(data));
  assert.equal(client.check(TARGET).status, "removed");
  data = snapshot(2, "reinstate");
  await client.configure(info(data));
  assert.equal(client.check(TARGET).status, "allowed");
  assert.equal(client.records().length, 0);
});

test("a late response from an older configuration cannot override a newer checkpoint", async () => {
  const responses = [], data = snapshot(), newer = snapshot(2, "reinstate");
  const {client, page} = setup(data, {fileGet(params, cb) { responses.push(cb); }});
  const old = client.configure(info(data));
  await new Promise(resolve => setImmediate(resolve));
  const current = client.configure(info(newer));
  await new Promise(resolve => setImmediate(resolve));
  responses[1](JSON.stringify(newer)); await current;
  responses[0](JSON.stringify(data)); await old;
  assert.equal(client.check(TARGET).status, "allowed");
  assert.equal(page.local_storage.removal_checkpoints[AUTHORITY + ":" + POLICY].sequence, 2);
});

test("verified non-.epix aliases use canonical keys and refresh resolution before mutation", async () => {
  let address = TARGET, verified = true;
  const data = snapshot(), {client, calls} = setup(data, {resolveStatus(params, cb) {
    cb({host: params.host, address, verified, state: "resolved"});
  }});
  await client.configure(info(data));
  assert.equal(client.check("example.bit").status, "verification_unavailable");
  await client.prepare(["example.bit"]);
  assert.equal(client.check("example.bit").status, "removed");
  assert.equal(client.key("example.bit"), client.key(TARGET));
  address = OTHER;
  const allowed = await client.guard("example.bit");
  assert.equal(allowed.status, "allowed");
  assert.equal(allowed.canonicalAddress, OTHER);
  verified = false;
  assert.equal((await client.guard("example.bit")).status, "verification_unavailable");
  assert.ok(calls.every(call => ["fileGet", "wrapperSetLocalStorage", "resolveStatus"].includes(call.command)));
});

test("unverified, mismatched and unresolved non-.epix aliases never become allowed", async () => {
  const data = snapshot();
  for (const result of [null, {host: "other.bit", address: OTHER, verified: true, state: "resolved"},
    {host: "example.bit", address: OTHER, verified: false, state: "resolved"},
    {host: "example.bit", address: "invalid", verified: true, state: "resolved"},
    {host: "example.bit", address: OTHER, verified: true, state: "failed"},
    {host: "example.bit", address: OTHER, verified: true, state: "resolving"},
    {host: "example.bit", address: OTHER, verified: true}]) {
    const {client} = setup(data, {resolveStatus(params, cb) { cb(result); }});
    await client.configure(info(data));
    assert.equal((await client.guard("example.bit")).status, "verification_unavailable");
  }
});

function idleStatus(host) {
  return {state: "idle", host, trust: "anchored", verified: false, attempts: 0};
}

function domain(records) {
  return {name: "deflix", tld: "epix", owner: OTHER, identities: [{address: OTHER, active: true}],
    dns_records: records};
}

test("a cold listing uses the verified EPIXNET record without opening or downloading its target", async () => {
  const data = snapshot();
  let target = OTHER;
  const {client, calls} = setup(data, {
    resolveStatus({host}, cb) { cb(idleStatus(host)); },
    xidResolveName(params, cb) {
      cb(domain([{record_type: 16, value: TARGET}, {record_type: 65280, value: target}]));
    }
  });
  await client.configure(info(data));
  calls.length = 0;
  await client.prepare(["DeFlix.epix", "deflix.epix"]);
  const allowed = client.check("deflix.epix");
  assert.equal(allowed.status, "allowed");
  assert.equal(allowed.canonicalAddress, OTHER);
  assert.deepEqual(calls, [
    {command: "resolveStatus", params: {host: "deflix.epix"}},
    {command: "xidResolveName", params: {name: "deflix", tld: "epix"}}
  ]);

  target = TARGET;
  calls.length = 0;
  const decision = await client.guard("deflix.epix");
  assert.equal(decision.status, "removed");
  assert.equal(decision.removedKey, client.check(TARGET).removedKey);
  assert.equal(client.key("deflix.epix"), client.key(TARGET));
  assert.deepEqual(calls.map(call => call.command), ["resolveStatus", "xidResolveName"]);
});

test("prepare returns milliseconds to the next selected name binding expiry", async () => {
  let now = NOW;
  const data = snapshot(), {client, calls} = setup(data, {
    resolveStatus({host}, cb) { cb(idleStatus(host)); },
    xidResolveName({name}, cb) { cb(name === "deflix" ? domain([{record_type: 65280, value: OTHER}]) : null); }
  });
  client.now = () => now;
  await client.configure(info(data));
  assert.equal(await client.prepare([]), 0);
  assert.equal(await client.prepare([TARGET, OTHER]), 0);
  assert.equal(await client.prepare(["deflix.epix"]), 60000);
  assert.equal(await client.prepare(["missing.epix"]), 15000);
  now += 2;
  calls.length = 0;
  assert.equal(await client.prepare(["deflix.epix", "missing.epix", OTHER]), 13000);
  assert.equal(await client.prepare(["deflix.epix"]), 58000);
  assert.deepEqual(calls, []);
});

test("a failed or mismatched chain lookup cannot supply a listing address", async () => {
  const record = {record_type: 65280, value: OTHER};
  const cases = [
    ["resolver failure", {error: "name not found"}],
    ["no snapshot", null],
    ["another name", {...domain([record]), name: "different"}],
    ["another TLD", {...domain([record]), tld: "other"}],
    ["missing records", domain(null)],
    ["no EPIXNET record", domain([{record_type: 16, value: OTHER}])],
    ["string record type", domain([{record_type: "65280", value: OTHER}])],
    ["bad address checksum", domain([{record_type: 65280, value: OTHER.slice(0, -1) + "q"}])],
    ["legacy address", domain([{record_type: 65280, value: "17Ayo82FwgH2cL7HuFKNT8tdFfBSVLbPVR"}])],
    ["malformed first EPIXNET record", domain([{record_type: 65280, value: ""}, record])]
  ];
  for (const [label, result] of cases) {
    const data = snapshot(), {client, calls} = setup(data, {
      resolveStatus({host}, cb) { cb(idleStatus(host)); },
      xidResolveName(params, cb) { cb(result); }
    });
    await client.configure(info(data));
    calls.length = 0;
    const decision = await client.guard("deflix.epix");
    assert.equal(decision.status, "verification_unavailable", label);
    assert.equal(decision.error, "unresolved_address", label);
    assert.deepEqual(calls.map(call => call.command), ["resolveStatus", "xidResolveName"], label);
  }
});

test("an idle non-.epix name cannot use an EpixChain name record", async () => {
  const data = snapshot(), {client, calls} = setup(data, {
    resolveStatus({host}, cb) { cb(idleStatus(host)); }
  });
  await client.configure(info(data));
  calls.length = 0;
  assert.equal((await client.guard("deflix.bit")).error, "unresolved_address");
  assert.deepEqual(calls.map(call => call.command), ["resolveStatus"]);
});

test("address-shaped .epix names use their checked literal addresses", async () => {
  const data = snapshot(), {client, calls} = setup(data);
  await client.configure(info(data));
  calls.length = 0;
  await client.prepare([OTHER + ".epix", TARGET + ".epix"]);
  assert.equal(client.check(OTHER + ".epix").canonicalAddress, OTHER);
  assert.equal((await client.guard(TARGET + ".epix")).status, "removed");
  assert.equal(calls.some(call => call.command === "xidResolveName"), false);
});

test("dotted address typos cannot be resolved as names", async () => {
  const data = snapshot(), {client, calls} = setup(data, {
    resolveStatus({host}, cb) { cb({...idleStatus(host), state: "resolved", verified: true, address: OTHER}); }
  });
  await client.configure(info(data));
  calls.length = 0;
  for (const typo of [OTHER.slice(0, -1) + "q", "E" + OTHER.slice(1)]) {
    assert.equal((await client.guard(typo + ".epix")).error, "unresolved_address");
  }
  assert.deepEqual(calls, []);
});

test("an earlier resolved address cannot authorize a .epix name after node trust is lost", async () => {
  const data = snapshot(), host = "deflix.epix";
  const previous = {host, state: "resolved", verified: true, address: OTHER};
  const unavailable = [null, previous, {...previous, trust: null}, {...previous, host: "other.epix", trust: "anchored"},
    ...["establishing", "expired", "legacy"].map(trust => ({...previous, trust}))];
  for (const unavailableStatus of unavailable) {
    let status = {...previous, trust: "anchored"};
    const {client, calls} = setup(data, {
      resolveStatus(params, cb) { cb(status); },
      xidResolveName(params, cb) { cb(domain([{record_type: 65280, value: OTHER}])); }
    });
    await client.configure(info(data));
    assert.equal((await client.guard(host)).status, "allowed");
    status = unavailableStatus;
    calls.length = 0;
    assert.equal((await client.guard(host)).error, "unresolved_address");
    assert.equal(client.check(host).status, "verification_unavailable");
    client.resetAliases();
    await client.prepare([host]);
    assert.equal(client.check(host).error, "unresolved_address");
    assert.deepEqual(calls.map(call => call.command), ["resolveStatus", "resolveStatus"]);
  }
});

test("concurrent browse and guard use the same current chain record even with a stale navigation address", async () => {
  const data = snapshot(), host = "deflix.epix";
  const replies = [];
  const {client, calls} = setup(data, {
    resolveStatus(params, cb) { cb({...idleStatus(host), state: "resolved", verified: true, address: OTHER}); },
    xidResolveName(params, cb) { replies.push(cb); }
  });
  await client.configure(info(data));
  const browsing = client.prepare([host]);
  await new Promise(done => setImmediate(done));
  assert.equal(replies.length, 1);
  assert.equal(client.check(host).status, "verification_unavailable");
  const guarding = client.guard(host);
  await new Promise(done => setImmediate(done));
  assert.equal(replies.length, 1);
  replies[0](domain([{record_type: 65280, value: TARGET}]));
  await browsing;
  assert.equal((await guarding).status, "removed");
  assert.equal(client.key(host), client.key(TARGET));

  calls.length = 0;
  await client.prepare([host]);
  assert.deepEqual(calls, [], "browsing can reuse the page's verified binding");
  const fresh = client.guard(host);
  await new Promise(done => setImmediate(done));
  assert.equal(replies.length, 2);
  replies[1]({error: "no proof available"});
  assert.equal((await fresh).error, "unresolved_address");
  assert.equal(client.check(host).status, "verification_unavailable");
});

test("resetting the bridge discards an outstanding name lookup", async () => {
  const replies = [], data = snapshot(), {client} = setup(data, {
    resolveStatus({host}, cb) { cb(idleStatus(host)); },
    xidResolveName(params, cb) { replies.push(cb); }
  });
  await client.configure(info(data));
  const previous = client.guard("deflix.epix");
  await new Promise(done => setImmediate(done));
  assert.equal(replies.length, 1);
  client.resetAliases();
  const current = client.guard("deflix.epix");
  await new Promise(done => setImmediate(done));
  assert.equal(replies.length, 2);
  replies[1](domain([{record_type: 65280, value: TARGET}]));
  assert.equal((await current).status, "removed");
  replies[0](domain([{record_type: 65280, value: OTHER}]));
  assert.equal((await previous).status, "verification_unavailable");
  assert.equal(client.check("deflix.epix").status, "removed");
});

test("reload retains known decisions and rejects a newer snapshot that silently drops a removal", async () => {
  const first = setup();
  await first.client.configure(info(snapshot()));
  const empty = Registry.buildSnapshot({policyId: POLICY, authority: AUTHORITY, sequence: 2,
    issuedAt: NOW, expiresAt: 0, records: []});
  const second = setup(empty);
  second.page.local_storage = clone(first.page.local_storage);
  await second.client.configure(info(empty));
  assert.equal(second.client.error, "missing_prior_decision");
  assert.equal(second.client.check(TARGET).status, "removed");
  assert.equal(second.client.check(OTHER).status, "verification_unavailable");
  const reinstated = snapshot(2, "reinstate"), third = setup(reinstated);
  third.page.local_storage = clone(first.page.local_storage);
  await third.client.configure(info(reinstated));
  assert.equal(third.client.check(TARGET).status, "allowed");
});

test("reload restores expired known removals during an outage and rejects corrupted cached snapshots", async () => {
  const data = snapshot();
  data.checkpoint.expiresAt = NOW + 1;
  const first = setup(data);
  await first.client.configure(info(data));
  const second = setup(data, {fileGet(params, cb) { cb({error: "offline"}); }});
  second.page.local_storage = clone(first.page.local_storage);
  second.client.now = () => NOW + 2;
  await second.client.configure(info(data));
  assert.equal(second.client.check(TARGET).status, "removed");
  assert.equal(second.client.check(OTHER).status, "verification_unavailable");
  const third = setup(data);
  third.page.local_storage = clone(first.page.local_storage);
  third.page.local_storage.removal_checkpoints[AUTHORITY + ":" + POLICY].snapshot.records[0].reasonCode = "scam";
  await third.client.configure(info(data));
  assert.equal(third.client.error, "invalid_sequence_cache");
  assert.equal(third.client.check(OTHER).status, "verification_unavailable");
});

test("storage availability and write errors fail closed without erasing known removals", async () => {
  const data = snapshot(), {client, page} = setup(data, {
    wrapperSetLocalStorage(params, cb) { cb({error: "quota"}); }
  });
  await client.configure(info(data));
  assert.equal(client.check(OTHER).status, "verification_unavailable");
  assert.equal(client.check(TARGET).status, "removed");
  const delayed = setup(data);
  delete delayed.page.local_storage;
  let loaded;
  delayed.page.on_local_storage = {then(cb) { loaded = cb; }};
  const pending = delayed.client.configure(info(data));
  delayed.page.local_storage = {theme: "light"}; loaded(); await pending;
  assert.equal(delayed.client.check(OTHER).status, "allowed");
  assert.equal(delayed.page.local_storage.theme, "light");
});

test("pasted addresses are checked as the xite they name, never as a different one", async () => {
  const data = snapshot(), {client} = setup(data, {resolveStatus(params, cb) {
    cb({host: params.host, address: OTHER, verified: true, state: "resolved"});
  }});
  await client.configure(info(data));
  for (const typed of [TARGET + "/", TARGET + "/?", " " + TARGET + "/index.html#top ", TARGET.toUpperCase() + "/",
    "http://127.0.0.1:42222/" + TARGET + "/", "https://localhost:43110/" + TARGET + "?wrapper=False"]) {
    assert.equal(client.extract(typed), TARGET, typed);
    assert.equal(client.check(typed).status, "removed", typed);
    assert.equal(client.key(typed), client.key(TARGET), typed);
  }
  assert.equal(client.extract("Example.BIT/"), "example.bit");
  assert.equal(client.extract("http://127.0.0.1:42222/example.bit/?x"), "example.bit");
  assert.equal(client.extract("example.bit/" + TARGET), TARGET, "a canonical address wins over a name");
  const opened = await client.guard("example.bit/");
  assert.equal(opened.status, "allowed");
  assert.equal(opened.canonicalAddress, OTHER);
  for (const junk of ["", "/", "?", "http://127.0.0.1:42222/", "epix1notanaddress/", null, "x".repeat(4000)]) {
    assert.equal(client.extract(junk), null, String(junk).slice(0, 40));
    assert.equal(client.check(junk).status, "verification_unavailable");
  }
});

test("a site info event with an empty content keeps the loaded policy", async () => {
  const data = snapshot(), {client} = setup(data);
  await client.configure(info(data));
  assert.equal(client.check(TARGET).status, "removed");
  for (const partial of [{content: {}}, {}, {content: null}, {content: {title: "Sites"}}]) {
    await client.configure(partial);
    assert.equal(client.error, null);
    assert.equal(client.check(TARGET).status, "removed");
    assert.equal(client.check(OTHER).status, "allowed");
  }
  // A real content that no longer carries a valid policy still fails closed.
  await client.configure({content: {address: AUTHORITY, settings: {}}});
  assert.equal(client.error, "invalid_policy");
  assert.equal(client.check(OTHER).status, "verification_unavailable");
});

test("native addresses, URLs, and verified aliases share a removal decision", async () => {
  const data = snapshot();
  const key = Registry.targetKey(POLICY, "address", HYBRID);
  const blocked = Registry.buildSnapshot({policyId: POLICY, authority: AUTHORITY, sequence: 1,
    issuedAt: NOW - 10, expiresAt: 0, records: [{...data.records[0], removedKey: key}]});
  const {client, calls} = setup(blocked, {
    resolveStatus({host}, cb) { cb(idleStatus(host)); },
    xidResolveName(_, cb) { cb(domain([{record_type: 65280, value: HYBRID}])); }
  });
  await client.configure(info(blocked));
  calls.length = 0;
  for (const typed of [HYBRID, " " + HYBRID.toUpperCase() + "/ ", HYBRID + ".epix",
    "epix://" + HYBRID + "/" + TARGET, "https://" + HYBRID + ".epix/" + OTHER,
    "https://" + HYBRID + ".content.epix/index.html",
    "http://127.0.0.1:42222/" + HYBRID + "/index.html",
    "http://" + HYBRID + ".localhost:42222/?wrapper_nonce=abcd",
    "https://gateway.example/" + HYBRID + "/?" + OTHER]) {
    assert.equal(client.extract(typed), HYBRID, typed);
    assert.equal(client.key(typed), key, typed);
    assert.equal((await client.guard(typed)).status, "removed", typed);
  }
  assert.equal(calls.length, 0);
  assert.equal((await client.guard("https://deflix.epix/" + OTHER)).status, "removed");
  assert.equal(client.key("deflix.epix"), key);
  assert.deepEqual(calls.map(call => call.command), ["resolveStatus", "xidResolveName"]);
});

test("a hybrid typo cannot turn into a different page address or an alias", async () => {
  const data = snapshot(), {client, calls} = setup(data);
  await client.configure(info(data));
  calls.length = 0;
  const typo = HYBRID.slice(0, -1) + "q";
  for (const input of [typo + "/index.html", "epix://" + typo + "/" + OTHER,
    "https://" + typo + ".epix/" + OTHER, "http://localhost:42222/" + typo + "/" + OTHER,
    "ftp://gateway.example/" + HYBRID, "http://localhost:42222/%ZZ/" + OTHER]) {
    assert.equal(client.extract(input), null);
    assert.equal((await client.guard(input)).error, "unresolved_address");
  }
  assert.equal(calls.length, 0);
  assert.equal(client.extract("https://" + OTHER + ".epix/" + HYBRID), OTHER);
  assert.equal(client.extract("http://epix-" + OTHER + ".localhost:42222/"), OTHER);
});
