import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Prood's integrated Automation Studio (Prood #54 retired the standalone editor, whose route
// now redirects here): a project manager tests a rule with zero writes, publishes it, sees the
// run in the execution history, decides it once while a second tab races the other decision,
// and stops the rule. Buttons are pressed with the keyboard.
test('project manager tests a reviewer rule, publishes, decides one run from two tabs and stops the rule in the integrated Studio', async ({
  page,
}) => {
  test.skip(!process.env.PROOD_EFFECTS_CHECKOUT, 'requires built Prood integration');
  const load = (file) => import(pathToFileURL(resolve(process.env.PROOD_EFFECTS_CHECKOUT, file)).href);
  const { createApp, createNodeAppListener, mountWebShellAssets, selectDatabaseClient } =
    await load('apps/server/dist/index.js');
  const { createSystemIdGenerator, createWorkUseCases } = await load('packages/application/dist/index.js');
  const dir = mkdtempSync(join(tmpdir(), 'prood-review-'));
  const db = selectDatabaseClient({ PROOD_SQLITE_PATH: join(dir, 'prood.sqlite') });
  let server;
  try {
    await db.migrate();
    const clock = { now: () => new Date() },
      ids = createSystemIdGenerator(),
      workspace = ids.next('wks'),
      user = ids.next('usr');
    const createdAt = clock.now().toISOString(),
      email = 'manager@example.test';
    await db.uow.run(async (r) => {
      await r.workspaces.create({ id: workspace, name: 'Ops', slug: 'ops', createdAt });
      await r.users.create({ id: user, email, displayName: 'Manager', createdAt });
      await r.users.linkAuthIdentity({
        userId: user,
        authProvider: 'better-auth',
        authSubject: 'session-user',
        createdAt,
      });
      await r.memberships.create({
        id: ids.next('mbr'),
        workspaceId: workspace,
        userId: user,
        role: 'admin',
        createdAt,
      });
    });
    const deps = { uow: db.uow, clock, idGenerator: ids };
    const {
      data: { project },
    } = await createWorkUseCases(deps).createProject(
      { userId: user, actorType: 'user', channel: 'web' },
      workspace,
      { name: 'Ops', kind: 'general', visibility: 'private' },
    );
    const work = createWorkUseCases(deps),
      actor = { userId: user, actorType: 'user', channel: 'web' };
    const {
      data: { task },
    } = await work.createTask(actor, project.id, { title: 'Review worksheet' });
    await work.updateTask(actor, task.id, { statusId: project.statuses[1].id });
    const app = createApp({
      ...deps,
      dbHealth: db,
      auth: {
        getSession: async () => ({
          sessionId: 'test',
          authSubject: 'session-user',
          authProvider: 'better-auth',
          email,
          name: 'Manager',
          emailVerified: true,
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        }),
      },
    });
    mountWebShellAssets(app);
    server = createServer(createNodeAppListener(app));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const scripts = [];
    page.on('request', (req) => {
      if (req.resourceType() === 'script') scripts.push(new URL(req.url()).pathname);
    });
    const studio = (tab) => tab.getByTestId('automation-studio');
    const history = (tab) => tab.getByRole('region', { name: 'Execution history' });
    const status = (tab) => tab.getByTestId('automation-status');
    const showHistory = async (tab) => {
      await tab.getByTestId('automation-history-toggle').press('Enter');
      await expect(history(tab)).toBeVisible();
    };

    // Both tabs stay off Prood's live event stream. A live update re-renders the history
    // panel: it would take the decision buttons away from the tab that has not decided yet,
    // or the focus from a button between focusing and pressing it. Each tab loads its own history.
    await page.context().route('**/api/v1/workspaces/*/events*', (route) => route.abort());

    // The standalone editor's route now opens the project's Automation view.
    await page.goto(origin + '/projects/' + project.id + '/automation');
    await expect(page).toHaveURL(new RegExp('[?&]project=' + project.id + '(&|$)'));
    await expect(page).toHaveURL(/[?&]view=automation(&|$)/);
    await expect(page.getByRole('tab', { name: 'Automation' })).toHaveAttribute('aria-selected', 'true');
    const ui = studio(page);
    await expect(ui.getByTestId('automation-btn-preview')).toBeEnabled();

    // When a task moves to In Progress, assign it to the manager, undoably.
    await ui.getByRole('textbox', { name: 'Rule name' }).fill('review');
    await expect(ui.getByRole('combobox', { name: 'When' })).toHaveValue('status.changed');
    await ui.getByRole('combobox', { name: 'To', exact: true }).press('i');
    await expect(ui.getByRole('combobox', { name: 'To', exact: true })).toHaveValue(project.statuses[1].id);
    await ui.getByRole('combobox', { name: 'Field' }).press('a');
    await expect(ui.getByRole('combobox', { name: 'Field' })).toHaveValue('assigneeId');
    await ui.getByTestId('automation-action-value').press('m');
    await expect(ui.getByTestId('automation-action-value')).toHaveValue(user);
    await expect(ui.getByRole('checkbox', { name: 'Allow conditional undo' })).toBeChecked();
    await expect(ui.getByTestId('automation-sample-task')).toHaveValue(task.id);

    // The test run writes nothing.
    const before = await db.uow.run((r) => r.outbox.listByWorkspace(workspace));
    await ui.getByTestId('automation-btn-preview').press('Enter');
    await expect(status(page)).toHaveText('Dry-run and pre-publish review ready.');
    const dryRun = ui.getByTestId('automation-dry-run-panel');
    await expect(dryRun).toContainText('Dry-run · 0 writes performed');
    await expect(dryRun.getByTestId('automation-dry-run-status')).toHaveAttribute('title', /^prepared /);
    expect(await db.uow.run((r) => r.outbox.listByWorkspace(workspace))).toEqual(before);
    expect(await db.kysely.selectFrom('automation_deliveries').selectAll().execute()).toHaveLength(0);

    await ui.getByTestId('automation-btn-publish').press('Enter');
    await expect(status(page)).toHaveText('Published review (revision 1).');
    await expect(ui.getByRole('button', { name: 'review (v1)' })).toBeVisible();

    // The task moves to In Progress again, and the rule runs.
    await work.updateTask(actor, task.id, { statusId: project.statuses[0].id });
    await work.updateTask(actor, task.id, { statusId: project.statuses[1].id });
    const { deliverNext } = await load('packages/application/dist/index.js');
    let delivery;
    expect(
      await deliverNext(deps, workspace, (d) => {
        delivery = d;
        return 'studio-run';
      }),
    ).toBe(true);
    expect(
      (await work.executeAutomation(workspace, delivery.event, 'review', 'studio-run', project.id, 1)).status,
    ).toBe('applied');

    // The run is in the history of the rule's events and of the task.
    await showHistory(page);
    const run = (tab) => history(tab).getByRole('listitem').filter({ hasText: 'review #1' });
    await expect(run(page)).not.toHaveCount(0);
    await history(page).getByRole('combobox', { name: 'Filter by task' }).selectOption(task.id);
    await expect(run(page).getByRole('button', { name: 'Keep' })).toBeVisible();

    // Two tabs that both show the run undecided decide it at once: one decision is recorded,
    // the other is refused.
    const second = await page.context().newPage();
    await second.goto(page.url());
    await showHistory(second);
    await history(second).getByRole('combobox', { name: 'Filter by task' }).selectOption(task.id);
    await expect(run(second).getByRole('button', { name: 'Undo' })).toBeVisible();
    const decisions = [page, second].map((tab) =>
      tab.waitForResponse((reply) => {
        const body = reply.request().postDataJSON();
        return body?.op === 'keep' || body?.op === 'undo';
      }),
    );
    await Promise.all([
      run(page).getByRole('button', { name: 'Keep' }).press('Enter'),
      run(second).getByRole('button', { name: 'Undo' }).press('Enter'),
    ]);
    expect((await Promise.all(decisions)).map((r) => r.status()).sort()).toEqual([200, 409]);
    const events = await db.uow.run((r) => r.outbox.listByWorkspace(workspace));
    expect(events.filter((e) => ['automation.keep', 'automation.undo'].includes(e.eventType))).toHaveLength(
      1,
    );
    await second.close();
    await page.getByTestId('automation-history-toggle').press('Enter');

    await ui.getByTestId('automation-btn-stop').press('Enter');
    await expect(status(page)).toHaveText('Stopped review (revision 2).');
    await expect(ui.getByRole('button', { name: 'review (v2 · Stopped)' })).toBeVisible();
    await expect(ui.getByTestId('automation-btn-stop')).toHaveCount(0);
    expect(scripts).not.toContain('/automation/studio.js');
  } finally {
    if (server)
      await new Promise((r) => {
        server.close(r);
        server.closeAllConnections();
      });
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
