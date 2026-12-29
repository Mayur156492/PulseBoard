import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

import { expect, test } from '@playwright/test';

const API_BASE = 'http://127.0.0.1:3100';

function findPowerShellExecutable(): string | null {
  const candidates = process.platform === 'win32' ? ['powershell.exe', 'pwsh'] : ['pwsh', 'powershell.exe'];
  for (const bin of candidates) {
    const check = spawnSync(bin, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
      stdio: 'ignore',
    });
    if (check.status === 0) {
      return bin;
    }
  }
  return null;
}

test('operator end-to-end workflow: services, live telemetry chart, dependencies, threshold incident, detail timeline, and recovery', async ({
  page,
  context,
  request,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  await page.goto('/');

  // 1. Verify API health, live WebSocket badge, single Register service CTA in empty workspace, and theme toggle
  await expect(page.getByTestId('health-state')).toContainText('API status: ok');
  await expect(page.getByTestId('stream-status')).toHaveText('Live');
  await expect(page.getByRole('button', { name: 'Register service' })).toHaveCount(1);

  const initialTheme = await page.locator('html').getAttribute('data-theme');
  const nextTheme = initialTheme === 'dark' ? 'light' : 'dark';
  await page.getByRole('button', { name: `Switch to ${nextTheme} theme` }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', nextTheme);
  // Verify primary control and keyboard focus remain visible in both themes at narrow width too
  await page.setViewportSize({ width: 390, height: 844 });
  const overviewTab = page.getByRole('button', { name: 'Overview', exact: true });
  await overviewTab.focus();
  await expect(overviewTab).toBeFocused();
  await expect(overviewTab).toHaveAttribute('aria-pressed', 'true');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: `Switch to ${initialTheme ?? 'dark'} theme` }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', initialTheme ?? 'dark');

  // 2. Register two services via the UI and verify zero duplicate rows/keys
  await page.getByRole('button', { name: 'Register service' }).click();
  await page.getByLabel('Service name').fill('postgres-db');
  await page.getByLabel('Description (optional)').fill('Primary relational store');
  await page.getByRole('button', { name: 'Create service' }).click();
  await expect(page.getByRole('heading', { name: 'postgres-db' })).toBeVisible();
  await expect(page.locator('.service-list-item')).toHaveCount(1);
  await expect(page.getByText('1 registered service')).toBeVisible();

  await page.getByRole('button', { name: 'Register service' }).click();
  await page.getByLabel('Service name').fill('payment-api');
  await page.getByLabel('Description (optional)').fill('Checkout API');
  await page.getByRole('button', { name: 'Create service' }).click();
  await expect(page.getByRole('heading', { name: 'payment-api' })).toBeVisible();
  await expect(page.locator('.service-list-item')).toHaveCount(2);
  await expect(page.getByText('2 registered services')).toBeVisible();
  expect(consoleErrors.filter((e) => e.includes('same key'))).toEqual([]);

  // Send a heartbeat from the UI and verify setup checklist advances to waiting for first measurement
  await expect(page.getByTestId('setup-progress')).toContainText('2. Send first heartbeat');
  await page.getByRole('button', { name: 'Send heartbeat' }).click();
  await expect(page.getByRole('status')).toContainText('Heartbeat recorded');
  await expect(page.getByTestId('setup-progress')).toContainText('✓ First heartbeat received');
  await expect(page.getByTestId('waiting-for-telemetry')).toBeVisible();

  // Resolve payment-api ID from API to post live measurements
  const listRes = await request.get(`${API_BASE}/services`);
  expect(listRes.ok()).toBe(true);
  const { services } = (await listRes.json()) as {
    services: Array<{ id: string; name: string }>;
  };
  const paymentApi = services.find((s) => s.name === 'payment-api');
  expect(paymentApi).toBeDefined();

  // 3. Configure a threshold rule via the UI (latency_ms > 200, minSamples = 1)
  await page.getByRole('button', { name: 'Add rule' }).click();
  await page.getByLabel('Metric', { exact: true }).fill('latency_ms');
  await page.getByLabel('Threshold').fill('200');
  await page.getByLabel('Min samples').fill('1');
  await page.getByRole('button', { name: 'Save rule' }).click();
  await expect(page.getByText('avg > 200')).toBeVisible();

  // 4. Ingest a breaching latency measurement -> live chart + rollup + incident open without manual refresh
  const spikeTime = Date.now();
  const spikeRes = await request.post(`${API_BASE}/services/${paymentApi!.id}/measurements`, {
    data: { metric: 'latency_ms', value: 350, timestamp: spikeTime },
  });
  expect(spikeRes.status()).toBe(201);

  // Record a deployment change marker via pipeline API right at the spike time and verify chart + reload persistence
  const markerRes = await request.post(`${API_BASE}/services/${paymentApi!.id}/markers`, {
    data: {
      kind: 'deployment',
      title: 'Release v2.4.0',
      version: 'v2.4.0',
      timestamp: spikeTime,
    },
  });
  expect(markerRes.status()).toBe(201);

  await expect(
    page.getByRole('img', { name: /Time-series chart for latency_ms/ }),
  ).toBeVisible();
  await expect(page.getByTestId('chart-rule-status')).toHaveText('Threshold incident open');
  await expect(page.getByTestId('chart-thresholds')).toContainText('Threshold: avg > 200 ms');
  await expect(page.getByRole('button', { name: /Show raw samples/ })).toBeVisible();
  await expect(page.getByTestId('recent-incidents-card')).toContainText(
    'payment-api — Metric threshold',
  );
  await expect(page.getByText('1 open', { exact: true })).toBeVisible();
  await expect(page.getByTestId('active-issues-panel')).toContainText('payment-api');
  await expect(page.getByTestId('active-issues-panel')).toContainText('latency_ms avg 350 > 200');

  // Verify active issues and focused narrow-screen list/detail navigation with focus restoration,
  // and confirm all nav destinations (including Notifications) are reachable at 390px
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  await expect(page.getByTestId('active-issues-panel')).toBeVisible();
  await expect(
    page.getByTestId('active-issues-panel').getByRole('button', { name: 'Investigate' }),
  ).toBeVisible();
  const backBtn = page.getByRole('button', { name: '← Back to services' });
  if (await backBtn.isVisible()) {
    await backBtn.click();
    await expect(page.getByRole('button', { name: 'payment-api', exact: true }).last()).toBeFocused();
    await page.getByRole('button', { name: 'payment-api', exact: true }).last().click();
    await expect(page.getByRole('button', { name: '← Back to services' })).toBeVisible();
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  // Reload to confirm the change marker survives reload and renders on the chart,
  // and active issues appear above the fold with direct Open incident action
  await page.reload();
  await expect(page.getByTestId('active-issues-panel')).toContainText('payment-api');
  await page.getByRole('button', { name: /payment-api/ }).first().click();
  await expect(page.getByTestId('chart-change-markers')).toContainText('Release v2.4.0');

  // 5. Map dependency payment-api -> postgres-db in Dependencies tab
  await page.getByRole('button', { name: 'Dependencies' }).click();
  await expect(page.getByRole('heading', { name: 'Service dependencies' })).toBeVisible();
  await page.getByLabel('Service', { exact: true }).selectOption({ label: 'payment-api' });
  await page.getByLabel('Depends on').selectOption({ label: 'postgres-db' });
  await page.getByRole('button', { name: 'Add dependency' }).click();
  await expect(
    page.getByRole('img', { name: 'Service dependency topology diagram' }),
  ).toBeVisible();

  // 6. Inspect incident detail & recovery timeline in Incidents tab
  await page.getByRole('button', { name: /Incidents/ }).click();
  await expect(page.getByRole('heading', { name: 'Incident history' })).toBeVisible();

  const incRes = await request.get(`${API_BASE}/incidents?status=open`);
  const { incidents } = (await incRes.json()) as { incidents: Array<{ id: string }> };
  expect(incidents.length).toBe(1);
  const incidentId = incidents[0]!.id;

  await page.getByRole('button', { name: incidentId }).click();
  await expect(page.getByRole('heading', { name: 'Incident detail' })).toBeVisible();
  await expect(page.getByTestId('incident-evidence-summary')).toContainText('latency_ms avg');
  await expect(page.getByLabel('Incident recovery timeline')).toContainText(
    'Deployment: Release v2.4.0 (v2.4.0)',
  );
  await expect(page.getByLabel('Incident recovery timeline')).toContainText(
    'Awaiting service recovery',
  );

  // 7. Send low-latency recovery measurements so window average drops below 200 -> incident resolves live
  for (let i = 0; i < 4; i += 1) {
    const recRes = await request.post(`${API_BASE}/services/${paymentApi!.id}/measurements`, {
      data: { metric: 'latency_ms', value: 20 },
    });
    expect(recRes.status()).toBe(201);
  }

  await expect(page.getByLabel('Incident recovery timeline')).toContainText(
    'Service recovered and incident resolved',
  );

  // 8. Jump from incident detail directly to the service's metrics section, verify focus, URL metric context, and chart recovery status
  await page.getByRole('button', { name: 'Inspect service metrics' }).click();
  await expect(page.getByRole('heading', { name: 'payment-api' })).toBeVisible();
  await expect(page.getByLabel('Service telemetry and charts')).toBeFocused();
  await expect(page).toHaveURL(/metric=latency_ms/);
  await expect(page.getByTestId('chart-rule-status')).toHaveText('Incident resolved');

  // 8b. Mute notifications for payment-api during maintenance and end mute early
  await page.getByRole('button', { name: 'Mute notifications' }).click();
  await page.getByLabel('Maintenance reason (optional)').fill('DB index rebuild');
  await page.getByRole('button', { name: 'Start mute' }).click();
  await expect(page.getByTestId('active-mute-banner')).toContainText('Notifications muted');
  await expect(page.getByTestId('active-mute-banner')).toContainText('DB index rebuild');
  await page.getByRole('button', { name: 'End mute early' }).click();
  await expect(page.getByTestId('active-mute-banner')).toHaveCount(0);

  // 9. Configure webhook notification destination: verify disallowed local URL is rejected and failed test delivery is visible
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Incident notifications' })).toBeVisible();
  await page.getByLabel('Webhook URL').fill('http://127.0.0.1:1/unreachable-webhook');
  await page.getByLabel('Enable incident webhook delivery').check();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('alert')).toContainText('https protocol');

  await page.getByLabel('Webhook URL').fill('https://unreachable.invalid/pulseboard');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Notification settings saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Send test notification' }).click();
  await expect(page.getByTestId('notification-deliveries-table')).toContainText('Failed');

  // 10. Shareable investigation URLs: fresh tab restore, Back/Forward, and invalid ID recovery
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`service=${paymentApi!.id}`));
  const shareUrl = page.url();

  const freshTab = await context.newPage();
  await freshTab.goto(shareUrl);
  await expect(freshTab.getByRole('heading', { name: 'payment-api' })).toBeVisible();
  await freshTab.close();

  // Browser Back returns to Notifications, Forward returns to Overview
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Incident notifications' })).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'payment-api' })).toBeVisible();

  // Invalid service ID shows clear recovery banner
  await page.goto('/?service=svc_nonexistent_1234567');
  await expect(page.getByTestId('invalid-link-banner')).toContainText('svc_nonexistent_1234567');
  await page.getByRole('button', { name: 'Return to overview' }).click();
  await expect(page.getByTestId('invalid-link-banner')).toHaveCount(0);

  // 11. Visual consistency & mobile overflow check with long service name and dense samples in both themes
  const longName = 'enterprise-checkout-payment-authorization-gateway-prod-us-east-1';
  const longSvcRes = await request.post(`${API_BASE}/services`, {
    data: { name: longName, description: 'High-throughput regional payment gateway' },
  });
  expect(longSvcRes.status()).toBe(201);
  const longSvc = (await longSvcRes.json()) as { id: string };
  await request.post(`${API_BASE}/services/${longSvc.id}/heartbeats`, { data: {} });
  const baseTs = Date.now() - 20_000;
  for (let i = 0; i < 12; i += 1) {
    await request.post(`${API_BASE}/services/${longSvc.id}/measurements`, {
      data: { metric: 'latency_ms', value: 80 + i * 15, timestamp: baseTs + i * 1_500 },
    });
  }

  await page.goto(`/?service=${longSvc.id}`);
  await expect(page.getByRole('heading', { name: longName })).toBeVisible();

  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    for (const theme of ['dark', 'light'] as const) {
      const currentTheme = await page.locator('html').getAttribute('data-theme');
      if (currentTheme !== theme) {
        await page.getByRole('button', { name: `Switch to ${theme} theme` }).click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      }
      const hasPageOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      expect(hasPageOverflow).toBe(false);
    }
  }

  // 12. Verify the displayed Shell measurement command executes and creates a measurement (portable across OSes)
  await page.setViewportSize({ width: 1280, height: 720 });
  const shSvc = (
    await (
      await request.post(`${API_BASE}/services`, { data: { name: 'sh-cmd-verify' } })
    ).json()
  ) as { id: string };
  await request.post(`${API_BASE}/services/${shSvc.id}/heartbeats`, { data: {} });
  await page.goto(`/?service=${shSvc.id}`);
  await expect(page.getByTestId('measurement-cmd-powershell')).toContainText('Invoke-RestMethod');
  const shCommand = (await page.getByTestId('measurement-cmd-shell').textContent())?.trim() ?? '';
  expect(shCommand).toContain('curl -X POST');
  const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const shellBin =
    process.platform === 'win32' && existsSync(gitBash) ? gitBash : 'sh';
  execFileSync(shellBin, ['-c', shCommand], { stdio: 'pipe' });
  const shMeasRes = await request.get(`${API_BASE}/services/${shSvc.id}/measurements`);
  const shMeas = (await shMeasRes.json()) as { measurements: Array<{ metric: string; value: number }> };
  expect(shMeas.measurements).toHaveLength(1);
  expect(shMeas.measurements[0]).toMatchObject({ metric: 'latency_ms', value: 120 });
});

test('PowerShell measurement setup command executes and creates a measurement when PowerShell is available', async ({
  page,
  request,
}) => {
  const psBin = findPowerShellExecutable();
  test.skip(psBin === null, 'Neither powershell.exe nor pwsh is available on this runner');

  const psSvc = (
    await (
      await request.post(`${API_BASE}/services`, { data: { name: 'ps-cmd-verify' } })
    ).json()
  ) as { id: string };
  await request.post(`${API_BASE}/services/${psSvc.id}/heartbeats`, { data: {} });
  await page.goto(`/?service=${psSvc.id}`);

  const psCommand = (await page.getByTestId('measurement-cmd-powershell').textContent())?.trim() ?? '';
  expect(psCommand).toContain('Invoke-RestMethod');
  execFileSync(psBin!, ['-NoProfile', '-Command', psCommand], { stdio: 'pipe' });

  const psMeasRes = await request.get(`${API_BASE}/services/${psSvc.id}/measurements`);
  const psMeas = (await psMeasRes.json()) as { measurements: Array<{ metric: string; value: number }> };
  expect(psMeas.measurements).toHaveLength(1);
  expect(psMeas.measurements[0]).toMatchObject({ metric: 'latency_ms', value: 120 });
});
