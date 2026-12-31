import { expect, test } from '@playwright/test';

const user = { id: 'rotation-user', email: 'rotation@example.test', nickname: '테스트', avatar: '/globe.svg' };

for (const mode of ['Web Locks', 'IndexedDB'] as const) {
test(`두 탭의 동시·지연 401은 ${mode}로 한 번만 갱신한다`, async ({ context, page, baseURL }) => {
  await context.addInitScript(({ user, mode }) => {
    if (mode === 'IndexedDB') Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    if (!localStorage.getItem('piku-auth-session-v1')) {
      localStorage.setItem('piku-auth-session-v1', JSON.stringify({
        id: 'test-session', generation: 1, revision: 0, token: 'same-token',
      }));
      localStorage.setItem('am', 'same-token');
      localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user }, version: 0 }));
    }
  }, { user, mode });
  let active = false;
  let rotations = 0;
  const attempts = [0, 0], unauthorized = [0, 0], successes = [0, 0];
  let bothArrived!: () => void;
  const both = new Promise<void>(resolve => { bothArrived = resolve; });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const second = await context.newPage();
  const cors = {
    'access-control-allow-origin': new URL(baseURL ?? 'http://localhost:3000').origin,
    'access-control-allow-credentials': 'true',
    'access-control-expose-headers': 'Authorization',
    'access-control-allow-headers': '*',
  };
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return ['localhost', '127.0.0.1'].includes(url.hostname) ? route.continue() : route.abort();
  });
  await context.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
    } else if (path === '/api/auth/reissue') {
      rotations++;
      await route.fulfill({ status: 200, headers: { ...cors, Authorization: 'Bearer same-token' }, json: {} });
    } else if (active && path === '/api/relation' && route.request().method() === 'GET') {
      const tab = route.request().frame().page() === page ? 0 : 1;
      attempts[tab]++;
      if (attempts[tab] === 1) {
        if (attempts[0] && attempts[1]) bothArrived();
        await both;
        if (tab === 1) await held;
        unauthorized[tab]++;
        await route.fulfill({ status: 401, headers: cors, json: {} });
      } else {
        successes[tab]++;
        await route.fulfill({ status: 200, headers: cors, json: { content: [], last: true, totalElements: 0 } });
      }
    } else {
      const body = path === '/api/auth/me' ? { user }
        : path.endsWith('/requests') ? { content: [], last: true, totalElements: 0 }
        : { items: [], content: [], nextCursor: null, hasNext: false, last: true };
      await route.fulfill({ status: 200, headers: cors, json: body });
    }
  });
  try {
    await page.goto('/feed');
    await second.goto('/feed');
    await expect(page.locator('a[href="/friends"]').first()).toBeVisible();
    await expect(second.locator('a[href="/friends"]').first()).toBeVisible();
    active = true;
    await Promise.all([
      page.locator('a[href="/friends"]').first().click(),
      second.locator('a[href="/friends"]').first().click(),
    ]);
    await expect.poll(() => rotations).toBe(1);
    release();
    await expect.poll(() => successes).toEqual([1, 1]);
    await expect(page).toHaveURL(/\/friends$/);
    await expect(second).toHaveURL(/\/friends$/);
    await expect.poll(() => page.evaluate(() =>
      JSON.parse(localStorage.getItem('piku-auth-session-v1') ?? '{}').revision,
    )).toBe(1);
    await page.waitForTimeout(500);
    expect(rotations).toBe(1);
    expect(unauthorized).toEqual([1, 1]);
    expect(attempts).toEqual([2, 2]);
  } finally {
    bothArrived();
    release();
    await second.close();
  }
});
}
