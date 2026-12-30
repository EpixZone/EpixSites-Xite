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
const Registry = require('../js/utils/RemovalRegistry.js');
const key = address => {
  try { return Registry.targetKey('epix-xite-removal-v1', 'address', address); }
  catch (_) { return null; }
};
const communityIndex = {version: 1, minimum: 10, percent: 75, submissions: 'xid'};
const tick = () => new Promise(resolve => setImmediate(resolve));

function entry(address, xid, slot, value, clock = 1000) {
  return {address, key: key(address), xid, slot, value, clock};
}

function directory(rows, counts = {}, extra = []) {
  const entries = rows.map(item =>
    entry(item.address, item.directory, 'listing', item, item.date_added * 1000));
  return {version: 1, entries: entries.concat(extra), counts, minimum: 10, percent: 75};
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
  class Menu {
    constructor() { this.items = []; }
    addItem(label, action) { this.items.push({label, action}); }
    toggle() {}
    render() { return null; }
  }
  class Form { constructor() { this.data = {}; this.invalid = {}; } }
  class ItemList {
    constructor(Item) { this.Item = Item; this.items = []; }
    sync(rows) { this.items.splice(0, this.items.length, ...rows.map(row => new this.Item(row))); }
  }
  const noop = () => {};
  const context = {
    console, setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout, Map, Set,
    crypto: crypto.webcrypto,
    _: (text, values) => text.replace(/\{(\w+)\}/g, (_, name) => values?.[name] ?? `{${name}}`),
    _n: (n, one, many, values) => (n === 1 ? one : many).replace(/\{(\w+)\}/g, (_, name) => name === 'n' ? n : values?.[name] ?? ''),
    h: (tag, ...args) => ({tag, args}),
    LogMixin: {log: noop, logStart: noop, logEnd: noop},
    Time: {timestamp: () => 100000},
    Animation: {}, Menu, Form, ItemList,
    isEmpty: object => !Object.keys(object).length,
    Text: {fileEncode: value => JSON.stringify(value), formatUsername: value => value},
    RemovalPolicy: policy, RemovalRegistry: Registry,
    Page: {
      site_info: {address: C, auth_address: B, xid_directory: 'me.epix', cert_user_id: 'me.epix@xid.epix', content: {settings: {editors: [], trust: {}, communityIndex}}},
      projector: {scheduleRender: noop}, on_loaded: {resolve: noop},
      on_site_info: {then: noop}, on_local_storage: {then: noop},
      // A contributor who already accepted the current community rules.
      local_storage: {community_rules_version: '2026-12-30'}, categories: [[1, 'Files']], head: {active: 'flagged'},
      cmd(command, params, cb) { calls.push({command, params}); if (cb) cb(command === 'communityIndexList' ? directory([row()]) : 'ok'); },
      user: {applyDirectory: noop, my_ratings: {}, starred: {}, my_feedback: {}, my_claims: {}, getUserDirectory: () => 'me.epix'},
      returnFalse: () => false
    },
    document: {createElement: () => { throw new Error('Unexpected navigation or copy'); }}
  };
  context.window = context;
  context.innerWidth = 1000;
  vm.createContext(context);
  ['js/utils/Trust.js', 'js/utils/Claim.js', 'js/utils/SiteRemoval.js', 'js/utils/CommunityIndex.js', 'js/Site.js',
    'js/SiteAdd.js', 'js/SiteLists.js', 'js/ClaimForm.js', 'js/User.js'].forEach(file => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, {filename: file});
  });
  const lists = context.Page.site_lists = new context.SiteLists();
  lists.site_add.render = () => null;
  function apply(rows) {
    lists.applyResults({sites: rows, claims: [], ratings: [], feedback: [], stars: []});
  }
  return {context, policy, decisions, calls, lists, apply};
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

test('community decisions hide every record for the address and survive resubmission', () => {
  const h = harness();
  const result = h.context.CommunityIndex.project(directory(
    [row(), row(A, 2), row(B, 3, {title: 'Visible', description: 'Visible', tags: ''})],
    {[key(A)]: {remove: 12, total: 16, removed: true}},
    [entry(A, 'me.epix', 'claim', {owner_sign: 'proof', title: 'SECRET TITLE'}),
      entry(A, 'me.epix', 'star', {starred: true}),
      entry(A, 'me.epix', 'rating', {label: 'a'}),
      entry(A, 'me.epix', 'feedback', {reason: 'spam'})]
  ));
  for (const slot of ['claims', 'stars', 'ratings', 'feedback']) assert.equal(result[slot].length, 0);
  h.lists.applyResults(result);
  assert.equal(h.lists.rows.length, 1);
  assert.equal(h.lists.rows[0].address, B);
  assert.equal(h.lists.removals.length, 1);
  assertNoTarget(h.context.SiteRemoval.render(h.lists.removals[0]));
  assertNoTarget(new h.context.Site(row()).render());
  h.lists.applyResults(h.context.CommunityIndex.project(directory([row(A, 99)])));
  assert.equal(h.lists.rows.length, 0);
  assert.equal(h.lists.removals.length, 1);
});

