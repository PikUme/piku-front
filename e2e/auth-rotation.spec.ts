import { expect, test } from '@playwright/test';

const user = { id: 'rotation-user', email: 'rotation@example.test', nickname: '테스트', avatar: '/globe.svg' };

test('두 탭의 동시 401과 지연된 401은 같은 토큰 문자열이어도 한 번만 갱신한다', async ({ context, page }) => {
  await page.addInitScript(({ user }) => {
    if (!localStorage.getItem('piku-auth-session-v1')) {
      localStorage.setItem('piku-auth-session-v1', JSON.stringify({
        id: 'test-session', generation: 1, revision: 0, token: 'same-token',
      }));
      localStorage.setItem('am', 'same-token');
      localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user }, version: 0 }));
    }
  }, { user });
  let active = false;
  let rotations = 0;
  let delayed = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const cors = {
    'access-control-allow-origin': 'http://localhost:3000',
    'access-control-allow-credentials': 'true',
    'access-control-expose-headers': 'Authorization',
    'access-control-allow-headers': '*',
  };
  await context.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
    } else if (path === '/api/auth/reissue') {
      rotations++;
      await route.fulfill({ status: 200, headers: { ...cors, Authorization: 'Bearer same-token' }, json: {} });
    } else if (active && path.startsWith('/api/relation') && !rotations) {
      if (!delayed) {
        delayed = true;
        await held;
      }
      await route.fulfill({ status: 401, headers: cors, json: {} });
    } else {
      const body = path === '/api/auth/me' ? { user }
        : path.endsWith('/requests') ? { content: [], last: true, totalElements: 0 }
        : { items: [], content: [], nextCursor: null, hasNext: false, last: true };
      await route.fulfill({ status: 200, headers: cors, json: body });
    }
  });
  const second = await context.newPage();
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
    await expect(page).toHaveURL(/\/friends$/);
    await expect(second).toHaveURL(/\/friends$/);
    await expect.poll(() => page.evaluate(() =>
      JSON.parse(localStorage.getItem('piku-auth-session-v1') ?? '{}').revision,
    )).toBe(1);
    await page.waitForTimeout(500);
    expect(rotations).toBe(1);
    expect(delayed).toBe(true);
  } finally {
    release();
    await second.close();
  }
});
