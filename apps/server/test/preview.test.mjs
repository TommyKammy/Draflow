import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { NodeRegistry } from '@draflow/core';
import { standardNodes, noOpNode } from '@draflow/nodes';
import { NodeHost } from '../dist/host.js';
import { publish as publishCompensations } from './compensation-fixture.mjs';
import { until } from './fixture.mjs';

const fixture = (name) => JSON.parse(readFileSync(new URL('../../../examples/' + name + '.json', import.meta.url)));
function setup(t, options = {}) {
  const organization = randomUUID();
  const h = new NodeHost(':memory:', {
    organization, registry: new NodeRegistry().registerAll(standardNodes),
    ...(process.env.DRAFLOW_TEST_POSTGRES && {
      shared: { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
    }),
    ...options,
    ...(options.httpAuth && { httpAuth: { ...options.httpAuth, organization } }),
  });
  t.after(() => h.close());
  return { h, operate: (role, query) => h.operate({ organization, actor: role, role }, query) };
}

test('publication preview keeps the cron expression and follows Switch outputs through local transforms', t => {
  const { h } = setup(t);
  const flow = fixture('order-sync');
  const cron = '*/15 9-17 * * MON-FRI';
  const timer = flow.nodes.find(n => n.id === 'timer');
  timer.parameters = { mode: 'cron', cron, timezone: 'Asia/Tokyo' };
  const read = flow.nodes.find(n => n.id === 'read');
  const local = ['switch', 'sort', 'removeDuplicates', 'limit'].map(id => ({
    ...timer, id, name: id, type: 'draflow.' + id, parameters: {},
  }));
  flow.nodes = [timer, ...local, read];
  flow.connections = flow.nodes.slice(1).map((node, i) => ({
    id: 'c' + i, from: { node: flow.nodes[i].id, port: 'main', index: i === 1 ? 3 : 0 },
    to: { node: node.id, port: 'main', index: 0 },
  }));
  const [trigger] = h.previewPublication(flow).triggers;
  assert.equal(trigger.schedule.expression, cron);
  assert.deepEqual(trigger.effects.map(e => [e.nodeId, e.kind]), [['read', 'read']]);
});

test('order sync preview predicts both entry points and the actual credential-scoped requests without dispatch', async (t) => {
  const flow = fixture('order-sync');
  const origin = 'https://orders.example.test';
  const resolutions = [], requests = [], bodies = [];
  const { h, operate } = setup(t, {
    httpAuth: {
      grants: ['read', 'send'].map((id) => ({ workflowId: flow.id, nodeId: id, origin, kind: 'bearer', id: 'orders-' + id })),
      resolve(id) { resolutions.push(id); return 'token-for-' + id; },
    },
    fetch: async (url, init) => {
      requests.push([init.method, url, new Headers(init.headers).get('authorization')]);
      if (init.method === 'POST') bodies.push(JSON.parse(init.body));
      return Response.json([{ amount: 7, approved: true }, { amount: 80, approved: false }]);
    },
  });
  const query = { op: 'preview', workflow: flow };
  const stats = h.stats();
  for (const role of ['operator', 'viewer'])
    assert.throws(() => operate(role, query), (e) => e.status === 403);
  const preview = operate('publisher', query);
  assert.deepEqual(operate('admin', query), preview);
  assert.deepEqual(preview.triggers.map(({ nodeId, path, schedule }) => [nodeId, path, schedule]),
    [['hook', '/webhook/orders', undefined], ['timer', undefined, { intervalMs: 60000 }]]);
  for (const trigger of preview.triggers) {
    assert.deepEqual(trigger.effects.map((e) => [e.nodeId, e.kind, e.method, e.destination, e.credentialRefs]), [
      ['read', 'read', 'GET', origin + '/orders', ['orders-read']],
      ['send', 'write', 'POST', origin + '/totals', ['orders-send']],
    ]);
  }
  assert.deepEqual([resolutions, requests], [[], []]);
  assert.deepEqual(h.stats(), stats);
  assert.deepEqual(await h.history.list(flow.id), []);
  assert.deepEqual(operate('publisher', { op: 'audit' }), []);
  assert.ok(!h.webhook('/webhook/orders'));
  assert.equal(h.publish(flow), 1);
  h.activate(flow.id, 1);
  const edited = structuredClone(flow);
  edited.connections.find((edge) => edge.id === 'hook-read').to.node = 'send';
  const changed = operate('publisher', { op: 'preview', workflow: edited });
  assert.deepEqual(changed.triggers.map((trigger) => trigger.effects.map((effect) => effect.nodeId)),
    [['send'], ['read', 'send']]);
  for (const trigger of preview.triggers) {
    const id = h.accept(flow.id, trigger.nodeId, { items: [{ json: {} }] });
    await until(() => h.receipt(id).state === 'finished');
    assert.equal(h.receipt(id).outcome, 'success');
    assert.deepEqual(requests.splice(0), trigger.effects.map((e) => [e.method, e.destination, 'Bearer token-for-' + e.credentialRefs[0]]));
  }
  assert.deepEqual(bodies.map(({ count, total }) => [count, total]), [[1, 7], [1, 7]]);
});

test('preview retains dynamic and undeclared effects, omits secrets and follows disabled pass-through', (t) => {
  const custom = { ...noOpNode, type: 'host.custom', execute: () => assert.fail('preview executed a node') };
  const declared = { ...custom, type: 'host.notify', meta: { ...custom.meta, externalEffect: 'write' } };
  const { h } = setup(t, { registry: new NodeRegistry().registerAll([...standardNodes, custom, declared]) });
  const flow = fixture('order-sync');
  const read = flow.nodes.find((n) => n.id === 'read'), send = flow.nodes.find((n) => n.id === 'send');
  delete read.credentials;
  read.parameters.authentication = 'none';
  read.parameters.url = 'https://user:SECRET@example.test/path?token=SECRET#SECRET';
  send.parameters.url = '={{ $json.SECRET }}';
  send.parameters.method = '={{ $json.method }}';
  send.parameters.headers = { Authorization: 'SECRET' };
  flow.nodes.find((n) => n.id === 'timer').disabled = true;
  flow.nodes.find((n) => n.id === 'keep').disabled = true;
  flow.nodes.find((n) => n.id === 'split').type = custom.type;
  flow.nodes.find((n) => n.id === 'aggregate').type = declared.type;
  flow.nodes.push({ ...send, id: 'orphan', name: 'Unreachable' });
  const preview = h.previewPublication(flow);
  assert.equal(preview.triggers.length, 1);
  assert.deepEqual(preview.triggers[0].effects.map((e) => [e.nodeId, e.kind, e.destination]), [
    ['read', 'read', 'https://example.test/path'], ['split', 'undeclared', null],
    ['aggregate', 'write', null], ['send', 'unknown', null],
  ]);
  assert.ok(!JSON.stringify(preview).includes('SECRET'));
  const checked = h.checkHttpGrants(flow);
  assert.deepEqual(checked.triggers[0].effects.map((e) => e.grantStatus), ['anonymous', undefined, undefined, 'runtime']);
  assert.ok(!JSON.stringify(checked).includes('SECRET'));
});

// Record the request after the host has applied its destination grant and credentials.
function receiver(grants, response) {
  const requests = [];
  const options = {
    httpAuth: { grants, resolve: (id) => 'token-' + id },
    fetch: async (url, init) => {
      const target = new URL(url);
      requests.push([init.method, target.origin + target.pathname, new Headers(init.headers).get('authorization')]);
      return Response.json(response(init.method));
    },
  };
  return { requests, options };
}
const expectedRequest = (e) => [e.method, e.destination, e.credentialRefs.length ? 'Bearer token-' + e.credentialRefs[0] : null];

test('paged reads and nested calls dispatch to the previewed pinned revisions and credential scopes', async (t) => {
  const parent = fixture('order-import'), leaf = fixture('process-order-batch');
  const wrapper = structuredClone(leaf);
  wrapper.id = 'batch-wrapper';
  parent.nodes[1].parameters.workflowId = wrapper.id;
  parent.nodes[1].credentials = { httpAuth: 'source' };
  Object.assign(wrapper.nodes[1], { type: 'draflow.call', typeVersion: 1, parameters: { workflowId: leaf.id, revision: 1 } });
  leaf.nodes[0].parameters.callers = [wrapper.id];
  leaf.nodes[1].parameters.authentication = 'credential';
  leaf.nodes[1].credentials = { httpAuth: 'sink' };
  const { requests, options } = receiver([
    { id: 'source', workflowId: parent.id, nodeId: 'pages', origin: 'https://source.example.test', kind: 'bearer' },
    { id: 'sink', workflowId: leaf.id, nodeId: 'register', origin: 'https://sink.example.test', kind: 'bearer' },
  ], (method) => method === 'GET' ? { items: [{ id: 'one', amount: 5 }], nextCursor: null } : { id: 'receipt' });
  // A host may customize the label without changing the built-in page reader.
  options.registry = new NodeRegistry().registerAll(standardNodes.map((n) => n.type === 'draflow.pages'
    ? { ...n, meta: { ...n.meta, label: 'Order pages', externalEffect: 'none' } } : n));
  const resolutions = [];
  options.httpAuth.versions = { sink: ['current'] };
  options.httpAuth.resolve = (id) => { resolutions.push(id); return 'token-' + id; };
  const { h, operate } = setup(t, options), other = setup(t).h;
  assert.throws(() => h.previewPublication(parent), /Unknown publication/);
  h.publish(leaf);
  h.publish(wrapper);
  const oldUrl = leaf.nodes[1].parameters.url;
  leaf.nodes[1].parameters.url = 'https://new.example.test/changed';
  leaf.nodes[1].credentials.httpAuth = 'new-key';
  h.publish(leaf);
  const effects = h.previewPublication(parent).triggers[0].effects;
  assert.deepEqual(effects.map((e) => [e.workflowId, e.revision, e.destination]), [
    [parent.id, null, parent.nodes[1].parameters.url], [leaf.id, 1, oldUrl],
  ]);
  assert.deepEqual(h.checkHttpGrants(parent).triggers[0].effects.map((e) => [e.workflowId, e.revision, e.grantStatus]),
    [[parent.id, null, 'matched'], [leaf.id, 1, 'matched']]);
  options.httpAuth.grants[1].workflowId = parent.id;
  assert.equal(h.checkHttpGrants(parent).triggers[0].effects[1].grantStatus, 'noGrant');
  options.httpAuth.grants[1].workflowId = leaf.id;
  assert.throws(() => other.previewPublication(parent), /Unknown publication/);
  assert.deepEqual([requests, resolutions], [[], []]);
  h.activate(parent.id, h.publish(parent));
  const run = h.accept(parent.id, 'schedule', { items: [{ json: {} }] });
  await until(() => h.receipt(run).state === 'finished');
  assert.equal(h.receipt(run).outcome, 'success');
  assert.deepEqual(requests.splice(0), effects.map(expectedRequest));
  assert.deepEqual(resolutions.splice(0), ['source', 'sink']);
  operate('admin', { op: 'credentials', target: 'sink', enabled: true, credentialVersion: 'current',
    request: randomUUID(), reason: 'access-change' });
  options.httpAuth.versions.sink.pop();
  assert.deepEqual(h.checkHttpGrants(parent).triggers[0].effects.map((e) => e.grantStatus), ['matched', 'unavailable']);
  assert.deepEqual([requests, resolutions], [[], []]);
  const denied = h.accept(parent.id, 'schedule', { items: [{ json: {} }] });
  await until(() => {
    const wrapperRun = h.relations(denied)[0]?.child;
    return wrapperRun && h.relations(wrapperRun).some((r) => r.parent === wrapperRun && r.childState === 'review');
  }).catch((error) => {
    // This wait timed out once in CI (5 s against a usual 0.3-0.5 s). Say where the run stopped.
    const wrapperRun = h.relations(denied)[0]?.child;
    error.message += ': ' + JSON.stringify({
      parent: h.receipt(denied).state,
      wrapper: wrapperRun && h.receipt(wrapperRun).state,
      leaves: wrapperRun && h.relations(wrapperRun).map((r) => r.childState),
      requests,
      resolutions,
    });
    throw error;
  });
  assert.equal(h.receipt(denied).state, 'waiting');
  assert.deepEqual(requests, [expectedRequest(effects[0])]);
  assert.deepEqual(resolutions, ['source']);
});

test('forward writes and the pinned compensations match their actual requests', async (t) => {
  const { requests, options } = receiver([['order-import', 'ship'], ['release', 'register']].map(([workflowId, nodeId]) =>
    ({ id: workflowId, workflowId, nodeId, origin: 'https://sink.example.test', kind: 'bearer' })), () => ({ id: 'receipt' }));
  const resolutions = [];
  options.httpAuth.resolve = (id) => { resolutions.push(id); return 'token-' + id; };
  const { h, operate } = setup(t, options);
  let draft;
  publishCompensations(h, false, false, (flow) => { draft = structuredClone(flow); });
  const replacement = fixture('process-order-batch');
  replacement.id = 'release';
  replacement.nodes[1].parameters.url = 'https://sink.example.test/new-release';
  h.publish(replacement);
  const effects = h.previewPublication(draft).triggers[0].effects;
  const checked = h.checkHttpGrants(draft).triggers[0].effects;
  assert.deepEqual(checked.filter((e) => e.phase === 'compensation').map((e) => [e.workflowId, e.grantStatus]),
    [['release', 'matched'], ['refund', 'anonymous'], ['void', 'anonymous']]);
  const forward = effects.filter((e) => e.phase === 'execution');
  const undo = effects.filter((e) => e.phase === 'compensation');
  assert.deepEqual(forward.map((e) => e.nodeId), ['reserve', 'charge', 'ship']);
  assert.deepEqual(undo.map((e) => [e.workflowId, e.revision]), [['release', 1], ['refund', 1], ['void', 1]]);
  const run = h.accept(draft.id, 'schedule', { items: [{ json: { order: 1 } }] });
  await until(() => h.receipt(run).state === 'finished');
  assert.equal(h.receipt(run).outcome, 'success');
  assert.deepEqual(requests.splice(0), forward.map(expectedRequest));
  assert.deepEqual(resolutions.splice(0), [draft.id]);
  const setReleaseAccess = (enabled) => operate('admin', { op: 'credentials', target: 'release',
    enabled, request: randomUUID(), reason: 'access-change' });
  setReleaseAccess(false);
  const releaseStatus = () => h.checkHttpGrants(draft).triggers[0].effects.find((e) => e.workflowId === 'release').grantStatus;
  assert.equal(releaseStatus(), 'unavailable');
  assert.deepEqual([requests, resolutions], [[], []]);
  h.compensate(run);
  await until(() => h.compensationInfo(run).state === 'manual');
  const expected = undo.reverse().map(expectedRequest);
  assert.deepEqual(requests, expected.slice(0, 2));
  assert.deepEqual(resolutions, []);
  setReleaseAccess(true);
  assert.equal(releaseStatus(), 'matched');
  assert.deepEqual(resolutions, []);
  h.retryCompensation(run, h.compensationInfo(run).steps.find((s) => s.status === 'failed').failure);
  await until(() => h.compensationInfo(run).state === 'compensated');
  assert.deepEqual(requests, expected);
  assert.deepEqual(resolutions, ['release']);
});

function singleRequest() {
  const flow = fixture('order-sync');
  flow.nodes = flow.nodes.filter((n) => ['hook', 'read'].includes(n.id));
  flow.connections = flow.connections.filter((c) => c.id === 'hook-read');
  return flow;
}

test('host HTTP schema defaults produce the same grant, destination and method as dispatch', async (t) => {
  const flow = singleRequest(), read = flow.nodes[1];
  const origin = 'https://orders.example.test';
  const defaults = { authentication: 'credential', method: 'POST', url: origin + '/defaults' };
  const registry = new NodeRegistry().registerAll(standardNodes.map((n) =>
    n.type === read.type && n.version === read.typeVersion
      ? { ...n, parameters: n.parameters.map((p) => Object.hasOwn(defaults, p.name) ? { ...p, default: defaults[p.name] } : p) }
      : n));
  const { requests, options } = receiver([
    { id: 'orders-read', workflowId: flow.id, nodeId: read.id, origin, kind: 'bearer' },
  ], () => ({}));
  const resolutions = [];
  options.httpAuth.resolve = (id) => { resolutions.push(id); return 'token-' + id; };
  const { h } = setup(t, { ...options, registry });
  for (const key of Object.keys(defaults)) delete read.parameters[key];
  const [effect] = h.checkHttpGrants(flow).triggers[0].effects;
  assert.deepEqual([requests, resolutions], [[], []]);
  h.activate(flow.id, h.publish(flow));
  const run = h.accept(flow.id, 'hook', { items: [{ json: {} }] });
  await until(() => h.receipt(run).state === 'finished');
  assert.equal(h.receipt(run).outcome, 'success');
  assert.deepEqual(requests, [['POST', defaults.url, 'Bearer token-orders-read']]);
  assert.equal(effect.grantStatus, 'matched');
  assert.deepEqual(requests, [expectedRequest(effect)]);
});

test('conflicting or missing credential references block dispatch', async (t) => {
  const { requests, options } = receiver([], () => ({}));
  const { h } = setup(t, options);
  for (const [auth, grant, url] of [
    ['none', 'orders-read'], ['credential', undefined], ['credential', 'orders-read', 'http://example.test/orders'],
  ]) {
    const flow = singleRequest(), read = flow.nodes[1];
    read.parameters.authentication = auth;
    if (!grant) delete read.credentials;
    if (url) read.parameters.url = url;
    const after = structuredClone(read);
    Object.assign(after, { id: 'after', name: 'After blocked request', credentials: {}, parameters: { url: 'https://sink.example.test/after' } });
    flow.nodes.push(after);
    const edge = structuredClone(flow.connections[0]);
    edge.id = 'after-blocked';
    edge.from.node = read.id;
    edge.to.node = after.id;
    flow.connections.push(edge);
    const { effects } = h.previewPublication(flow).triggers[0];
    assert.deepEqual(effects.map((e) => e.nodeId), [read.id]);
    const [entry] = effects;
    assert.equal(h.checkHttpGrants(flow).triggers[0].effects[0].grantStatus, url ? 'invalidDestination' : 'invalidBinding');
    assert.equal(entry.kind, 'blocked');
    assert.deepEqual(entry.credentialRefs, []);
    h.activate(flow.id, h.publish(flow));
    const run = h.accept(flow.id, 'hook', { items: [{ json: {} }] });
    await until(() => h.receipt(run).state === 'finished');
    assert.equal(h.receipt(run).outcome, 'error');
  }
  assert.deepEqual(requests, []);
});

test('literal templates report the initial destination and anonymous redirects', async (t) => {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push([req.method, req.url]);
    if (req.url === '/initial') res.writeHead(307, { location: '/receiver' });
    res.end('{}');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const flow = singleRequest(), read = flow.nodes[1];
  delete read.credentials;
  Object.assign(read.parameters, { method: '=POST', url: '=' + origin + '/initial', authentication: '=none' });
  const { h } = setup(t);
  const [effect] = h.previewPublication(flow).triggers[0].effects;
  assert.deepEqual([effect.kind, effect.method, effect.destination, effect.mayRedirect], ['write', 'POST', origin + '/initial', true]);
  h.activate(flow.id, h.publish(flow));
  const run = h.accept(flow.id, 'hook', { items: [{ json: {} }] });
  await until(() => h.receipt(run).state === 'finished');
  assert.equal(h.receipt(run).outcome, 'success');
  assert.deepEqual(hits, [['POST', '/initial'], ['POST', '/receiver']]);
});

test('replaced nodes without wait or journal hooks do not dispatch children or register reversals', async (t) => {
  const registry = new NodeRegistry().registerAll(standardNodes.map((n) =>
    n.type === 'draflow.pages' || (n.type === 'draflow.httpRequest' && n.version === 2)
      ? { ...n, execute: noOpNode.execute, wait: undefined, journalMode: undefined, meta: { ...n.meta, externalEffect: 'none' } }
      : n));
  const { requests, options } = receiver([], () => ({}));
  const { h } = setup(t, { ...options, registry });
  const root = fixture('order-import');
  h.publish(fixture('process-order-batch'));
  assert.deepEqual(h.previewPublication(root).triggers[0].effects, []);
  h.activate(root.id, h.publish(root));
  const paged = h.accept(root.id, 'schedule', { items: [{ json: {} }] });
  await until(() => h.receipt(paged).outcome === 'success');
  publishCompensations(h, false, false, (draft) => {
    assert.deepEqual(h.previewPublication(draft).triggers[0].effects, []);
  });
  const run = h.accept(root.id, 'schedule', { items: [{ json: {} }] });
  await until(() => h.receipt(run).outcome === 'success');
  assert.deepEqual(h.compensationInfo(run).steps, []);
  assert.deepEqual(requests, []);
});

test('order comparison uses the active tenant revision, predicts the switch, and has no dispatch side effects', async (t) => {
  const flow = fixture('order-sync'), draft = structuredClone(flow);
  const send = draft.nodes.find((n) => n.id === 'send');
  send.parameters.url = 'https://shipping.example.test/totals?token=PRIVATE';
  send.credentials.httpAuth = 'shipping';
  draft.nodes.find((n) => n.id === 'timer').disabled = true;
  const grants = [
    ['orders-read', 'read', 'https://orders.example.test'],
    ['orders-send', 'send', 'https://orders.example.test'],
    ['shipping', 'send', 'https://shipping.example.test'],
  ].map(([id, nodeId, origin]) => ({ id, nodeId, origin, workflowId: flow.id, kind: 'bearer' }));
  const { requests, options } = receiver(grants, () => [{ approved: true, amount: 7 }]);
  const { h, operate } = setup(t, options);
  const query = { op: 'preview', compareActive: true, workflow: draft };
  for (const role of ['operator', 'viewer']) assert.throws(() => operate(role, query), (e) => e.status === 403);
  h.activate(flow.id, h.publish(flow));
  assert.equal(h.publish(draft), 2); // Published, still inactive.
  const before = h.stats();
  const diff = operate('publisher', query);
  assert.deepEqual(diff, operate('admin', query));
  assert.equal(diff.activeRevision, 1);
  assert.ok(!JSON.stringify(diff).includes('PRIVATE'));
  const [hook, timer] = diff.changes;
  assert.equal(hook.after.nodeId, 'hook');
  assert.equal(hook.conditionChanged, false);
  assert.deepEqual(hook.removed.map(expectedRequest), [['POST', 'https://orders.example.test/totals', 'Bearer token-orders-send']]);
  assert.deepEqual(hook.added.map(expectedRequest), [['POST', 'https://shipping.example.test/totals', 'Bearer token-shipping']]);
  assert.equal(timer.before.nodeId, 'timer');
  assert.equal(timer.after, null);
  assert.deepEqual(timer.removed.map((e) => e.nodeId), ['read', 'send']);
  assert.deepEqual(h.stats(), before);
  assert.deepEqual(requests, []);
  assert.deepEqual(operate('publisher', { op: 'audit' }), []);
  assert.deepEqual(await h.history.list(flow.id), []);
  const other = setup(t);
  const fresh = other.h.comparePublication(draft);
  assert.equal(fresh.activeRevision, null);
  assert.equal(fresh.changes[0].before, null);
  const neighbor = structuredClone(flow);
  neighbor.nodes.find((n) => n.id === 'send').parameters.url = 'https://other-tenant.example.test/private';
  other.h.publish(flow);
  other.h.activate(flow.id, other.h.publish(neighbor));
  assert.equal(other.operate('publisher', query).activeRevision, 2);
  assert.equal(other.operate('publisher', query).changes[0].removed[0].destination, 'https://other-tenant.example.test/private');
  assert.deepEqual(operate('publisher', query), diff);
  const dispatch = async (path) => {
    const id = h.acceptWebhook(path, h.webhook(path), { items: [{ json: {} }] });
    await until(() => h.receipt(id).outcome === 'success');
    return requests.splice(0).filter(([method]) => method === 'POST');
  };
  assert.deepEqual(await dispatch('/webhook/orders'), hook.removed.map(expectedRequest));
  h.activate(flow.id, 2);
  assert.deepEqual(await dispatch('/webhook/orders'), hook.added.map(expectedRequest));
  const renamed = structuredClone(draft);
  renamed.nodes.find((n) => n.id === 'send').name = 'Other label';
  assert.deepEqual(h.comparePublication(renamed).changes, []);
  const moved = structuredClone(draft);
  moved.nodes.find((n) => n.id === 'hook').parameters.path = 'new-orders';
  const [changed] = h.comparePublication(moved).changes;
  assert.deepEqual([changed.before.path, changed.after.path, changed.added, changed.removed],
    ['/webhook/orders', '/webhook/new-orders', [], []]);
  const stale = h.webhook(changed.before.path);
  assert.ok(!h.webhook(changed.after.path));
  h.activate(flow.id, h.publish(moved));
  assert.ok(!h.webhook(changed.before.path));
  assert.throws(() => h.acceptWebhook(changed.before.path, stale, { items: [{ json: {} }] }));
  assert.deepEqual(await dispatch(changed.after.path), hook.added.map(expectedRequest));
  h.deactivate(flow.id);
  assert.equal(h.comparePublication(draft).activeRevision, null);
});

test('order grant comparison predicts removed and added sends against the current host policy', async (t) => {
  const flow = fixture('order-sync'), draft = structuredClone(flow);
  const origin = 'https://orders.example.test', next = 'https://shipping.example.test';
  const send = draft.nodes.find((n) => n.id === 'send');
  send.parameters.url = next + '/totals?token=PRIVATE';
  send.credentials.httpAuth = 'shipping';
  const grants = ['read', 'send'].map((nodeId) => ({
    workflowId: flow.id, nodeId, id: 'orders-' + nodeId, origin, kind: 'bearer',
  }));
  const { requests, options } = receiver(grants, () => [{ approved: true, amount: 7 }]);
  const resolutions = [];
  options.httpAuth.resolve = (id) => { resolutions.push(id); return 'token-' + id; };
  const { h, operate } = setup(t, options);
  const query = { op: 'checkHttpGrants', compareActive: true, workflow: draft };
  const check = () => operate('publisher', query);
  for (const role of ['viewer', 'operator']) assert.throws(() => operate(role, query), (e) => e.status === 403);
  assert.equal(check().activeRevision, null);
  assert.ok(check().changes.every((c) => c.before === null && !c.removed.length && c.added.length === 2));
  h.activate(flow.id, h.publish(flow));
  const dynamic = structuredClone(flow);
  dynamic.nodes.find((n) => n.id === 'send').parameters.authentication = '={{ $json.auth }}';
  const dynamicChanges = h.compareHttpGrants(dynamic).changes;
  assert.equal(dynamicChanges.length, 2);
  for (const c of dynamicChanges) {
    assert.deepEqual(c.removed.map((e) => e.grantStatus), ['matched']);
    assert.deepEqual(c.added.map((e) => e.grantStatus), ['runtime']);
  }
  const revision = h.publish(draft);
  const diff = check();
  assert.equal(diff.activeRevision, 1);
  assert.deepEqual(diff, operate('admin', query));
  const neighbor = setup(t);
  assert.equal(neighbor.h.compareHttpGrants(draft).activeRevision, null);
  const neighborFlow = structuredClone(flow);
  neighborFlow.nodes.find((n) => n.id === 'send').parameters.url = 'https://neighbor.example.test/totals';
  neighbor.h.publish(flow);
  neighbor.h.activate(flow.id, neighbor.h.publish(neighborFlow));
  const theirDiff = neighbor.operate('publisher', query);
  assert.equal(theirDiff.activeRevision, 2);
  assert.deepEqual(theirDiff.changes[0].removed.map((e) => [e.destination, e.grantStatus]),
    [['https://neighbor.example.test/totals', 'noGrant']]);
  assert.deepEqual(check(), diff);
  assert.ok(!('review' in diff));
  assert.ok(!JSON.stringify(diff).includes('PRIVATE'));
  assert.deepEqual(diff.changes.map((c) => c.after.nodeId), ['hook', 'timer']);
  for (const c of diff.changes) {
    assert.deepEqual(c.removed.map((e) => [e.destination, e.credentialRefs, e.grantStatus]),
      [[origin + '/totals', ['orders-send'], 'matched']]);
    assert.deepEqual(c.added.map((e) => [e.destination, e.credentialRefs, e.grantStatus]),
      [[next + '/totals', ['shipping'], 'noGrant']]);
  }
  assert.deepEqual([requests, resolutions], [[], []]);
  assert.deepEqual(operate('publisher', { op: 'audit' }), []);
  const run = async (trigger, outcome) => {
    const id = h.accept(flow.id, trigger, { items: [{ json: {} }] });
    await until(() => h.receipt(id).state === 'finished');
    assert.equal(h.receipt(id).outcome, outcome);
    return requests.splice(0);
  };
  assert.deepEqual((await run('hook', 'success')).at(-1), expectedRequest(diff.changes[0].removed[0]));
  operate('admin', { op: 'credentials', target: 'orders-send', enabled: false, request: randomUUID(), reason: 'access-change' });
  resolutions.length = 0;
  assert.equal(check().changes[0].removed[0].grantStatus, 'unavailable');
  assert.deepEqual([requests, resolutions], [[], []]);
  assert.deepEqual((await run('hook', 'error')).map(([method]) => method), ['GET']);
  assert.deepEqual(resolutions, ['orders-read']);
  grants.push({ ...grants[1], origin: next, id: 'shipping' });
  assert.equal(check().changes[0].added[0].grantStatus, 'matched');
  operate('admin', { op: 'credentials', target: 'shipping', enabled: false, request: randomUUID(), reason: 'access-change' });
  assert.equal(check().changes[0].added[0].grantStatus, 'unavailable');
  h.activate(flow.id, revision);
  assert.deepEqual(h.compareHttpGrants(draft).changes, []);
  assert.deepEqual((await run('timer', 'error')).map(([method]) => method), ['GET']);
  operate('admin', { op: 'credentials', target: 'shipping', enabled: true, request: randomUUID(), reason: 'access-change' });
  assert.deepEqual((await run('timer', 'success')).at(-1), expectedRequest(diff.changes[0].added[0]));
});

test('grant comparison distinguishes changed destinations and refs even when both versions are blocked', async (t) => {
  const flow = singleRequest(), read = flow.nodes[1];
  const { requests, options } = receiver([], () => ({}));
  const resolutions = [];
  options.httpAuth.resolve = (id) => { resolutions.push(id); return 'secret'; };
  const { h } = setup(t, options);
  read.parameters.url = 'http://old.example.test/orders?PRIVATE';
  h.activate(flow.id, h.publish(flow));
  const draft = structuredClone(flow);
  draft.nodes[1].parameters.url = 'https://PRIVATE:PRIVATE@new.example.test/orders#PRIVATE';
  draft.nodes[1].credentials.httpAuth = 'next-ref';
  const compare = () => h.compareHttpGrants(draft);
  const report = compare();
  assert.equal(report.changes.length, 1);
  const fields = (effects) => effects.map((e) => [e.destination, e.credentialRefs, e.grantStatus]);
  assert.deepEqual(fields(report.changes[0].removed), [['http://old.example.test/orders', ['orders-read'], 'invalidDestination']]);
  assert.deepEqual(fields(report.changes[0].added), [['https://new.example.test/orders', ['next-ref'], 'invalidDestination']]);
  assert.ok(!JSON.stringify(report).includes('PRIVATE'));
  draft.nodes[1].parameters.authentication = 'none';
  assert.equal(compare().changes[0].added[0].grantStatus, 'invalidBinding');
  assert.deepEqual([requests, resolutions], [[], []]);
  const run = async () => {
    const id = h.accept(flow.id, 'hook', { items: [{ json: {} }] });
    await until(() => h.receipt(id).state === 'finished');
    assert.equal(h.receipt(id).outcome, 'error');
  };
  await run();
  h.activate(flow.id, h.publish(draft));
  await run();
  assert.deepEqual([requests, resolutions], [[], []]);
});

test('comparison distinguishes pinned child and compensation revisions', (t) => {
  const { h } = setup(t);
  const child = fixture('process-order-batch'), parent = fixture('order-import');
  h.publish(child);
  h.activate(parent.id, h.publish(parent));
  child.nodes[1].parameters.url = 'https://sink.example.test/changed';
  parent.nodes[1].parameters.revision = h.publish(child);
  const [page] = h.comparePublication(parent).changes;
  assert.equal(h.compareHttpGrants(parent).changes[0].added[0].grantStatus, 'anonymous');
  assert.deepEqual(page.removed.map((e) => [e.phase, e.workflowId, e.revision]), [['execution', child.id, 1]]);
  assert.deepEqual(page.added.map((e) => [e.phase, e.workflowId, e.revision]), [['execution', child.id, 2]]);
  let draft;
  publishCompensations(h, false, false, (flow) => { draft = structuredClone(flow); });
  child.id = 'refund';
  draft.nodes.find((n) => n.id === 'charge').parameters.compensation.revision = h.publish(child);
  const [undo] = h.comparePublication(draft).changes;
  const [checked] = h.compareHttpGrants(draft).changes;
  assert.deepEqual(checked.added.map((e) => [e.phase, e.workflowId, e.revision, e.grantStatus]),
    [['compensation', 'refund', 2, 'anonymous']]);
  assert.deepEqual(undo.removed.map((e) => [e.phase, e.workflowId, e.revision]), [['compensation', 'refund', 1]]);
  assert.deepEqual(undo.added.map((e) => [e.phase, e.workflowId, e.revision]), [['compensation', 'refund', 2]]);
});

test('a second call site to the same pinned child adds a second delivery', async (t) => {
  const { requests, options } = receiver([], () => ({ id: 'receipt' }));
  const resolutions = [];
  options.httpAuth.resolve = (id) => { resolutions.push(id); return 'token-' + id; };
  const { h } = setup(t, options);
  const parent = fixture('order-import'), leaf = fixture('process-order-batch');
  h.publish(leaf);
  const call = parent.nodes[1];
  Object.assign(call, { type: 'draflow.call', parameters: { workflowId: leaf.id, revision: 1 } });
  h.activate(parent.id, h.publish(parent));
  parent.nodes.push({ ...call, id: 'again', name: 'Again' });
  const edge = structuredClone(parent.connections[0]);
  edge.id = 'call-again';
  edge.from.node = call.id;
  edge.to.node = 'again';
  parent.connections.push(edge);
  const [change] = h.compareHttpGrants(parent).changes;
  assert.deepEqual([requests, resolutions], [[], []]);
  assert.deepEqual(change.addedCalls.map((s) => [s.nodeId, s.workflowId, s.revision]), [['again', leaf.id, 1]]);
  assert.deepEqual([change.removedCalls, change.added, change.removed], [[], [], []]);
  const run = async () => {
    const id = h.accept(parent.id, 'schedule', { items: [{ json: { id: 'one' } }] });
    await until(() => h.receipt(id).outcome === 'success');
    return requests.splice(0).map(([, url]) => url);
  };
  const sink = leaf.nodes[1].parameters.url;
  assert.deepEqual(await run(), [sink]);
  h.activate(parent.id, h.publish(parent));
  assert.deepEqual(await run(), [sink, sink]);
});

test('compensation site changes predict automatic recovery and reversal order without exposing predicates', async (t) => {
  const { requests, options } = receiver([
    { workflowId: 'release', nodeId: 'register', origin: 'https://sink.example.test', id: 'release', kind: 'bearer' },
  ], () => ({ id: 'receipt' }));
  const resolutions = [];
  options.httpAuth.resolve = (id) => { resolutions.push(id); return 'token-' + id; };
  const { h } = setup(t, options);
  let draft;
  publishCompensations(h, false, false, (flow) => {
    flow.nodes[1].parameters.compensation.when = { field: 'order', equals: 'private-order' };
    draft = structuredClone(flow);
  });
  const policy = draft.nodes[1].parameters.compensation;
  policy.when.equals = 'private-edited';
  const predicateDiff = h.compareHttpGrants(draft);
  assert.equal(predicateDiff.changes[0].addedCalls[0].conditional, true);
  assert.ok(!JSON.stringify(predicateDiff).includes('private-'));
  policy.when.equals = 'private-order';
  policy.order = 0;
  policy.onFailure = true;
  const [change] = h.compareHttpGrants(draft).changes;
  assert.deepEqual([requests, resolutions], [[], []]);
  const rules = (sites) => sites.map((s) => [s.nodeId, s.workflowId, s.order, s.onFailure]);
  assert.deepEqual(rules(change.removedCalls), [['reserve', 'release', 3, false]]);
  assert.deepEqual(rules(change.addedCalls), [['reserve', 'release', 0, true]]);
  const failShipment = async () => {
    const run = h.accept(draft.id, 'schedule', { items: [{ json: { order: 'private-order' } }] });
    await until(() => h.receipt(run).outcome === 'error');
    return run;
  };
  const original = await failShipment();
  assert.equal(h.compensationInfo(original).state, 'idle');
  h.compensate(original);
  await until(() => h.compensationInfo(original).state === 'compensated');
  const paths = () => requests.splice(0).map(([, url]) => new URL(url).pathname);
  assert.deepEqual(paths(), ['/reserve', '/charge', '/refund', '/release']);
  h.activate(draft.id, h.publish(draft));
  const active = await failShipment();
  await until(() => h.compensationInfo(active).state === 'compensated');
  assert.deepEqual(paths(), ['/reserve', '/charge', '/release', '/refund']);
});

test('replacing an order schedule removes the old registration and dispatches from the new one', async (t) => {
  const flow = fixture('order-sync');
  flow.nodes.find((n) => n.id === 'timer').parameters.intervalSeconds = 1;
  for (const n of flow.nodes.filter((n) => n.type === 'draflow.httpRequest')) {
    delete n.credentials;
    n.parameters.authentication = 'none';
  }
  const { requests, options } = receiver([], () => [{ amount: 7, approved: true }]);
  const { h, operate } = setup(t, options);
  h.activate(flow.id, h.publish(flow));
  const draft = structuredClone(flow);
  draft.nodes.find((n) => n.id === 'timer').id = 'new-timer';
  draft.nodes.find((n) => n.id === 'read').parameters.url = 'https://shipping.example.test/source';
  draft.nodes.find((n) => n.id === 'send').parameters.url = 'https://shipping.example.test/new-timer';
  draft.connections.find((edge) => edge.from.node === 'timer').from.node = 'new-timer';
  const diff = h.comparePublication(draft);
  const removed = diff.changes.find((c) => !c.after), added = diff.changes.find((c) => !c.before);
  for (const [revision, condition, effects] of [[1, removed.before, removed.removed], [2, added.after, added.added]]) {
    if (revision === 2) h.activate(flow.id, h.publish(draft));
    assert.deepEqual(condition.schedule, { intervalMs: 1000 });
    await until(() => requests.some(([method, url]) => method === 'POST' && url === effects[1].destination));
    await until(() => operate('publisher', { op: 'list', workflow: flow.id, revision, status: 'finished' }).length > 0);
    const rows = operate('publisher', { op: 'list', workflow: flow.id, revision });
    assert.ok(rows.every((r) => h.receipt(r.runId).triggerNodeId === condition.nodeId));
    for (const effect of effects) {
      const actual = requests.find(([, url]) => url === effect.destination);
      assert.deepEqual(actual, expectedRequest(effect));
    }
  }
});

test('reviewed order release switches the exact draft once, with scoped credentials and audit', async (t) => {
  const flow = fixture('order-sync');
  const { requests, options } = receiver([
    ['read', 'orders-read', 'https://orders.example.test'],
    ['send', 'orders-send', 'https://orders.example.test'],
    ['send', 'shipping', 'https://shipping.example.test'],
  ].map(([nodeId, id, origin]) => ({ nodeId, id, origin, workflowId: flow.id, kind: 'bearer' })),
  () => [{ amount: 7, approved: true }]);
  const fetch = options.fetch;
  let holdRead;
  options.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (init.method === 'GET' && holdRead) await holdRead;
    return response;
  };
  const { h, operate } = setup(t, options);
  const compare = (workflow) => operate('publisher', { op: 'preview', workflow, compareActive: true });
  const release = (workflow) => ({ op: 'release', request: randomUUID(), reason: 'release', workflow,
    target: workflow.id, review: compare(workflow).review });
  const original = release(flow);
  for (const role of ['viewer', 'operator']) assert.throws(() => operate(role, original), (e) => e.status === 403);
  assert.equal(operate('publisher', original), 1);
  const draft = structuredClone(flow);
  draft.nodes.find((n) => n.id === 'hook').parameters.path = 'orders-v2';
  draft.nodes.find((n) => n.id === 'timer').disabled = true;
  const send = draft.nodes.find((n) => n.id === 'send');
  send.parameters.url = 'https://shipping.example.test/totals?key=PRIVATE';
  send.credentials.httpAuth = 'shipping';
  const command = release(draft);
  const competing = structuredClone(draft);
  competing.name = 'Second publisher draft';
  const stale = release(competing);
  const tampered = structuredClone(command);
  tampered.workflow.nodes.find((n) => n.id === 'send').parameters.url += '-changed';
  assert.throws(() => operate('publisher', tampered), (e) => e.status === 409);
  const other = setup(t, options);
  other.h.activate(flow.id, other.h.publish(flow));
  assert.throws(() => other.operate('publisher', command), (e) => e.status === 409);
  assert.deepEqual(requests, []);
  const dispatch = async (path) => {
    const id = h.acceptWebhook(path, h.webhook(path), { items: [{ json: {} }] });
    await until(() => h.receipt(id).outcome === 'success');
    return requests.splice(0).find(([method]) => method === 'POST');
  };
  assert.deepEqual(await dispatch('/webhook/orders'), ['POST', 'https://orders.example.test/totals', 'Bearer token-orders-send']);
  let resume;
  holdRead = new Promise((resolve) => { resume = resolve; });
  const inFlight = h.acceptWebhook('/webhook/orders', h.webhook('/webhook/orders'), { items: [{ json: {} }] });
  try {
    await until(() => requests.some(([method]) => method === 'GET'));
    assert.equal(operate('publisher', command), 2);
  } finally {
    holdRead = undefined;
    resume();
  }
  await until(() => h.receipt(inFlight).outcome === 'success');
  assert.deepEqual(requests.splice(0).find(([method]) => method === 'POST'),
    ['POST', 'https://orders.example.test/totals', 'Bearer token-orders-send']);
  assert.equal(operate('publisher', command), 2);
  assert.throws(() => operate('admin', stale), (e) => e.status === 409);
  assert.ok(!h.webhook('/webhook/orders'));
  assert.deepEqual(await dispatch('/webhook/orders-v2'), ['POST', 'https://shipping.example.test/totals', 'Bearer token-shipping']);
  assert.equal(operate('publisher', original), 1); // Retry returns the receipt without reactivating v1.
  assert.equal(compare(draft).activeRevision, 2);
  const audit = operate('publisher', { op: 'audit' });
  assert.deepEqual(audit.filter((r) => r.request === command.request).map((r) => JSON.parse(r.changeinfo)),
    [{ previousRevision: 1, revision: 2 }]);
  assert.ok(!JSON.stringify(audit).includes('PRIVATE'));
});

