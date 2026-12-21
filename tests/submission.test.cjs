const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webcrypto} = require('node:crypto');
const {h} = require('../js/lib/maquette.js');

const identity = {cert_user_id: 'me.epix@xid.epix', xid_directory: 'me.epix', auth_address: 'me'};
const listing = {site_id: 7, directory: 'me.epix', address: 'books.epix', title: 'Books',
  description: 'Reading lists', category: 1, rating: 'g', language: 'en'};

function harness() {
  const calls = [];
  const replies = {
    wrapperConfirm: (_, cb) => cb(1), dbQuery: (_, cb) => cb([]), fileGet: (_, cb) => cb('{"post":[]}'),
    recordSign: ([record], cb) => cb(record), fileWrite: (_, cb) => cb('ok'), sitePublish: (_, cb) => cb('ok')
  };
  const page = {
    site_info: {...identity}, setSiteInfo(info) { this.site_info = info; },
    local_storage: {}, on_local_storage: {then: fn => fn()}, saveLocalStorage: fn => fn(),
    site_lists: {state: 'siteadd', claims: {}, trust: {}, update() {}},
    projector: {scheduleRender() {}}, setUrl() {}, setFormEdit(form) { this.form_edit = form; },
    languages: ['en'], translatedCategories: () => [[1, 'Forums']],
    cmd(name, params, cb) {
      calls.push(name);
      if (cb) replies[name](params, cb);
    }
  };
  const context = vm.createContext({
    Page: page, h, _: text => text, crypto: webcrypto, Menu: class {}, Animation: {}, LogMixin: {},
    requestAnimationFrame: fn => fn(), setTimeout: fn => fn(),
    Text: {fileEncode: JSON.stringify}, Time: {timestamp: () => 100},
    SiteRemoval: {
      clean: value => value?.endsWith('.epix') ? value : null,
      target: (collection, record) => record.deleted ? null : record.address || record.target_address,
      check: () => ({status: 'allowed'}), guard: (address, cb) => cb({status: 'allowed'}),
      message: () => 'Unavailable'
    }
  });
  context.window = context;
  for (const module of ['utils/Form', 'User', 'SiteAdd', 'Site', 'ClaimForm']) {
    const file = path.join(__dirname, '..', 'js', module + '.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, {filename: file});
  }
  page.user = new context.User();
  const add = new context.SiteAdd();
  add.form.setData({...listing});
  add.render();
  return {page, add, context, replies, calls};
}

test('cancelled and anonymous xId selections stop, and only the refreshed identity resumes submission', () => {
  const {page, add, replies, calls} = harness();
  page.site_info = {};
  replies.certXid = (_, cb) => cb('Not changed');
  add.handleSubmit();
  assert.deepEqual(calls, ['certXid']);
  let refresh;
  replies.certXid = (_, cb) => cb('ok');
  replies.siteInfo = (_, cb) => { refresh = cb; };
  add.handleSubmit();
  refresh({cert_user_id: null});
  assert.equal(calls.filter(c => c === 'certXid').length, 2);
  add.handleSubmit();
  assert.ok(!calls.includes('recordSign'));
  refresh(identity);
  assert.equal(page.user.getUserDirectory(), 'me.epix');
  assert.equal(calls.filter(c => c === 'sitePublish').length, 1);
});

test('submit focuses the first invalid field and rejects whitespace before requesting a signature', () => {
  const {add, calls} = harness();
  Object.assign(add.form.data, {address: 'invalid', title: '    ', description: '\t'});
  const actions = [];
  add.form.nodes.address = {
    querySelector: () => null, focus: () => actions.push('focus'), scrollIntoView: () => actions.push('scroll')
  };
  add.handleSubmit();
  assert.deepEqual(actions, ['focus', 'scroll']);
  assert.match(add.form.invalid.address, /Invalid site/);
  assert.equal(add.form.invalid.title, 'This field is required');
  assert.equal(add.form.invalid.description, 'This field is required');
  assert.deepEqual(calls, []);
});

test('declining the rules keeps the draft without a failure, while a failed save shows an inline error', () => {
  const {add, replies, calls} = harness();
  replies.wrapperConfirm = (_, cb) => cb(2);
  add.handleSubmit();
  assert.equal(add.form.error, null);
  assert.equal(add.form.submitting, false);
  assert.deepEqual(calls, ['wrapperConfirm']);
  replies.wrapperConfirm = (_, cb) => cb(1);
  replies.recordSign = (_, cb) => cb({error: 'private bridge error'});
  add.handleSubmit();
  assert.equal(add.form.data.title, 'Books');
  assert.match(add.form.error, /Could not save/);
  assert.equal(add.form.submitting, false);
  assert.ok(!calls.includes('fileWrite'));
  const message = add.render().children.find(node => node.properties?.role === 'alert');
  assert.equal(message.text, add.form.error);
});

test('a dismissed rules dialog leaves the draft usable and a stale answer cannot submit it', () => {
  const {add, replies, calls} = harness();
  const prompts = [];
  replies.wrapperConfirm = (_, cb) => prompts.push(cb);
  add.handleSubmit();
  assert.equal(add.form.submitting, false);
  add.form.data.title = 'Revised title';
  add.handleSubmit();
  assert.equal(prompts.length, 2);
  prompts[0](1);
  assert.ok(!calls.includes('recordSign'));
  prompts[1](1);
  assert.equal(calls.filter(c => c === 'recordSign').length, 1);
});

test('retry publishes the saved listing once more without signing or writing a duplicate', () => {
  const {add, replies, calls, page, context} = harness();
  replies.sitePublish = (_, cb) => cb({error: 'offline'});
  add.handleSubmit();
  assert.match(add.form.error, /Saved locally/);
  assert.equal(page.site_lists.state, 'siteadd');
  page.site_info.xid_directory = 'other.epix';
  add.handleSubmit();
  assert.match(add.form.error, /original xId/);
  page.site_info.xid_directory = 'me.epix';
  context.SiteRemoval.check = () => ({status: 'verification_unavailable'});
  add.handleSubmit();
  assert.equal(add.form.error, 'Unavailable');
  context.SiteRemoval.check = () => ({status: 'allowed'});
  replies.sitePublish = (_, cb) => cb('ok');
  add.handleSubmit();
  assert.deepEqual(calls.filter(c => ['recordSign', 'fileWrite', 'sitePublish'].includes(c)),
    ['recordSign', 'fileWrite', 'sitePublish', 'sitePublish']);
  assert.equal(page.site_lists.state, null);
  assert.equal(add.form.data.title, undefined);
});

test('edits reject blank titles and preserve changes through write and publish failures', () => {
  const {page, context, replies, calls} = harness();
  const site = new context.Site({...listing});
  site.handleEditClick();
  const form = page.form_edit;
  form.render();
  form.data.title = '  ';
  form.handleSubmitClick();
  assert.equal(form.invalid.title, 'This field is required');
  assert.ok(!calls.includes('recordSign'));
  form.data.title = ' New title ';
  replies.fileWrite = (_, cb) => cb({error: 'offline'});
  form.handleSubmitClick();
  assert.match(form.error, /Could not save/);
  assert.equal(form.data.title, 'New title');
  assert.equal(form.hidden, false);
  replies.fileWrite = (_, cb) => cb('ok');
  replies.sitePublish = (_, cb) => cb(null);
  form.handleSubmitClick();
  assert.match(form.error, /Saved locally/);
  replies.sitePublish = (_, cb) => cb('ok');
  form.handleSubmitClick();
  assert.equal(form.hidden, true);
  assert.equal(calls.filter(c => c === 'recordSign').length, 2);
});

test('a saved claim can retry publication without asking for another signature', () => {
  const {page, replies, calls, context} = harness();
  const claim = new context.ClaimForm({row: listing});
  page.user.my_claims[listing.address] = true;
  page.site_lists.claims[listing.address] = {owner_sign: 'proof', claimant_dir: identity.xid_directory};
  replies.sitePublish = (_, cb) => cb({error: 'offline'});
  claim.handleSubmit();
  assert.equal(claim.hidden, false);
  assert.match(claim.error, /Saved locally/);
  replies.sitePublish = (_, cb) => cb('ok');
  claim.handleSubmit();
  assert.equal(claim.hidden, true);
  assert.equal(calls.filter(c => c === 'recordSign').length, 1);
});
