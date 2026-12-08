import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_MODULES, getVisibleModules, isOwnerOnlyView, roleLabel } from '../src/utils/navigation.ts';
import { INITIAL_CAPABILITY_REGISTRY } from '../src/config/capabilityRegistry.ts';

const source = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('All Apps exposes ordinary modules to Members and hides Owner-only modules', () => {
  const memberViews = getVisibleModules('member').map(item => item.view);
  const adminViews = getVisibleModules('admin').map(item => item.view);
  const ownerViews = getVisibleModules('owner').map(item => item.view);

  for (const view of ['home', 'chat', 'github', 'tasks', 'video', 'voice', 'publishing', 'aaksh', 'camera', 'videoCall']) {
    assert.ok(memberViews.includes(view as any), 'Member should see ' + view);
  }
  for (const view of ['autopilot', 'approvals', 'analytics', 'connections', 'agents', 'logs', 'monitor']) {
    assert.ok(!memberViews.includes(view as any), 'Member must not see ' + view);
    assert.ok(!adminViews.includes(view as any), 'Admin must not see ' + view);
    assert.ok(ownerViews.includes(view as any), 'Owner should see ' + view);
  }
  assert.equal(ownerViews.length, APP_MODULES.length);
});

test('role labels are explicit and owner-only route policy is stable', () => {
  assert.equal(roleLabel('owner'), 'Owner');
  assert.equal(roleLabel('admin'), 'Admin');
  assert.equal(roleLabel('member'), 'Customer / Member');
  for (const view of ['autopilot', 'approvals', 'analytics', 'connections', 'agents', 'logs', 'monitor'] as const) {
    assert.equal(isOwnerOnlyView(view), true);
  }
  assert.equal(isOwnerOnlyView('approvals'), true);\n  assert.equal(isOwnerOnlyView('tasks'), false);
});

test('Profile icon opens a dedicated Profile Dashboard and account details use authenticated session API', () => {
  const header = source('src/components/Header.tsx');
  const profile = source('src/components/ProfileDashboard.tsx');
  const app = source('src/App.tsx');
  assert.match(header, /onSelectView\('profile'\)/);
  assert.match(app, /activeView === 'profile'/);
  assert.match(profile, /fetch\('\/api\/auth\/me'/);
  assert.match(profile, /displayName/);
  assert.match(profile, /roleLabel\(user\.role\)/);
  assert.match(profile, /Account & Settings/);
});

test('Mobile Bottom Navigation includes an All Apps menu and every visible module navigates by its AppView', () => {
  const bottom = source('src/components/BottomNavigation.tsx');
  const menu = source('src/components/AllAppsMenu.tsx');
  const app = source('src/App.tsx');
  assert.match(bottom, /<AllAppsMenu/);
  assert.match(menu, /role="dialog"/);
  assert.match(menu, /onSelectView\(module\.view\)/);
  for (const module of APP_MODULES) {
    assert.ok(app.includes(`activeView === '${module.view}'`) ||
      app.includes(`'${module.view}'`) ||
      module.view === 'home' || module.view === 'chat' || module.view === 'profile',
      'App route must render ' + module.view);
  }
});

test('Owner-only task decisions are hidden from Admin and Member UI', () => {
  const tasks = source('src/components/DurableTaskQueuePanel.tsx');
  assert.match(tasks, /const canApprove = tenantRole === 'owner';/);
  assert.doesNotMatch(tasks, /tenantRole === 'owner' \|\| tenantRole === 'admin'/);
});

test('Owner-only modules and secret vault are not exposed in Member dashboard navigation', () => {
  const app = source('src/App.tsx');
  const header = source('src/components/Header.tsx');
  const home = source('src/components/HomeDashboard.tsx');
  const social = source('src/components/SocialDashboard.tsx');
  assert.match(app, /sessionRole !== 'owner' && isOwnerOnlyView\(activeView\)/);
  assert.match(header, /primaryNavigation\.filter\(item => !item\.ownerOnly \|\| userRole === 'owner'\)/);
  assert.match(home, /\{isOwner && <SecretManagerPanel \/>\}/);
  assert.match(home, /\{isOwner && \(/);
  assert.match(app, /onOpenConnections=\{sessionRole === 'owner' \?/);
  assert.match(social, /userRole === 'owner' && <button onClick=\{\(\) => onSelectView\('monitor'\)\}/);
});

test('Social shortcuts use unique stable keys and shared post links resolve tenant-scoped posts', () => {
  const social = source('src/components/SocialDashboard.tsx');
  const router = source('unifiedWorkspaces.ts');
  assert.match(social, /key=\{item\.id\}/);
  assert.match(social, /sharedPostId/);
  assert.match(social, /\/api\/aaksh\/social\/posts\//);
  assert.match(router, /socialRouter\.get\('\/posts\/:postId'/);
  assert.match(router, /WHERE p\.id = \$1 AND p\.tenant_id = \$2 AND p\.deleted_at IS NULL/);
});

test('capability registry defaults never claim live connection or verification without a runtime test', () => {
  const entries = [
    ...INITIAL_CAPABILITY_REGISTRY.googleApps,
    ...INITIAL_CAPABILITY_REGISTRY.mediaCapabilities,
    ...INITIAL_CAPABILITY_REGISTRY.appBuildingCapabilities
  ];
  for (const item of entries) {
    assert.notEqual(item.status, 'Connected', item.name + ' must not default to Connected');
    assert.notEqual(item.status, 'Working — verified', item.name + ' must not default to verified');
    assert.equal(item.lastTested, undefined, item.name + ' must not receive a fabricated test timestamp');
  }
});

test('AutoPilot status copy never treats approval alone as completed execution', () => {
  const autopilot = source('src/components/AutoPilotCenter.tsx');
  assert.match(autopilot, /Waiting for Approval/);
  assert.match(autopilot, /Approved/);
  assert.match(autopilot, /Queued/);
  assert.match(autopilot, /Running/);
  assert.match(autopilot, /Completed/);
  assert.match(autopilot, /Setup Required/);
  assert.doesNotMatch(autopilot, /Pipeline completed\./);
  assert.doesNotMatch(autopilot, /Workflow pipeline executed successfully/);
});
