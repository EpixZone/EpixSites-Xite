const test = require('node:test');
const {HYBRID} = require("./xite-addresses.cjs");
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const A = 'epix1jaahfehr280m9uqlf44vtkrz9hjkvq8fewz68v';
const B = 'epix1p0stmcza0xjkvv0vnjlk0ypr7xsunt4lxkhgcm';
const C = 'epix1searchd8hcnyfacvklmszzxwx9ptnf5rde04xf';
const PolicyClient = require('../js/utils/RemovalPolicy.js');
const key = address => crypto.createHash('sha256').update(String(address)).digest('hex');

// Keep the bundled watch's dispatch, coalescing and reconnect behavior.
// Only the wrapper reply and elapsed throttle interval are simulated.
function attachFrame(page) {
  const {EpixFrame} = require('../js/lib/epixframe.js');
  const frame = new EpixFrame();
  frame.log = () => {};
  frame.cmd = (command, [sql], cb) => page.cmd(command, sql, cb);
  page.watchDbQuery = (sql, render, options) =>
    frame.watchDbQuery(sql, render, {...options, interval: 0});
  return (cmd, params) => frame._onMessage({data: {cmd, params}});
}

function harness() {
  const calls = [];
  const decisions = new Map();
  const policy = {
    state: 'allowed', entries: [], config: {},
    key, records() { return this.entries; },
    extract: address => new PolicyClient(() => null).extract(address),
    check(address) { return !address ? {status: 'verification_unavailable'} : decisions.get(address) || {status: this.state}; },
    guard(address, cb) { cb({...this.check(address), canonicalAddress: address}); },
    ready() { return Promise.resolve(); },
    prepare() { return Promise.resolve(); }
  };
  class Menu { constructor() { this.items = []; } render() { return null; } }
  class Form { constructor() { this.data = {}; this.invalid = {}; } }
  class ItemList {
    constructor(Item) { this.Item = Item; this.items = []; }
    sync(rows) { this.items = rows.map(row => new this.Item(row)); }
  }
  const noop = () => {};
  const context = {
    console, setTimeout, clearTimeout, Map, Set,
    crypto: crypto.webcrypto,
    _: (text, values) => text.replace(/\{(\w+)\}/g, (_, name) => values?.[name] ?? `{${name}}`),
    _n: (n, one, many, values) => (n === 1 ? one : many).replace(/\{(\w+)\}/g, (_, name) => name === 'n' ? n : values?.[name] ?? ''),
    h: (tag, ...args) => ({tag, args}),
    LogMixin: {log: noop, logStart: noop, logEnd: noop},
    Time: {timestamp: () => 100000},
    Animation: {}, Menu, Form, ItemList,
    isEmpty: object => !Object.keys(object).length,
    Text: {fileEncode: value => JSON.stringify(value), formatUsername: value => value},
    RemovalPolicy: policy,
    Page: {
      site_info: {address: C, cert_user_id: 'me.epix@xid.epix', content: {settings: {editors: [], trust: {}}}},
      projector: {scheduleRender: noop}, on_loaded: {resolve: noop},
      on_site_info: {then: noop}, on_local_storage: {then: noop},
      // A contributor who already accepted the current community rules.
      local_storage: {community_rules_version: '2026-09-16'}, categories: [[1, 'Files']], head: {active: 'flagged'},
      cmd(command, params, cb) { calls.push({command, params}); if (cb) cb(command === 'recordSign' ? params[0] : 'ok'); },
      user: {applyDirectory: noop, my_ratings: {}, starred: {}, my_reports: {}, my_vouches: {}, my_claims: {}, getUserDirectory: () => 'me.epix'},
      returnFalse: () => false
    },
    document: {createElement: () => { throw new Error('Unexpected navigation or copy'); }}
  };
  context.window = context;
  context.innerWidth = 1000;
  vm.createContext(context);
  ['js/utils/Trust.js', 'js/utils/Claim.js', 'js/utils/SiteRemoval.js', 'js/Site.js',
    'js/SiteAdd.js', 'js/SiteLists.js', 'js/ClaimForm.js', 'js/User.js'].forEach(file => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, {filename: file});
  });
  const send = attachFrame(context.Page);
  const lists = context.Page.site_lists = new context.SiteLists();
  lists.site_add.render = () => null;
  function apply(rows, reports = []) {
    lists.applyResults({sites: rows, claims: [], ratings: [], reports, stars: []});
  }
  return {context, policy, decisions, calls, lists, apply, send};
}