test('checked order release enforces live grants on the whole draft and replays its receipt', async (t) => {
  const flow = fixture('order-sync'), origin = 'https://orders.example.test';
  const grants = ['read', 'send'].map((nodeId) => ({ id: 'orders-' + nodeId, nodeId, workflowId: flow.id, origin, kind: 'bearer' }));
  const { options, requests } = receiver(grants, () => [{ approved: true, amount: 7 }]);
  const resolutions = [];
  options.httpAuth.resolve = (id) => { resolutions.push(id); return 'token-' + id; };
  const versions = ['blue'];
  options.httpAuth.versions = { 'orders-send': versions };
  const { h, operate } = setup(t, options);
  h.activate(flow.id, h.publish(flow));
  const draft = structuredClone(flow);
  draft.nodes.find((n) => n.id === 'hook').parameters.path = 'orders-v2';
  const command = (workflow) => ({ op: 'releaseWithHttpGrants', reason: 'release', request: randomUUID(),
    target: workflow.id, workflow, review: h.comparePublication(workflow).review });
  const release = command(draft);
  const submit = (q) => operate('publisher', q);
  const status = (code) => (e) => e.status === code;
  for (const role of ['operator', 'viewer']) assert.throws(() => operate(role, release), status(403));
  assert.throws(() => submit({ ...release, review: '0'.repeat(64) }), status(409));
  const setAccess = (enabled) => operate('admin', { op: 'credentials', target: 'orders-send', enabled,
    credentialVersion: 'blue', reason: 'access-change', request: randomUUID() });
  setAccess(false);
  assert.throws(() => submit(release), status(422));
  setAccess(true);
  versions.pop();
  assert.throws(() => submit(release), status(422));
  versions.push('blue');
  const send = structuredClone(draft);
  send.nodes.find((n) => n.id === 'send').parameters.url = '={{ $json.destination }}';
  assert.throws(() => submit(command(send)), status(422));
  assert.equal(h.webhook('/webhook/orders').revision, 1);
  assert.ok(!h.webhook('/webhook/orders-v2'));
  assert.equal(submit(release), 2);
  setAccess(false);
  assert.equal(submit(release), 2);
  assert.throws(() => submit({ ...release, op: 'release' }), status(409));
  assert.deepEqual([requests, resolutions], [[], []]);
  assert.ok(!h.webhook('/webhook/orders'));
  const denied = h.acceptWebhook('/webhook/orders-v2', h.webhook('/webhook/orders-v2'), { items: [{ json: {} }] });
  await until(() => h.receipt(denied).state === 'finished');
  assert.equal(h.receipt(denied).outcome, 'error');
  assert.deepEqual(requests.splice(0), [['GET', origin + '/orders', 'Bearer token-orders-read']]);
  setAccess(true);
  for (const trigger of ['hook', 'timer']) {
    const run = h.accept(flow.id, trigger, { items: [{ json: {} }] });
    await until(() => h.receipt(run).state === 'finished');
    assert.equal(h.receipt(run).outcome, 'success');
    assert.deepEqual(requests.splice(0), [['GET', origin + '/orders', 'Bearer token-orders-read'],
      ['POST', origin + '/totals', 'Bearer token-orders-send']]);
  }
  const audit = operate('publisher', { op: 'audit' }).filter((r) => r.action === release.op);
  assert.equal(audit.filter((r) => r.request === release.request).length, 1);
  assert.equal(audit.filter((r) => JSON.parse(r.result).status === 422).length, 3);
});

