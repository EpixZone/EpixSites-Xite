const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const RemovalRegistry = require('../js/utils/RemovalRegistry.js');
const {LEGACY, HYBRID} = require('./xite-addresses.cjs');

function setup() {
  const replies = [];
  const context = {
    window: {}, RemovalRegistry,
    Page: {
      site_info: {address: 'epix1searchd8hcnyfacvklmszzxwx9ptnf5rde04xf'},
      cmd(command, params, reply) { replies.push({command, reply}); }
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/utils/Claim.js'), 'utf8'), context);
  return {claim: context.window.Claim, replies};
}

for (const [address, command] of [[LEGACY, 'ecdsaVerify'], [HYBRID, 'hybridVerifyPublisher']]) {
  const row = {target_address: address, claimant_dir: 'alice.epix',
    owner_sign: address === HYBRID ? JSON.stringify({proof: {role:'publisher'}}) : 'sample'};

  test(command + ' ignores late approval of a cancelled batch while the retry is pending', () => {
    const {claim, replies} = setup();
    let abandoned = 0, completed = 0;
    claim.verifyAll([row, row], () => abandoned++);
    claim.verifyAll([row], () => abandoned++);
    assert.equal(replies.length, 1);
    claim.cancelPending();
    claim.cancelPending();
    claim.verifyAll([row, row], () => completed++);
    assert.deepEqual(replies.map(entry => entry.command), [command, command]);
    replies[0].reply(true);
    assert.equal(abandoned, 0);
    assert.equal(completed, 0);
    assert.equal(claim.isVerified(row), false);
    replies[1].reply(false);
    assert.equal(completed, 1);
    assert.equal(claim.resolve([row])[address], undefined);
  });

  test(command + ' keeps confirmed proofs and ignores stale denial after reconnect', () => {
    const {claim, replies} = setup();
    const other = {...row, claimant_dir:'other.epix'};
    claim.verifyAll([row, other], () => assert.fail('Incomplete batch must not finish'));
    replies[0].reply(true);
    claim.cancelPending();
    let completed = 0;
    claim.verifyAll([row, other], () => completed++);
    assert.equal(replies.length, 3, 'only the interrupted proof needs verification');
    assert.equal(claim.isVerified(row), true);
    assert.equal(claim.isVerified(other), false);
    replies[2].reply(true);
    replies[1].reply(false);
    assert.equal(completed, 1);
    assert.equal(claim.isVerified(other), true);
  });
}
