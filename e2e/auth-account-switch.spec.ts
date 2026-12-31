import { expect, test } from '@playwright/test';

const userA = { id: 'a', email: 'a@example.test', nickname: 'A', avatar: '' };
const userB = { id: 'b', email: 'b@example.test', nickname: 'B', avatar: '' };

test('다른 탭에서 계정을 바꾸면 이전 친구 목록을 없애고 새 계정 목록을 조회한다', async ({ context, page, baseURL }) => {
  await context.addInitScript(({ user }) => {
    if (!localStorage.getItem('piku-auth-session-v1')) {
      localStorage.setItem('piku-auth-session-v1', JSON.stringify({
        id: 'session-a', generation: 1, revision: 0, token: 'access-a',
      }));
      localStorage.setItem('am', 'access-a');
      localStorage.setItem('deviceId', 'device-test');
      localStorage.setItem('auth-storage', JSON.stringify({ state: { isLoggedIn: true, user }, version: 0 }));
    }
  }, { user: userA });
  const cors = {
    'access-control-allow-origin': new URL(baseURL ?? 'http://localhost:3000').origin,
    'access-control-allow-credentials': 'true',
    'access-control-expose-headers': 'Authorization',
    'access-control-allow-headers': '*',
  };
  const queried: string[] = [];
  let attempts = 0;
  let releaseLogin!: () => void;
  const heldLogin = new Promise<void>(resolve => { releaseLogin = resolve; });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return ['localhost', '127.0.0.1'].includes(url.hostname) ? route.continue() : route.abort();
  });
  await context.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (path === '/api/auth/login') {
      attempts++;
      if (attempts === 1) {
        await heldLogin;
        return route.fulfill({ status: 401, headers: cors, json: { message: '로그인 실패' } });
      }
      return route.fulfill({ status: 200, headers: { ...cors, Authorization: 'Bearer access-b' }, json: { user: userB } });
    }
    const isB = request.headers().authorization === 'Bearer access-b';
    if (path === '/api/relation' && request.method() === 'GET') {
      queried.push(isB ? 'b' : 'a');
      return route.fulfill({ status: 200, headers: cors, json: {
        content: [{ userId: isB ? 'friend-b' : 'friend-a', nickname: isB ? 'B 친구' : 'A 친구', avatar: null }],
        last: true, totalElements: 1,
      } });
    }
    return route.fulfill({ status: 200, headers: cors, json: path === '/api/auth/me'
      ? { user: isB ? userB : userA } : { content: [], last: true, totalElements: 0, items: [] } });
  });
  const second = await context.newPage();
  try {
    await page.goto('/friends');
    await expect(page.getByText('A 친구', { exact: true })).toBeVisible();
    await second.goto('/login', { waitUntil: 'domcontentloaded' });
    await second.waitForFunction(() => {
      const input = document.querySelector('#email');
      return input && Object.keys(input).some(key => key.startsWith('__reactProps$'));
    });
    await second.locator('#email').fill('b@example.test');
    await second.locator('#password').fill('test-password');
    await second.locator('button[type=submit]').click();
    await expect.poll(() => attempts).toBe(1);
    await expect(page).toHaveURL(/\/friends$/);
    await expect(page.getByText('A 친구', { exact: true })).toBeVisible();
    releaseLogin();
    await expect(second.locator('button[type=submit]')).toBeEnabled();
    await expect(page).toHaveURL(/\/friends$/);
    await expect(page.getByText('A 친구', { exact: true })).toBeVisible();
    await second.locator('button[type=submit]').click();
    await expect(page.getByText('B 친구', { exact: true })).toBeVisible();
    await expect(page.getByText('A 친구', { exact: true })).toHaveCount(0);
    expect(queried).toContain('a');
    expect(queried).toContain('b');
  } finally {
    releaseLogin();
    await second.close();
  }
});