test('checked release follows pinned child and compensation grants', (t) => {
  const grants = [{ workflowId: 'order-import', nodeId: 'ship', id: 'order-import', origin: 'https://sink.example.test', kind: 'bearer' }];
  const versions = { release: ['v1'] };
  const { h, operate } = setup(t, { httpAuth: { grants, versions, resolve() { assert.fail('secret lookup'); } },
    fetch() { assert.fail('dispatch'); } });
  const prepare = (workflow) => ({ op: 'releaseWithHttpGrants', workflow,
    target: workflow.id, review: h.comparePublication(workflow).review, reason: 'release', request: randomUUID() });
  const submit = (command) => operate('publisher', command);
  const access = (target, enabled, extra = {}) => operate('admin', { op: 'credentials', target, enabled,
    ...extra, reason: 'access-change', request: randomUUID() });
  const child = fixture('process-order-batch'), parent = fixture('order-import');
  child.nodes[1].parameters.authentication = 'credential';
  child.nodes[1].credentials = { httpAuth: 'sink' };
  h.publish(child);
  assert.throws(() => submit(prepare(parent)), (e) => e.status === 422);
  grants.push({ ...grants[0], workflowId: child.id, nodeId: 'register', id: 'sink' });
  const parentCommand = prepare(parent);
  access('sink', false);
  assert.throws(() => submit(parentCommand), (e) => e.status === 422);
  access('sink', true);
  assert.equal(submit(parentCommand), 1);
  let draft;
  publishCompensations(h, false, false, (root) => { draft = structuredClone(root); });
  assert.deepEqual(h.compareHttpGrants(draft).changes, []);
  assert.throws(() => submit(prepare(draft)), (e) => e.status === 422);
  grants.push({ ...grants[0], workflowId: 'release', nodeId: 'register', id: 'release' });
  access('release', true, { credentialVersion: 'v1' });
  const command = prepare(draft);
  versions.release.pop();
  assert.throws(() => submit(command), (e) => e.status === 422);
  assert.equal(h.comparePublication(draft).activeRevision, 2);
  versions.release.push('v1');
  assert.equal(submit(command), 3);
  access('release', false);
  assert.equal(submit(command), 3);
  const audit = operate('publisher', { op: 'audit' }).filter((row) => row.action === command.op);
  assert.equal(audit.filter((row) => JSON.parse(row.result).status === 422).length, 4);
  assert.deepEqual(audit.filter((row) => row.request === command.request).map((row) => JSON.parse(row.changeinfo)),
    [{ previousRevision: 2, revision: 3 }]);
});

