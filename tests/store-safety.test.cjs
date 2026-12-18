const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const h = (tag, ...children) => ({tag, children});
const Page = {local_storage: {}, projector: {scheduleRender() {}}, saveLocalStorage(cb) { if(cb)cb(); },
  on_local_storage: {then(cb) {cb();}}};
const context = {window:{}, Page, h, _: text => text, LogMixin: {}, Text:{}, Time:{},
  Trust: {reasonName: x => x}, console,
  SiteRemoval: {check: () => ({status: 'allowed'}), records: () => [], target: () => null}};
vm.createContext(context);
for (const file of ['Site.js', 'SiteLists.js', 'User.js']) {
  vm.runInContext(fs.readFileSync(__dirname + '/../js/' + file, 'utf8'), context);
}
const lists = Object.create(context.window.SiteLists.prototype);
lists.trust = {}; lists.hide_adult = true; lists.distribute = () => {};
const row = {directory:'alice.epix', claimed_by: 'owner.epix'};
assert.equal(lists.isBrowsable(row), true);
lists.setBlocked('alice.epix', true);
assert.equal(lists.isBrowsable(row), false);
lists.setBlocked('alice.epix', false);
assert.equal(lists.isBrowsable(row), true);
lists.setBlocked('owner.epix', true);
assert.equal(lists.isBrowsable(row), false);
const user = Object.create(context.window.User.prototype);
let accepted;
Page.cmd = (_cmd, _params, cb) => cb(2);
user.ensureCommunityRules(v => accepted=v);
assert.equal(accepted,false);
assert.equal(Page.local_storage.community_rules_version,undefined);
Page.cmd = (_cmd, _params, cb) => cb(1);
user.ensureCommunityRules(v => accepted=v);
assert.equal(accepted,true);
assert.equal(Page.local_storage.community_rules_version,'2026-09-16');
Page.cmd = () => {throw Error('Must not ask twice for the same version');};
user.ensureCommunityRules(v => accepted=v);
assert.equal(accepted,true);
console.log('PASS: local blocks, rule acceptance and cancellation');