function row(address = A, id = 1, extras = {}) {
  return {address, site_id: id, directory: 'author.epix', title: 'SECRET TITLE',
    description: 'SECRET DESCRIPTION', tags: 'SECRET TAG', rating: 'g', category: 1,
    language: 'en', date_added: 99999, ...extras};
}

function assertNoTarget(tree) {
  const text = JSON.stringify(tree);
  for (const value of [A, 'SECRET TITLE', 'SECRET DESCRIPTION', 'SECRET TAG', 'author.epix']) {
    assert.equal(text.includes(value), false, `rendered target data: ${value}`);
  }
  assert.equal(text.includes('href'), false);
  assert.equal(text.includes('onclick'), false);
  return text;
}

test('registry removals are address-free and survive loss of the original listing', () => {
  const h = harness();
  const record = {status: 'removed', removedKey: key(A), reasonCode: 'malware', title: 'SECRET TITLE', address: A};
  h.policy.entries = [record];
  h.decisions.set(A, record);
  h.apply([row()]);
  assert.equal(h.lists.rows.length, 0);
  assert.equal(h.lists.searchRows(A).length, 0);
  assert.equal(h.lists.removals.length, 1);
  assertNoTarget(h.context.SiteRemoval.render(h.lists.removals[0]));
  h.apply([]);
  assert.equal(h.lists.removals.length, 1);
  assert.equal(h.lists.flagged_count, 1);
  const add = new h.context.SiteAdd();
  assert.match(add.shouldBeUniqueSite(A), /Malware/);
  h.apply([row(A, 999)]);
  assert.equal(h.lists.rows.length, 0, 'new listing IDs cannot bypass address removal');
});

test('community delisting sanitizes every duplicate address and preserves ordinary warnings', () => {
  const h = harness();
  const reports = Array.from({length: 5}, (_, index) => ({target_dir: 'author.epix', target_site_id: 1,
    author: `reporter${index}.epix`, kind: 'report', reason: 'malware', note: A}));
  h.apply([row(), row(A, 2), row(B, 3, {title: 'Visible', description: '', tags: ''})], reports);
  assert.equal(h.lists.rows.length, 1);
  assert.equal(h.lists.rows[0].address, B);
  assert.equal(h.lists.removals.length, 1);
  assertNoTarget(h.context.SiteRemoval.render(h.lists.removals[0]));
  assertNoTarget(new h.context.Site(row()).render());
  h.apply([row()], reports.slice(0, 2));
  assert.equal(h.lists.removals.length, 0);
  assert.equal(h.lists.rows.length, 1);
  assert.equal(h.lists.flagged_list.items.length, 1);
  assert.equal(h.lists.trust['author.epix_1'].state, 'warned');
});

test('unavailable verification hides projections and never becomes a removal allegation', () => {
  const h = harness();
  h.policy.state = 'verification_unavailable';
  h.apply([row()]);
  assert.equal(h.lists.rows.length, 0);
  assert.equal(h.lists.policy_unavailable, true);
  assert.equal(h.lists.removals.length, 0);
  assertNoTarget(new h.context.Site(row()).render());
  const claim = new h.context.ClaimForm({row: row()});
  assertNoTarget(claim.render());
  claim.handleCopy({currentTarget: {attributes: {'data-copy': {value: 'command'}}}});
  assert.equal(h.calls.some(call => call.command === 'ecdsaVerify'), false);
});