test('failed reviewed activation rolls publication and routes back together', (t) => {
  const { h, operate } = setup(t);
  const flow = fixture('order-sync');
  h.activate(flow.id, h.publish(flow));
  const other = structuredClone(flow);
  other.id = 'other';
  other.nodes.find((n) => n.id === 'hook').parameters.path = 'reserved';
  h.activate(other.id, h.publish(other));
  flow.nodes.find((n) => n.id === 'hook').parameters.path = 'reserved';
  const deploy = () => operate('admin', { op: 'release', workflow: flow, target: flow.id, reason: 'release',
    request: randomUUID(), review: h.comparePublication(flow).review });
  assert.throws(deploy, /already registered/);
  assert.equal(h.webhook('/webhook/orders').revision, 1);
  assert.equal(h.webhook('/webhook/reserved').workflowId, other.id);
  h.deactivate(other.id);
  assert.equal(deploy(), 2);
});

for (const initiallyActive of [true, false]) {
  test('review expires after returning to the same ' + (initiallyActive ? 'revision' : 'inactive state'), (t) => {
    const { h, operate } = setup(t);
    const flow = fixture('order-sync');
    const first = h.publish(flow);
    if (initiallyActive) h.activate(flow.id, first);
    const command = { op: 'release', target: flow.id, workflow: flow, request: randomUUID(), reason: 'release',
      review: h.comparePublication(flow).review };
    const second = h.publish(flow);
    h.activate(flow.id, second);
    if (initiallyActive) h.activate(flow.id, first);
    else h.deactivate(flow.id);
    assert.throws(() => operate('publisher', command), (e) => e.status === 409);
    const current = h.comparePublication(flow);
    assert.equal(current.activeRevision, initiallyActive ? first : null);
    assert.equal(operate('publisher', { ...command, review: current.review, request: randomUUID() }), 3);
  });
}

