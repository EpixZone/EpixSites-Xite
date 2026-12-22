const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {h} = require('../js/lib/maquette.js');
const RemovalRegistry = require('../js/utils/RemovalRegistry.js');
const {LEGACY, HYBRID} = require('./xite-addresses.cjs');

const DIRECTORY = 'epix1searchd8hcnyfacvklmszzxwx9ptnf5rde04xf';
const OWNER = 'alice.epix';
const packet = JSON.stringify({proof: {v: 1, xite: HYBRID, role: 'publisher', signer: HYBRID,
  purpose: 'epixsites-claim', signature: 's'.repeat(4400), ml_dsa_65: 'k'.repeat(2604), secp256k1: 'signature'}});
const message = address => ['epixsites-claim', 'v1', DIRECTORY, address, OWNER].join(':');

function setup() {
  const calls = [], writes = [];
  const page = {
    site_info: {address: DIRECTORY, cert_user_id: OWNER + '@xid.epix'},
    site_lists: {claims: {}, trust: {}, update() {}},
    user: {getUserDirectory: () => OWNER, claim(...args) { writes.push(args); }},
    cmd(command, params, callback) { calls.push({command, params, callback}); },
    projector: {scheduleRender() {}}
  };
  const c = vm.createContext({
    Page: page, h, RemovalRegistry, _: text => text, LogMixin: {},
    SiteRemoval: {check: () => ({status: 'allowed'})}, Form: {waitingForRules: () => false}
  });
  c.window = c;
  for (const file of ['utils/Claim', 'ClaimForm']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js', file + '.js'), 'utf8'), c);
  }
  return {claim: c.Claim, form: address => new c.ClaimForm({row: {address: 'books.epix'}}, address), calls, page, writes};
}

for (const [address, signature] of [[LEGACY, 'legacy-signature'], [HYBRID, packet]]) {
  const hybrid = address === HYBRID;
  test(address.length + '-character publisher must verify before submitting and on reload', () => {
    const {claim, form, calls, writes} = setup();
    const instance = form(address);
    const command = hybrid ? 'siteSignHybridMessage ' + address + ' epixsites-claim' : 'siteSignMessage ' + address;
    assert.equal(claim.signCommand(address, OWNER), "epix-server " + command + " '" + message(address) + "'");
    assert.match(JSON.stringify(instance.renderProof()), hybrid ? /complete JSON proof/ : /Paste the signature/);
    instance.data.signature = ' ' + signature + '\n';
    instance.handleSubmit();
    assert.equal(writes.length, 0);
    const expected = hybrid ? {address, purpose: 'epixsites-claim', message: message(address), proof: JSON.parse(packet).proof}
      : [message(address), address, signature];
    assert.equal(calls[0].command, hybrid ? 'hybridVerifyPublisher' : 'ecdsaVerify');
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0].params)), expected);
    calls[0].callback(true);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].slice(0, 2), [address, signature]);
    const row = {target_address: address, owner_sign: signature, claimant_dir: OWNER};
    let completed = 0;
    claim.verifyAll([row, row], () => completed++);
    claim.verifyAll([row], () => completed++);
    assert.equal(calls.length, 2, 'duplicate verification waits on one request');
    assert.equal(completed, 0);
    assert.equal(calls[1].command, calls[0].command);
    assert.deepEqual(calls[1].params, calls[0].params);
    calls[1].callback(true);
    assert.equal(completed, 2);
    assert.equal(claim.resolve([row])[address], row);

    const copied = {...row, claimant_dir: 'other.epix', date_added: 100};
    claim.verifyAll([row, copied], () => completed++);
    assert.equal(calls.length, 3);
    calls[2].callback(false);
    assert.equal(completed, 3);
    assert.equal(claim.resolve([row, copied])[address], row);
  });
}

test('native proofs never fall back to a single signature or trust an unsupported command', () => {
  const {claim, form, calls, writes} = setup();
  for (const signature of ['legacy-signature', '{}', 'null', 'x'.repeat(16385)]) {
    let result;
    claim.verify(HYBRID, OWNER, signature, ok => { result = ok; });
    assert.equal(result, false);
  }
  assert.equal(calls.length, 0);
  for (const reply of [false, {error: 'Unknown command'}, 'true', null]) {
    const instance = form(HYBRID);
    instance.data.signature = packet;
    instance.handleSubmit();
    calls.at(-1).callback(reply);
    assert.match(instance.error, /both publisher signatures/);
  }
  assert.ok(calls.every(({command}) => command === 'hybridVerifyPublisher'));
  assert.equal(writes.length, 0);
});

test('a changed identity or listing cannot reuse an approved proof', () => {
  const {claim, form, calls, page, writes} = setup();
  const instance = form(HYBRID);
  instance.data.signature = packet;
  instance.handleSubmit();
  page.user.getUserDirectory = () => 'other.epix';
  calls[0].callback(true);
  assert.match(instance.error, /xID changed/);
  assert.equal(writes.length, 0);
  const row = {target_address: HYBRID, owner_sign: packet, claimant_dir: OWNER};
  claim.verifyAll([row], () => {});
  calls[1].callback(true);
  assert.equal(claim.isVerified(row), true);
  assert.equal(claim.isVerified({...row, target_address: LEGACY}), false);
  page.site_info.address = LEGACY;
  assert.equal(claim.isVerified(row), false);
});