test('a quiet directory retries a name without querying its listings again', async () => {
  const h = harness(), name = 'deflix.epix', page = h.context.Page;
  let rows = [row(B, 1, {title: 'Known'}), row(name, 2, {title: 'DeFlix'})];
  let anchored = false, timer = null, queries = 0;
  page.cmd = (command, sql, cb) => {
    assert.equal(command, 'dbQuery');
    queries++;
    cb(sql.includes('FROM site LEFT JOIN') ? rows : []);
  };
  h.policy.prepare = async addresses => {
    if (!addresses.includes(name)) return 0;
    if (anchored) h.decisions.delete(name);
    else h.decisions.set(name, {status: 'verification_unavailable', error: 'unresolved_address'});
    return anchored ? 60000 : 15000;
  };
  h.context.setTimeout = (callback, delay) => {
    assert.equal(timer, null, 'only one name retry may be scheduled');
    timer = {callback, delay};
    return timer;
  };
  h.context.clearTimeout = id => { if (id === timer) timer = null; };
  const titles = () => Array.from(h.lists.rows, r => r.title);
  h.lists.update();
  await new Promise(done => setImmediate(done));
  assert.deepEqual(titles(), ['Known']);
  assert.equal(queries, 5);
  assert.equal(timer.delay, 15000);

  anchored = true;
  const retry = timer.callback;
  timer = null;
  retry();
  await new Promise(done => setImmediate(done));
  assert.deepEqual(titles(), ['Known', 'DeFlix']);
  assert.equal(queries, 5);
  assert.equal(timer.delay, 60000);

  rows = [rows[0]];
  h.lists.update();
  await new Promise(done => setImmediate(done));
  assert.deepEqual(titles(), ['Known']);
  assert.equal(timer, null);
  assert.equal(queries, 10);
});