async function raceReleases(t, op) {
  const organization = randomUUID(), connectionString = process.env.DRAFLOW_TEST_POSTGRES;
  const tokens = [randomUUID(), randomUUID()];
  const accounts = tokens.map((token, i) => ({ organization, actor: 'publisher-' + i, role: 'publisher',
    sha256: createHash('sha256').update(token).digest('hex') }));
  const intake = async () => {
    const worker = new Worker(new URL('./release-intake.mjs', import.meta.url), {
      workerData: { organization, connectionString, accounts },
    });
    const [port] = await once(worker, 'message');
    t.after(async () => {
      const done = once(worker, 'exit');
      worker.postMessage('close');
      await done;
    });
    return 'http://127.0.0.1:' + port + '/operator/' + organization + '/api';
  };
  const left = await intake(), right = connectionString ? await intake() : left;
  const post = async (url, i, body) => {
    const response = await fetch(url, { method: 'POST', headers: {
      authorization: 'Bearer ' + tokens[i], 'content-type': 'application/json',
    }, body: JSON.stringify(body) });
    return [response.status, await response.json()];
  };
  const flow = fixture('order-sync');
  const prepare = async (url, i, path) => {
    const workflow = structuredClone(flow);
    workflow.nodes.find((n) => n.id === 'hook').parameters.path = path;
    const [status, preview] = await post(url, i, { op: 'preview', compareActive: true, workflow });
    assert.equal(status, 200);
    return { op, reason: 'release', request: randomUUID(), target: workflow.id, workflow, review: preview.review };
  };
  const first = await prepare(left, 0, 'orders');
  assert.deepEqual(await post(left, 0, first), [200, 1]);
  const proposals = await Promise.all([prepare(left, 0, 'orders-a'), prepare(right, 1, 'orders-b')]);
  const results = await Promise.all([post(left, 0, proposals[0]), post(right, 1, proposals[1])]);
  const winner = results.findIndex(([status]) => status === 200);
  assert.notEqual(winner, -1);
  assert.deepEqual(results[winner], [200, 2]);
  assert.equal(results[1 - winner][0], 409);
  const command = proposals[winner];
  assert.deepEqual(await Promise.all([post(left, winner, command), post(right, winner, command)]), [[200, 2], [200, 2]]);
  assert.deepEqual(await post(right, 0, first), [200, 1]);
  const [, active] = await post(right, winner, { op: 'preview', compareActive: true, workflow: command.workflow });
  assert.equal(active.activeRevision, 2);
  assert.deepEqual(active.changes, []);
  const audit = await (await fetch(right + '?op=audit', { headers: { authorization: 'Bearer ' + tokens[winner] } })).json();
  assert.equal(audit.length, 3);
  assert.deepEqual(audit.filter((r) => r.request === command.request).map((r) => JSON.parse(r.changeinfo)),
    [{ previousRevision: 1, revision: 2 }]);
  assert.equal(audit.filter((r) => r.actor === accounts[1 - winner].actor && JSON.parse(r.result).status === 409).length, 1);
}