test('old weighted thresholds cannot remove a listing below either new limit', () => {
  const h = harness();
  Object.assign(h.context.Page.site_info.content.settings.trust, {delist_net: 1, delist_min_reporters: 1});
  const counts = {[key(A)]: {remove: 9, total: 9, removed: false}, [key(B)]: {remove: 10, total: 14, removed: false}};
  h.lists.applyResults(h.context.CommunityIndex.project(directory([row(), row(B)], counts)));
  assert.equal(h.lists.removals.length, 0);
  assert.equal(h.lists.rows.length, 2);
  assert.equal(h.lists.flagged_list.items.length, 2);
  assert.equal(h.lists.trust['author.epix_' + key(A)].state, 'warned');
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

test('unsigned metadata cannot forge the target, xID, vote counts or owner', () => {
  const h = harness();
  const forged = {...row(B), directory: 'admin.epix', claimed_by: 'admin.epix', ballot: {remove: 30, total: 30}};
  const result = h.context.CommunityIndex.project(directory([], {}, [
    entry(A, 'me.epix', 'listing', forged),
    entry(A, 'other.epix', 'listing', row(), 2000),
    entry(B, 'bad/xid', 'listing', row(B)),
    {...entry(B, 'bad.epix', 'listing', row(B)), key: key(A)},
    entry(A, 'me.epix', 'claim', {target_address: B, claimant_dir: 'admin.epix', owner_sign: 'proof'}),
    entry(A, 'me.epix', 'feedback', {reason: 'malware', note: A})
  ]));
  assert.equal(result.sites.length, 1);
  assert.equal(result.sites[0].address, A);
  assert.equal(result.sites[0].directory, 'me.epix');
  assert.equal(result.sites[0].site_id, key(A));
  assert.equal(result.sites[0].claimed_by, undefined);
  assert.equal(result.sites[0].ballot.remove, 0);
  assert.equal(result.claims[0].target_address, A);
  assert.equal(result.claims[0].claimant_dir, 'me.epix');
  assert.equal(result.feedback.length, 0);
});

test('native updates coalesce during a read and discard the stale result', async () => {
  const h = harness(), replies = [];
  h.context.Page.cmd = (command, params, cb) => {
    assert.equal(command, 'communityIndexList');
    replies.push(cb);
  };
  h.lists.update();
  for (let i = 0; i < 20; i++) h.lists.scheduleUpdate();
  assert.equal(replies.length, 1);
  replies[0](directory([row()]));
  await tick();
  assert.equal(h.lists.rows.length, 0);
  assert.equal(replies.length, 2);
  replies[1](directory([row(B)]));
  await tick();
  assert.equal(h.lists.rows[0].address, B);
  assert.equal(h.lists.site_add.site_db[B].address, B);
  assert.equal(h.lists.updating, false);
});

test('late replies cannot restore stale listings after a disconnect', async () => {
  const h = harness();
  let reply;
  h.context.Page.cmd = (command, params, cb) => { reply = cb; };
  h.apply([row()]);
  h.lists.update();
  h.lists.pause();
  reply(directory([row()]));
  await tick();
  assert.equal(h.lists.rows.length, 0);
  assert.equal(h.lists.index_unavailable, true);
});

test('personal controls use only native records for the active xID', async () => {
  const h = harness();
  const page = h.context.Page;
  const user = page.user = new h.context.User();
  page.cmd = (command, params, cb) => cb(directory([row()], {}, [
    entry(A, 'me.epix', 'rating', {label: 'a'}),
    entry(A, 'other.epix', 'feedback', {reason: 'dead'}),
    entry(A, 'me.epix', 'star', {starred: true})
  ]));
  const uri = 'author.epix_' + key(A);
  h.lists.update();
  await tick();
  assert.equal(user.my_ratings[uri], 'a');
  assert.equal(user.starred[uri], true);
  assert.equal(user.my_feedback[uri], undefined);
  page.site_info.xid_directory = 'other.epix';
  h.lists.update();
  await tick();
  assert.equal(user.my_ratings[uri], undefined);
  assert.equal(user.starred[uri], undefined);
  assert.equal(user.my_feedback[uri], 'dead');
});

test('invalid native results clear the directory and retry without a raw fallback', async () => {
  for (const reply of [{error: 'unsupported'}, {...directory([row()]), percent: 10},
    directory([row()], {[key(A)]: {remove: 11, total: 10, removed: false}})]) {
    const h = harness();
    h.apply([row()]);
    h.context.Page.cmd = (command, params, cb) => {
      assert.equal(command, 'communityIndexList');
      cb(reply);
    };
    h.lists.update();
    await tick();
    assert.equal(h.lists.rows.length, 0);
    assert.equal(h.lists.index_unavailable, true);
    assert.ok(h.lists.update_timer);
    assert.match(JSON.stringify(h.lists.render()), /Could not verify the community index/);
    h.lists.cancelUpdate();
  }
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

test('native writes submit only a verified canonical address and a slot', () => {
  const h = harness();
  const user = new h.context.User();
  h.lists.scheduleUpdate = () => {};
  h.policy.guard = (address, cb) => cb({...h.policy.check(address), canonicalAddress: address === 'name.epix' ? B : address});
  let result;
  user.put('name.epix', 'listing', {title: 'Test'}, value => result = value);
  assert.equal(result, 'ok');
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].command, 'communityIndexPut');
  assert.deepEqual({...h.calls[0].params}, {address: B, slot: 'listing', value: {title: 'Test'}});
  h.decisions.set(A, {status: 'removed', removedKey: key(A), reasonCode: 'malware'});
  user.put(A, 'listing', {title: 'Test'}, value => result = value);
  assert.equal(result.notified, true);
  assert.equal(h.calls.filter(call => call.command === 'communityIndexPut').length, 1);
});

test('an unsuccessful fresh guard cannot reuse a stale allowed decision', () => {
  const h = harness();
  h.policy.guard = (address, cb) => cb({status: 'verification_unavailable'});
  let decision;
  h.context.SiteRemoval.guard(A, value => decision = value);
  assert.equal(decision.status, 'verification_unavailable');
});

test('voting is final, bound to the current xID and uses fixed reason codes', () => {
  const h = harness();
  const user = new h.context.User();
  h.context.Page.user = user;
  h.lists.scheduleUpdate = () => {};
  let result, confirm;
  const site = new h.context.Site(row());
  const cmd = h.context.Page.cmd;
  h.context.Page.cmd = (command, params, cb) => {
    if (command === 'wrapperConfirm') {
      assert.match(params[0], /public and final.*10.*75%/);
      confirm = cb;
    } else cmd(command, params, cb);
  };
  site.submitVote('keep');
  confirm(2);
  assert.equal(h.calls.length, 0);
  site.submitVote('abuse');
  h.context.Page.site_info.xid_directory = 'another.epix';
  confirm(1);
  assert.equal(h.calls.length, 0);
  site.submitVote('keep');
  confirm(1);
  assert.equal(h.calls[0].command, 'communityIndexVote');
  assert.deepEqual({...h.calls[0].params}, {address: A, reason: 'keep'});
  user.vote(A, A, value => result = value);
  assert.equal(result, null);
  h.context.SiteRemoval.remember({[key(A)]: {removed: true}});
  user.vote(A, 'malware', value => result = value);
  assert.equal(result.notified, true);
  assert.equal(h.calls.filter(call => call.command === 'communityIndexVote').length, 1);
});

test('the card offers one keep action and three removal reasons until this xID votes', () => {
  const h = harness();
  const site = new h.context.Site(row());
  const menu = () => {
    site.handleActionsClick({currentTarget: {}});
    return site.menu_actions.items.map(item => item.label);
  };
  const choices = menu().filter(text => /Vote to keep|Remove for/.test(text));
  assert.equal(choices.length, 4);
  assert.equal(choices.includes('Vote to keep'), true);
  site.row.ballot = {own: 'keep', remove: 1, total: 2};
  const voted = menu();
  assert.equal(voted.some(label => typeof label === 'string' && /Vote to keep|Remove for/.test(label)), false);
  assert.match(JSON.stringify(voted.find(label => typeof label === 'function')()), /Your vote: Keep listed/);
});

test('a fresh native removal blocks an open before the next index event', () => {
  const h = harness();
  h.apply([row()]);
  h.context.Page.cmd = (command, params, cb) => {
    h.calls.push({command, params});
    if (command === 'communityIndexList') cb(directory([], {[key(A)]: {remove: 10, total: 10, removed: true}}));
  };
  new h.context.Site(h.lists.rows[0]).handleOpenClick({preventDefault() {}});
  assert.equal(h.calls.some(call => call.command === 'wrapperOpenWindow'), false);
  assert.equal(h.context.SiteRemoval.check(A).status, 'removed');
  h.lists.cancelUpdate();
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
  confirm(1);
  assert.equal(h.calls.some(call => call.command === 'wrapperOpenWindow'), false);
  assertNoTarget(site.render());
});

test('bounded records reject identifying fields and no legacy feed can publish addresses', () => {
  const h = harness();
  assertNoTarget(h.context.SiteRemoval.render({removedKey: key(A), reasonCode: A, source: A, address: A}));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'content.json'), 'utf8'));
  assert.deepEqual(manifest.settings.communityIndex, communityIndex);
  assert.deepEqual(manifest.feeds, {});
  assert.deepEqual(manifest.includes || {}, {});
  assert.deepEqual(manifest.distribution.paths, {});
  for (const file of ['dbschema.json', 'data/users/content.json', 'data-default/users/content-default.json']) {
    assert.equal(fs.existsSync(path.join(root, file)), false);
    assert.equal(manifest.files[file], undefined);
  }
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
  context.Page.user = {applyDirectory() {}};
  context.Page.head = {active: "popular"};
  context.Page.projector = {scheduleRender() {}};
  context.Page.cmd = () => {};
  lists.update();
  assert.equal(lists.updating, true);
  context.Page.onCloseWebsocket();
  assert.equal(lists.updating, false);
  assert.equal(lists.paused, true);
  lists.update();
  assert.equal(lists.updating, false, 'wait for the next site snapshot before refreshing');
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
      else if (command === 'communityIndexList') cb(directory(
        [row(B, 1, {directory: 'reader.epix', title: 'Chess'})], {},
        [entry(B, 'me.epix', 'star', {starred: true})]));
      else if (command === 'fileGet') { snapshotReads++; deliverSnapshot = cb; }
      else if (command === 'wrapperSetLocalStorage') confirmSave = cb;
      else throw new Error('Unexpected startup request: ' + command);
    }
  };
  c.maquette = {h: c.h, createProjector: () => ({replace() {}, scheduleRender() {}})};
  c.$ = () => ({});
  c.base = {href: 'http://localhost/'};
  c.Text.parseQuery = () => ({url: ''});
  c.Text.toUrl = text => text;
  c.setInterval = () => 1;
  c.requestAnimationFrame = cb => cb();
  c.document.body = {classList: {add() {}, remove() {}}};
  c.RemovalPolicy = new Client(() => c.Page, {now: () => now, timeout: 1000});
  ['js/utils/Deferred.js', 'js/Head.js', 'js/SiteList.js', 'js/EpixSites.js'].forEach(file => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), c, {filename: file});
  });
  const lists = c.Page.site_lists;
  lists.site_add.render = () => null;
  assertLoading(lists);
  assert.match(JSON.stringify(c.Page.head.render()), /Loading listings/);
  const partial = {content: {}, event: ['peers_added', 2]};
  c.Page.setSiteInfo(partial);
  assert.equal(c.Page.on_site_info.resolved, false);
  const info = {address: C, auth_address: B, xid_directory: 'me.epix', cert_user_id: 'me.epix@xid.epix',
    content: {address: C, settings: {
    communityIndex, languages: [], categories: [[1, 'Files']], removals: {policyId, snapshot: 'removals.json', checkpoint: snapshot.checkpoint}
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
  assert.match(loaded, /Chess/);
  assert.doesNotMatch(loaded, /skeleton|Retry verification/);
  assert.equal(c.Page.local_storage.custom_preference, 42);
  assert.equal(c.Page.user.starred['reader.epix_' + key(B)], true);
  c.Page.setSiteInfo({content: info.content, event: ['community_index', true]});
  clearTimeout(c.Page.sync_hide_timer);
  assert.ok(lists.update_timer, 'a community index event schedules a new native read');
  lists.update();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.Page.user.starred['reader.epix_' + key(B)], true);
  assert.equal(c.Page.site_info.cert_user_id, info.cert_user_id);
  c.Page.setSiteInfo({...info, auth_address: null, cert_user_id: null, xid_directory: null});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.Page.user.getUserDirectory(), null);
  assert.equal(c.Page.user.starred['reader.epix_' + key(B)], undefined);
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

test('voting defaults on, while the owner switch requires explicit native authorization', () => {
  const h = harness();
  const {Page, CommunityIndex} = h.context;
  const reply = directory([row(A, 1, {canSetModeration: true, moderation: false})]);
  Page.site_info.settings = {own: true};
  h.lists.applyResults(CommunityIndex.project(reply));
  assert.equal(h.lists.votingEnabled, true);
  const status = h.lists.renderModeration();
  assert.equal(status.tag, 'span.voting-state');
  assert.match(JSON.stringify(status), /Community voting on/);
  h.lists.handleModerationClick();
  assert.equal(h.calls.length, 0);
  for (const invalid of [{moderation: 'false'}, {moderation: null}, {canSetModeration: 1}, {canSetModeration: 'true'}]) {
    assert.equal(CommunityIndex.validate({...reply, ...invalid}), false);
  }
  Page.site_info.content.settings.communityIndex = {...communityIndex, moderation: false};
  assert.equal(CommunityIndex.validate(reply), false, 'an older node cannot override a signed pause');
  assert.equal(h.lists.votingEnabled, false);
});

test('disabled voting hides ballots and preserves removals, ratings, stars, feedback and submissions', () => {
  const h = harness();
  const {Page, CommunityIndex, User, Site, SiteRemoval} = h.context;
  Page.user = new User();
  h.lists.scheduleUpdate = () => {};
  Page.site_info.content.settings.communityIndex = {...communityIndex, moderation: false};
  const counts = {
    [key(A)]: {remove: 12, total: 16, removed: true},
    [key(B)]: {remove: 3, total: 4, removed: false, own: 'keep'}
  };
  const results = CommunityIndex.project({...directory([row(), row(B)], counts, [
    entry(B, 'me.epix', 'star', {starred: true}),
    entry(B, 'me.epix', 'rating', {label: 'm'}),
    entry(B, 'me.epix', 'feedback', {reason: 'dead'})
  ]), moderation: false});
  h.lists.applyResults(results);
  Page.user.applyDirectory(results);
  assert.equal(h.lists.rows.length, 1);
  assert.equal(h.lists.rows[0].address, B);
  assert.equal(h.lists.rows[0].ballot, null);
  assert.equal(SiteRemoval.check(A).status, 'removed');
  assert.equal(h.lists.flagged_count, 1);
  assert.match(JSON.stringify(h.lists.renderModeration()), /Community voting off/);
  const site = new Site(h.lists.rows[0]);
  site.show_evidence = true;
  const evidence = JSON.stringify(site.render());
  assert.doesNotMatch(evidence, /to remove|to keep|Listing votes|Vote, report|Reported by the community|more votes/);
  assert.match(evidence, /Listing feedback/);
  assert.match(evidence, /Dead or broken/);
  assert.equal(Page.user.my_ratings[site.getUri()], 'm');
  assert.equal(Page.user.starred[site.getUri()], true);
  site.handleActionsClick({currentTarget: {}});
  const options = site.menu_actions.items.map(item => item.label);
  assert.ok(options.includes('Spam or duplicate'));
  assert.ok(options.includes('✓ Dead or broken'));
  assert.ok(!options.some(label => typeof label !== 'string' || /Vote to keep|Remove for/.test(label)));
  site.submitVote('keep');
  Page.user.vote(B, 'abuse', result => assert.equal(result, null));
  assert.equal(h.calls.length, 0);
  for (const [slot, value] of [['listing', {title: 'Books'}], ['listing', null],
    ['star', null], ['feedback', {reason: 'spam'}], ['rating', {label: 'g'}]]) {
    Page.user.put(B, slot, value, result => assert.equal(result, 'ok'));
    assert.deepEqual({...h.calls.at(-1).params}, {address: B, slot, value});
  }
  Page.site_info.content.settings.communityIndex = communityIndex;
  h.lists.applyResults(CommunityIndex.project(directory([row(A), row(B)], {[key(B)]: counts[key(B)]})));
  assert.equal(SiteRemoval.check(A).status, 'removed');
  assert.equal(h.lists.flagged_count, 2);
});

test('a remote pause closes open menus and blocks late confirmations and writes', () => {
  const h = harness();
  const {Page, User, Site, CommunityIndex} = h.context;
  Page.user = new User();
  h.apply([row()]);
  const site = new Site(h.lists.rows[0]);
  let confirm, sign, closed;
  Page.cmd = (command, args, cb) => {
    assert.equal(command, 'wrapperConfirm');
    confirm = cb;
  };
  site.submitVote('keep');
  h.policy.guard = (address, cb) => { sign = () => cb({status: 'allowed', canonicalAddress: address}); };
  let result;
  Page.user.vote(A, 'abuse', value => { result = value; });
  h.context.visible_menu = {hide() { closed = true; }};
  h.lists.applyResults(CommunityIndex.project({...directory([row()]), moderation: false}));
  assert.equal(closed, true);
  confirm(1);
  sign();
  assert.equal(result.cancelled, true);
});

function ownerHarness(options = {}) {
  const h = harness();
  const {Page, CommunityIndex} = h.context;
  const policy = new PolicyClient(() => Page);
  h.policy.request = policy.request.bind(policy);
  Object.assign(Page.site_info, {cert_user_id: null, auth_address: null, xid_directory: null});
  const enabled = options.enabled ?? true;
  Page.site_info.content.settings.communityIndex = {...communityIndex, moderation: enabled};
  h.lists.applyResults(CommunityIndex.project({...directory([row()]), moderation: enabled, canSetModeration: true}));
  Page.cmd = (command, params, cb) => {
    h.calls.push({command, params, cb});
    if (command === 'communityIndexSetModeration' && !options.delay) cb(options.saved || 'ok');
    if (command === 'sitePublish') cb(options.publish || 'ok');
  };
  h.lists.scheduleUpdate = () => { h.scheduled = true; };
  Page.reloadSiteInfo = () => { h.reloaded = true; };
  return h;
}

test('an owner without an xID can sign either change and publish the same root without re-signing', async () => {
  for (const enabled of [true, false]) {
    const h = ownerHarness({enabled});
    const toggle = h.lists.renderModeration();
    assert.equal(toggle.tag, 'button.voting-state');
    assert.equal(toggle.args[0].role, 'switch');
    assert.equal(toggle.args[0]['aria-checked'], String(enabled));
    toggle.args[0].onclick();
    assert.match(h.calls[0].params[0], /Previous removals stay blocked/);
    h.calls[0].cb(1);
    await tick();
    assert.deepEqual(h.calls.map(c => c.command),
      ['wrapperConfirm', 'communityIndexSetModeration', 'sitePublish', 'wrapperNotification']);
    assert.deepEqual({...h.calls[1].params}, {enabled: !enabled, expected: enabled});
    assert.deepEqual({...h.calls[2].params}, {inner_path: 'content.json', sign: false});
    assert.equal(h.calls[3].params[0], 'done');
    assert.equal(h.lists.moderation, !enabled);
    assert.ok(h.scheduled && h.reloaded);
  }
});

test('unpublished signed settings stay local and a failed or out-of-date signature never publishes', async () => {
  const h = ownerHarness({publish: {error: 'no peers'}});
  await h.lists.saveModeration(true);
  assert.equal(h.lists.moderation, false);
  assert.match(h.calls.at(-1).params[1], /saved locally/);
  const denied = ownerHarness({saved: {error: 'expected value changed'}});
  await denied.lists.saveModeration(false);
  assert.equal(denied.calls.length, 0);
  await denied.lists.saveModeration(true);
  assert.equal(denied.lists.moderation, true);
  assert.deepEqual(denied.calls.map(c => c.command), ['communityIndexSetModeration', 'wrapperNotification']);
  assert.equal(denied.calls.at(-1).params[0], 'error');
  assert.ok(denied.scheduled && denied.reloaded);
});

test('the switch ignores rejected, repeated, stale and disconnected operations', async () => {
  const h = ownerHarness({delay: true});
  h.lists.handleModerationClick();
  h.calls[0].cb(2);
  h.calls[0].cb(1);
  h.lists.handleModerationClick();
  h.lists.handleModerationClick();
  h.calls[1].cb(1);
  assert.equal(h.calls.length, 3);
  h.calls[2].cb(1);
  assert.equal(h.lists.renderModeration().args[0].disabled, true);
  h.lists.handleModerationClick();
  assert.equal(h.calls.length, 4);
  h.lists.pause();
  h.calls[3].cb('ok');
  await tick();
  assert.equal(h.calls.length, 4);
  assert.equal(h.lists.canSetModeration, false);
});