test('a burst of file events during a read leaves one follow-up for later listings', async () => {
  const {context, lists, send} = harness();
  let deliver, reads = 0;
  context.Page.cmd = (command, sql, cb) => {
    if (sql.includes('FROM site LEFT JOIN')) { reads++; deliver = cb; }
    else cb([]);
  };
  lists.update();
  for (let i = 0; i < 20; i++) send('setSiteInfo', {event: ['file_done', 'data/users/a/sites.json']});
  assert.equal(reads, 1);
  deliver([row()]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(lists.rows.length, 1);
  assert.equal(reads, 2, 'one follow-up runs after verification finishes');
  deliver([row(), row(B, 2)]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.equal(lists.rows.length, 2);
  assert.equal(lists.isLoading(), false);
});

test('unchanged listings still refresh reports and a lost socket cannot apply stale trust', async () => {
  const {context, lists, send} = harness();
  let reports = [], stall = false, release;
  context.Page.cmd = (_, sql, cb) => {
    if (sql.includes('FROM site LEFT JOIN')) return cb([row()]);
    if (sql.includes('FROM site_report')) {
      if (stall) { release = cb; return; }
      return cb(reports);
    }
    cb([]);
  };
  const verified = [];
  lists.applyResults = results => verified.push(results.reports);
  lists.update();
  await new Promise(done => setImmediate(done));
  reports = [{reason: 'changed'}];
  send('setSiteInfo', {event: ['file_done', 'data/users/a/sites.json']});
  await new Promise(done => setImmediate(done));
  assert.deepEqual(verified, [[], reports]);
  stall = true;
  send('setSiteInfo', {event: ['site_done']});
  send('wrapperClosedWebsocket');
  stall = false;
  reports = [];
  send('wrapperOpenedWebsocket');
  await new Promise(done => setImmediate(done));
  release([{reason: 'old socket'}]);
  await new Promise(done => setImmediate(done));
  assert.deepEqual(verified, [[], [{reason: 'changed'}], []]);
});

test('personal controls use only records from the current identity in each batch', () => {
  const {context} = harness();
  const user = context.Page.user = new context.User();
  context.Page.site_info.xid_directory = 'me.epix';
  const target = {target_dir: 'author.epix', target_site_id: 1};
  const uri = 'author.epix_1';
  const data = {
    stars: [{starrer: 'me.epix', site_uri: uri}],
    ratings: [{...target, voter: 'me.epix', label: 'g'}, {...target, voter: 'other.epix', label: 'a'}],
    claims: [{target_address: B, claimant_dir: 'other.epix'}],
    reports: [{...target, author: 'other.epix', reason: 'spam'}, {...target, author: 'me.epix', kind: 'vouch'}]
  };
  user.applyDirectory(data);
  assert.equal(user.starred[uri], true);
  assert.equal(user.my_ratings[uri], 'g');
  assert.equal(user.my_reports[uri], undefined);
  assert.equal(user.my_vouches[uri], true);
  assert.equal(user.my_claims[B], undefined);
  context.Page.site_info.xid_directory = 'other.epix';
  user.applyDirectory(data);
  assert.equal(user.starred[uri], undefined);
  assert.equal(user.my_ratings[uri], 'a');
  assert.equal(user.my_reports[uri], 'spam');
  assert.equal(user.my_vouches[uri], undefined);
  assert.equal(user.my_claims[B], true);
});

test('a failed database read preserves the last complete results and retries', async () => {
  const {context, lists, apply} = harness();
  apply([row()]);
  let retry, rebuilding = true;
  context.setTimeout = fn => { retry = fn; return 1; };
  context.Page.cmd = (command, sql, cb) => {
    if (rebuilding && sql.includes('FROM site_report')) return cb({error: 'xite has no current database'});
    cb(sql.includes('FROM site LEFT JOIN') ? [row(B, 2)] : []);
  };
  lists.update();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(lists.rows[0].address, A);
  assert.equal(lists.isLoading(), true);
  rebuilding = false;
  retry();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(lists.rows[0].address, B);
  assert.equal(lists.isLoading(), false);
});

function assertLoading(lists) {
  const tree = lists.render();
  assert.equal(tree.args[0]['aria-busy'], 'true');
  const text = JSON.stringify(tree);
  assert.match(text, /site-card\.skeleton/);
  assert.doesNotMatch(text, /removal-unavailable|Retry verification|could not be verified|empty-state/);
}

test('a failed check offers retry instead of an empty directory or zero results', () => {
  const h = harness();
  const lists = h.lists;
  h.policy.state = 'verification_unavailable';
  lists.applyResults({sites: [row()]});
  for (const tab of ['popular', 'new', 'flagged']) {
    h.context.Page.head.active = tab;
    const text = JSON.stringify(lists.render());
    assert.match(text, /Retry verification/);
    assert.doesNotMatch(text, /skeleton|empty-state|No flagged listings|SECRET TITLE/);
  }
  h.context.Page.head.active = 'popular';
  lists.setSearch('example');
  const search = JSON.stringify(lists.render());
  assert.match(search, /Retry verification/);
  assert.doesNotMatch(search, /search-summary|Nothing found/);
});

test('verification retry preserves its handler and shows loading until results arrive', async () => {
  const h = harness();
  const lists = h.lists;
  h.policy.state = 'verification_unavailable';
  h.policy.entries = [{status: 'removed', removedKey: key(A), reasonCode: 'malware'}];
  lists.applyResults({sites: [row()]});
  assert.match(JSON.stringify(lists.render()), /Removed Xite/);
  const button = tree => tree.args[1].args[1][1];
  const first = button(lists.render());
  const second = button(lists.render());
  assert.equal(first.args[0].onclick, second.args[0].onclick);
  let updated = 0;
  lists.update = () => updated++;
  let resolve;
  h.policy.refresh = () => new Promise(done => { resolve = done; });
  assert.equal(first.args[0].onclick(), false);
  assert.equal(updated, 0);
  assertLoading(lists);
  resolve();
  await Promise.resolve();
  assert.equal(updated, 1);
  assertLoading(lists);
  h.policy.state = 'allowed';
  lists.applyResults({sites: []});
  assert.doesNotMatch(JSON.stringify(lists.render()), /skeleton|Retry verification/);
});

test('active removal and unknown policy gate opens, claims and edits', () => {
  for (const status of ['removed', 'verification_unavailable']) {
    const h = harness();
    h.decisions.set(A, {status, removedKey: key(A), reasonCode: 'malware'});
    const site = new h.context.Site(row());
    site.handleOpenClick({preventDefault() {}});
    site.saveRow(() => {});
    site.handleClaimClick();
    assert.equal(h.calls.some(call => ['wrapperConfirm', 'recordSign', 'fileWrite'].includes(call.command)), false);
  }
});

test('writes recheck policy after reads and signatures, and canonicalize accepted aliases', () => {
  const h = harness();
  const user = new h.context.User();
  user.getPath = () => 'data/users/me.epix';
  user.ensureCollections = cb => cb();
  user.getRecords = (collection, cb) => cb({post: []});
  h.policy.guard = (address, cb) => cb({...h.policy.check(address), canonicalAddress: address === 'name.epix' ? B : address});
  let result;
  user.editRecord('sites', 'site_1', {address: 'name.epix', title: 'Test'}, false, value => result = value);
  assert.equal(result, 'ok');
  const written = JSON.parse(h.calls.find(call => call.command === 'fileWrite').params[1]);
  assert.equal(written.post[0].address, B);
  h.calls.length = 0;
  user.getRecords = (collection, cb) => {
    h.decisions.set(A, {status: 'removed', removedKey: key(A), reasonCode: 'malware'});
    cb({post: []});
  };
  user.editRecord('sites', 'site_2', {address: A}, false, value => result = value);
  assert.match(result.error, /removed/);
  assert.equal(h.calls.some(call => call.command === 'recordSign'), false);
  h.decisions.delete(A);
  user.getRecords = (collection, cb) => cb({post: []});
  h.context.Page.cmd = (command, params, cb) => {
    h.calls.push({command, params});
    if (command === 'recordSign') {
      h.policy.state = 'verification_unavailable';
      cb(params[0]);
    }
  };
  user.editRecord('claims', 'claim_' + A, {target_address: A}, false, value => result = value);
  assert.match(result.error, /could not be verified/);
  assert.equal(h.calls.some(call => call.command === 'fileWrite'), false);
});

test('an unsuccessful fresh guard cannot reuse a stale allowed decision', () => {
  const h = harness();
  h.policy.guard = (address, cb) => cb({status: 'verification_unavailable'});
  let decision;
  h.context.SiteRemoval.guard(A, value => decision = value);
  assert.equal(decision.status, 'verification_unavailable');
});

test('stale judgments cannot publish after removal, while withdrawal remains possible', () => {
  const h = harness();
  h.apply([row()]);
  const user = new h.context.User();
  user.getPath = () => 'data/users/me.epix';
  user.ensureCollections = cb => cb();
  user.getRecords = (collection, cb) => cb({post: []});
  h.decisions.set(A, {status: 'removed', removedKey: key(A), reasonCode: 'malware'});
  h.apply([row()]);
  let result;
  user.editRecord('reports', 'report_author.epix_1', {
    target_dir: 'author.epix', target_site_id: 1, kind: 'report', reason: 'malware', note: A
  }, false, value => result = value);
  assert.match(result.error, /could not be verified/);
  assert.equal(h.calls.some(call => call.command === 'recordSign'), false);
  user.editRecord('reports', 'report_author.epix_1', {}, true, value => result = value);
  assert.equal(result, 'ok');
  const written = JSON.parse(h.calls.find(call => call.command === 'fileWrite').params[1]);
  assert.equal(written.post[0].deleted, true);
  assert.equal(JSON.stringify(written).includes(A), false);
});

test('native links do not carry target URLs and delayed confirmations recheck before opening', () => {
  const h = harness();
  h.apply([row()]);
  const site = new h.context.Site(h.lists.rows[0]);
  const serialized = JSON.stringify(site.render());
  assert.equal(serialized.includes(A), false);
  assert.equal(serialized.includes('"href":"#Open"'), true);
  site.handleOpenClick({preventDefault() {}});
  assert.deepEqual(Array.from(h.calls.find(call => call.command === 'wrapperOpenWindow').params), ['/' + A, '_top']);
  h.calls.length = 0;
  h.lists.trust['author.epix_1'].state = 'warned';
  let confirm;
  h.context.Page.cmd = (command, params, cb) => {
    h.calls.push({command, params});
    if (command === 'wrapperConfirm') confirm = cb;
  };
  site.handleOpenClick({preventDefault() {}});
  assert.equal(typeof confirm, 'function');
  h.decisions.set(A, {status: 'removed', removedKey: key(A), reasonCode: 'malware'});
  confirm();
  assert.equal(h.calls.some(call => call.command === 'wrapperOpenWindow'), false);
  assertNoTarget(site.render());
});

test('bounded records reject identifying reason fields and legacy feed emits no address', () => {
  const h = harness();
  assertNoTarget(h.context.SiteRemoval.render({removedKey: key(A), reasonCode: A, source: A, address: A}));
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'dbschema.json'), 'utf8'));
  assert.deepEqual(schema.feeds, {});
});