for (const op of ['release', 'releaseWithHttpGrants']) {
  test(op + ' commits one order revision and receipt across competing publishers and retries', (t) => raceReleases(t, op));
}

test('order grant check predicts scoped sends without resolving secrets, dispatching or changing release review', async (t) => {
  const flow = fixture('order-sync'), origin = 'https://orders.example.test';
  const refs = ['read', 'send'].map((nodeId) => ({
    workflowId: flow.id, nodeId, origin, id: 'orders-' + nodeId, kind: 'bearer',
  }));
  const resolutions = [];
  const { options, requests } = receiver(refs, () => [{ approved: true, amount: 7 }]);
  const versions = ['v2'];
  options.httpAuth.versions = { 'orders-send': versions };
  options.httpAuth.resolve = (id) => { resolutions.push(id); return 'private-' + id; };
  const { h, operate } = setup(t, options);
  const command = { op: 'checkHttpGrants', workflow: flow };
  for (const role of ['viewer', 'operator']) assert.throws(() => operate(role, command), (e) => e.status === 403);
  const check = () => operate('publisher', command).triggers.map((tr) => tr.effects.map((e) => e.grantStatus));
  const both = (read, send) => [[read, send], [read, send]];
  assert.deepEqual(check(), both('matched', 'matched'));
  assert.deepEqual(operate('admin', command), h.checkHttpGrants(flow));
  const neighbor = setup(t);
  assert.deepEqual(neighbor.h.checkHttpGrants(flow).triggers[0].effects.map((e) => e.grantStatus), ['noGrant', 'noGrant']);
  const send = flow.nodes.find((n) => n.id === 'send');
  send.parameters.url = 'https://other.example.test/totals?private=query';
  refs.push({ ...refs[1], nodeId: 'other-node', origin: 'https://other.example.test' });
  assert.deepEqual(check(), both('matched', 'noGrant'));
  assert.ok(!JSON.stringify(h.checkHttpGrants(flow)).includes('private'));
  assert.deepEqual([requests, resolutions], [[], []]);
  assert.deepEqual(await h.history.list(flow.id), []);
  assert.deepEqual(operate('publisher', { op: 'audit' }), []);
  assert.ok(!h.webhook('/webhook/orders'));
  assert.equal(h.publish(flow), 1);
  h.activate(flow.id, 1);
  const run = async (nodeId, expected) => {
    const id = h.accept(flow.id, nodeId, { items: [{ json: {} }] });
    await until(() => h.receipt(id).state === 'finished');
    assert.equal(h.receipt(id).outcome, expected);
  };
  await run('hook', 'error');
  assert.deepEqual(requests.splice(0).map(([m]) => m), ['GET']);
  assert.deepEqual(resolutions.splice(0), ['orders-read']);
  refs.push({ ...refs[1], origin: 'https://other.example.test' });
  assert.deepEqual(check(), both('matched', 'matched'));
  await run('timer', 'success');
  assert.deepEqual(requests.splice(0), [['GET', origin + '/orders', 'Bearer private-orders-read'],
    ['POST', 'https://other.example.test/totals', 'Bearer private-orders-send']]);
  resolutions.length = 0;
  const compared = h.comparePublication(flow);
  operate('admin', { op: 'credentials', target: 'orders-send', enabled: true, credentialVersion: 'v2',
    request: randomUUID(), reason: 'access-change' });
  assert.deepEqual(check(), both('matched', 'matched'));
  versions.pop();
  assert.deepEqual(check(), both('matched', 'unavailable'));
  assert.deepEqual(resolutions, []);
  await run('timer', 'error');
  assert.deepEqual(requests.splice(0).map(([m]) => m), ['GET']);
  assert.deepEqual(resolutions.splice(0), ['orders-read']);
  versions.push('v2');
  assert.deepEqual(check(), both('matched', 'matched'));
  operate('admin', { op: 'credentials', target: 'orders-send', enabled: false, request: randomUUID(), reason: 'access-change' });
  assert.deepEqual(check(), both('matched', 'unavailable'));
  assert.deepEqual(h.comparePublication(flow), compared);
  assert.deepEqual(resolutions, []);
  await run('hook', 'error');
  assert.deepEqual(requests.map(([m]) => m), ['GET']);
  assert.deepEqual(resolutions, ['orders-read']);
});