test('real policy adapter verifies snapshot before catalogue projection and preserves removal on failure', async () => {
  const Registry = require('../js/utils/RemovalRegistry.js');
  const Client = require('../js/utils/RemovalPolicy.js');
  const h = harness();
  const policyId = 'epix-xite-removal-v1';
  const now = 1793210400;
  const snapshot = Registry.buildSnapshot({policyId, authority: C, sequence: 1,
    issuedAt: now - 60, expiresAt: now + 3600, records: [{
      removedKey: Registry.targetKey(policyId, 'address', A), policyId, subjectKind: 'address',
      action: 'remove', reasonCode: 'malware', decisionId: 'R-1', revision: 1, authority: C
    }]});
  let corrupt = false;
  h.context.Page.cmd = (command, params, cb) => {
    if (command === 'fileGet') cb(corrupt ? '{}' : JSON.stringify(snapshot));
    else if (command === 'wrapperSetLocalStorage') cb('ok');
    else throw new Error('Unexpected bridge call: ' + command);
  };
  const client = h.context.RemovalPolicy = new Client(() => h.context.Page, {now: () => now});
  await client.configure({content: {address: C, settings: {removals: {policyId,
    snapshot: 'removals.json', checkpoint: snapshot.checkpoint}}}});
  h.apply([row(), row(B, 2, {title: 'Allowed', description: '', tags: ''})]);
  assert.equal(h.lists.rows.length, 1);
  assert.equal(h.lists.rows[0].address, B);
  assertNoTarget(h.context.SiteRemoval.render(h.lists.removals[0]));
  corrupt = true;
  await client.refresh();
  h.apply([row(), row(B, 2)]);
  assert.equal(h.lists.rows.length, 0);
  assert.equal(h.lists.removals.length, 1);
  assert.equal(h.lists.policy_unavailable, true);
});

test('closing the page websocket clears verified names and releases interrupted reads', () => {
  const {context, policy, lists} = harness();
  const calls = [];
  context.maquette = {h: context.h};
  context.EpixFrame = class {
    constructor() { this.createProjector = () => {}; }
    onCloseWebsocket() { calls.push('closed'); }
  };
  policy.resetAliases = () => calls.push('reset');
  const script = 'js/EpixSites.js';
  vm.runInContext(fs.readFileSync(path.join(root, script), 'utf8'), context, {filename: script});
  context.Page.site_lists = lists;
  attachFrame(context.Page);
  context.Page.cmd = () => {};
  lists.update();
  assert.equal(lists.updating, true);
  context.Page.onCloseWebsocket();
  assert.equal(lists.updating, false);
  assert.equal(lists.directoryWatch, null);
  lists.update();
  assert.equal(lists.directoryWatch, null, 'wait for the next site snapshot before resubscribing');
  assert.deepEqual(calls, ['closed', 'reset']);
});

test('startup waits for wrapper preferences and keeps the signed-in directory across progress events',
  () => checkStartup(false));
test('reconnect retries an interrupted policy read and ignores a late reply from the previous socket',
  () => checkStartup(true));

async function checkStartup(interrupt) {
  const Registry = require('../js/utils/RemovalRegistry.js');
  const Client = require('../js/utils/RemovalPolicy.js');
  const h = harness();
  const c = h.context;
  const now = 1793210400;
  const policyId = 'epix-xite-removal-v1';
  const snapshot = Registry.buildSnapshot({policyId, authority: C, sequence: 1,
    issuedAt: now - 60, expiresAt: now + 3600, records: []});
  let deliverStorage, deliverSnapshot, confirmSave;
  let snapshotReads = 0;
  c.EpixFrame = class {
    constructor() { this.init(); }
    log() {}
    onCloseWebsocket() {}
    cmd(command, params, cb) {
      if (command === 'wrapperGetLocalStorage') deliverStorage = cb;
      else if (command === 'dbQuery') cb(params.includes('FROM site_star')
        ? [{starrer: 'me.epix', site_uri: 'reader.epix_1'}] : []);
      else if (command === 'fileGet') { snapshotReads++; deliverSnapshot = cb; }
      else if (command === 'wrapperSetLocalStorage') confirmSave = cb;
      else throw new Error('Unexpected startup request: ' + command);
    }
  };
  c.maquette = {h: c.h, createProjector: () => ({replace() {}, scheduleRender() {}})};
  c.$ = () => ({});
  c.base = {href: 'http://localhost/'};
  c.Text.parseQuery = () => ({url: ''});
  c.setInterval = () => 1;
  c.requestAnimationFrame = cb => cb();
  c.document.body = {classList: {add() {}, remove() {}}};
  c.RemovalPolicy = new Client(() => c.Page, {now: () => now, timeout: 1000});
  ['js/utils/Deferred.js', 'js/Head.js', 'js/SiteList.js', 'js/EpixSites.js'].forEach(file => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), c, {filename: file});
  });
  attachFrame(c.Page);
  const lists = c.Page.site_lists;
  lists.site_add.render = () => null;
  assertLoading(lists);
  assert.match(JSON.stringify(c.Page.head.render()), /Loading listings/);
  const partial = {content: {}, event: ['peers_added', 2]};
  c.Page.setSiteInfo(partial);
  assert.equal(c.Page.on_site_info.resolved, false);
  const info = {address: C, auth_address: B, xid_directory: 'me.epix', cert_user_id: 'me.epix@xid.epix',
    content: {address: C, settings: {
    languages: [], categories: [[1, 'Files']], removals: {policyId, snapshot: 'removals.json', checkpoint: snapshot.checkpoint}
  }}};
  c.Page.setSiteInfo(info);
  c.Page.setSiteInfo(partial);
  assert.equal(typeof deliverStorage, 'function');
  assert.equal(snapshotReads, 0, 'do not read policy before rollback cache becomes available');
  assertLoading(lists);
  deliverStorage({filter_lang: {}, custom_preference: 42});
  await new Promise(resolve => setImmediate(resolve));
  assertLoading(lists);
  assert.equal(snapshotReads, 1);
  let lateReply;
  if (interrupt) {
    lateReply = deliverSnapshot;
    c.Page.onCloseWebsocket();
    c.Page.setSiteInfo(info);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(snapshotReads, 2);
    assertLoading(lists);
  }
  deliverSnapshot(JSON.stringify(snapshot));
  await new Promise(resolve => setImmediate(resolve));
  assertLoading(lists);
  confirmSave('ok');
  await c.RemovalPolicy.ready();
  lateReply?.({error: 'old socket'});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(snapshotReads, interrupt ? 2 : 1);
  assert.equal(c.RemovalPolicy.check(A).status, 'allowed');
  assert.equal(c.Page.site_lists.loaded, true);
  assert.equal(c.Page.site_lists.policy_unavailable, false);
  assert.equal(lists.site_lists.length, 1);
  assert.equal(c.Page.head.renderSyncBanner(), null);
  const loaded = JSON.stringify(lists.render());
  assert.match(loaded, /The directory is empty/);
  assert.doesNotMatch(loaded, /skeleton|Retry verification/);
  assert.equal(c.Page.local_storage.custom_preference, 42);
  assert.equal(c.Page.user.starred['reader.epix_1'], true);
  c.Page.setSiteInfo({content: info.content, event: ['file_done', 'data/users/reader.epix/sites.json']});
  clearTimeout(c.Page.sync_hide_timer);
  lists.update();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.Page.user.starred['reader.epix_1'], true);
  assert.equal(c.Page.site_info.cert_user_id, info.cert_user_id);
  c.Page.setSiteInfo({...info, auth_address: null, cert_user_id: null, xid_directory: null});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.Page.user.getUserDirectory(), null);
  assert.equal(c.Page.user.starred['reader.epix_1'], undefined);
}