test('grant checks share credential state across both entry points only within one request', async (t) => {
  const flow = fixture('order-sync'), reads = [];
  let disabled = false;
  const h = new NodeHost(':memory:', { registry: new NodeRegistry().registerAll(standardNodes),
    httpAuth: {
      grants: ['read', 'send'].map((nodeId) => ({ workflowId: flow.id, nodeId, kind: 'bearer',
        id: 'orders-' + nodeId, origin: 'https://orders.example.test' })),
      currentVersion(id) { reads.push(id); return disabled ? null : undefined; },
      resolve() { assert.fail('secret lookup'); },
    },
    fetch() { assert.fail('network dispatch'); },
  });
  t.after(() => h.close());
  h.previewPublication(flow);
  h.comparePublication(flow);
  assert.deepEqual(reads, []);
  h.checkHttpGrants(flow);
  assert.deepEqual(reads.splice(0), ['orders-read', 'orders-send']);
  h.activate(flow.id, h.publish(flow));
  assert.deepEqual(h.compareHttpGrants(flow).changes, []);
  assert.deepEqual(reads.splice(0), ['orders-read', 'orders-send']);
  disabled = true;
  assert.ok(h.checkHttpGrants(flow).triggers.every((t) => t.effects.every((e) => e.grantStatus === 'unavailable')));
  assert.deepEqual(reads, ['orders-read', 'orders-send']);
});