test('listings stored with a trailing slash or query show as the xite they name', () => {
  const h = harness();
  h.apply([row(A + '/', 1), row(B + '/?', 2)]);
  assert.deepEqual(Array.from(h.lists.rows, r => r.address).sort(), [A, B].sort());
  assert.equal(h.lists.policy_unavailable, false);
  const add = new h.context.SiteAdd();
  assert.equal(add.parseAddress('http://127.0.0.1:42222/' + A + '/?x'), A);
  assert.equal(add.parseAddress('not an address'), null);
});

test('a listing that cannot be checked is hidden without the directory-wide banner', () => {
  const h = harness();
  h.decisions.set('unresolved.epix', {status: 'verification_unavailable', error: 'unresolved_address'});
  h.apply([row('unresolved.epix', 1), row(B, 2)]);
  assert.deepEqual(Array.from(h.lists.rows, r => r.address), [B]);
  assert.equal(h.lists.policy_unavailable, false);
});

test('retry without a configuration requests site info and recovers from a failed request', async () => {
  const h = harness();
  const lists = new h.context.SiteLists();
  const page = h.context.Page;
  h.context.RemovalPolicy = new PolicyClient(() => page);
  lists.applyResults({sites: []});
  const requests = [];
  page.cmd = (command, params, cb) => {
    assert.equal(command, 'siteInfo');
    requests.push(cb);
  };
  let info = null;
  page.setSiteInfo = value => { info = value; };
  assert.equal(lists.handlePolicyRetry(), false);
  assertLoading(lists);
  requests.shift()({error: 'offline'});
  await Promise.resolve();
  assert.match(JSON.stringify(lists.render()), /Retry verification/);
  assert.equal(lists.handlePolicyRetry(), false);
  requests.shift()(null);
  await Promise.resolve();
  assert.match(JSON.stringify(lists.render()), /Retry verification/);
  assert.equal(lists.handlePolicyRetry(), false);
  requests.shift()(page.site_info);
  await Promise.resolve();
  assert.equal(info, page.site_info);
});

test('retry reloads the wrapper if the policy script is missing', () => {
  const h = harness();
  const lists = new h.context.SiteLists();
  delete h.context.RemovalPolicy;
  lists.applyResults({sites: [row()]});
  assert.match(JSON.stringify(lists.render()), /Retry verification/);
  assert.equal(lists.handlePolicyRetry(), false);
  assert.equal(h.calls.at(-1).command, 'wrapperReload');
});

test('the New tab lists only what was published in the last 30 days', () => {
  const h = harness();
  const NOW = 10000000, DAY = 86400;
  h.context.Time.timestamp = () => NOW;
  const list = {item_list: new h.context.ItemList(h.context.Site)};
  h.lists.site_lists_db = {1: list};
  h.apply([row(A, 1, {date_added: NOW - DAY}), row(B, 2, {date_added: NOW - 31 * DAY}),
    row(C, 3, {date_added: NOW + 10 * DAY})]);
  const listed = () => Array.from(list.item_list.items, site => site.row.site_id);
  h.context.Page.head.active = 'new';
  h.lists.distribute();
  assert.deepEqual(listed(), [1], 'older than a month and future-dated listings are not new');
  h.context.Page.head.active = 'popular';
  h.lists.distribute();
  assert.deepEqual(listed().sort(), [1, 2, 3]);
});

test('an alias uses its current canonical publisher for claiming and applying ownership', () => {
  const h = harness();
  let address = HYBRID;
  h.context.RemovalRegistry = require('../js/utils/RemovalRegistry.js');
  h.policy.check = value => ({status: 'allowed', canonicalAddress: value === 'books.epix' ? address : value});
  h.policy.guard = (value, cb) => cb(h.policy.check(value));
  let form;
  h.context.Page.setFormEdit = instance => { form = instance; };
  new h.context.Site(row('books.epix')).handleClaimClick();
  assert.equal(form.address, HYBRID);
  const claim = {target_address: HYBRID, claimant_dir: 'other.epix', owner_sign: '{"proof":{}}', title: 'Publisher title'};
  h.context.Page.cmd = (name, args, cb) => {
    assert.equal(name, 'hybridVerifyPublisher');
    assert.equal(args.address, HYBRID);
    cb(true);
  };
  h.context.Claim.verifyAll([claim], () => {});
  const data = {sites: [row('books.epix')], claims: [claim]};
  h.lists.applyResults(data);
  assert.equal(h.lists.rows[0].title, 'Publisher title');
  address = B;
  h.lists.applyResults(data);
  assert.equal(h.lists.rows[0].title, 'SECRET TITLE');
  assert.equal(h.lists.rows[0].claimed_by, undefined);
});
