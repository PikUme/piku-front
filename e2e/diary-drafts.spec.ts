import { chromium, expect, test, type Page } from '@playwright/test';

const user = {
  id: 'draft-browser-user',
  email: 'draft@example.test',
  nickname: '초안 테스트',
  avatar: '/globe.svg',
};

const prepareDraft = async (page: Page, suppressUnload = false) => {
  await page.clock.setFixedTime(new Date('2026-09-09T03:00:00Z'));
  await page.addInitScript(({ user, suppressUnload }) => {
    if (!sessionStorage.getItem('draft-test-initialized')) {
      localStorage.setItem('am', 'test-token');
      localStorage.setItem('auth-storage', JSON.stringify({
        state: { isLoggedIn: true, user }, version: 0,
      }));
      sessionStorage.setItem('draft-test-initialized', '1');
    }
    if (suppressUnload) {
      window.addEventListener('beforeunload', event => event.stopImmediatePropagation(), true);
    }
  }, { user, suppressUnload });
  const requests: string[] = [];
  await page.context().route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    const body = path === '/api/auth/me'
      ? { user }
      : path === '/api/diary/ai/generate'
        ? { remainingRequests: 0 }
        : path.endsWith('/monthly')
          ? []
          : { items: [], content: [], nextCursor: null, hasNext: false, last: true };
    await route.fulfill({ status: 200, json: body });
  });
  return requests;
};

const content = (page: Page) => page.getByPlaceholder('오늘의 하루를 기록해보세요...');
const closeForm = (page: Page) => page.getByTestId('diary-create-header').locator('button').first();
const privacy = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });

const selectPrivacy = async (page: Page, current: string, next: string) => {
  await privacy(page, current).click();
  await page.getByRole('button', { name: new RegExp(`^${next}`) }).click();
  await expect(privacy(page, next)).toBeVisible();
};

const addPhoto = async (page: Page) => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  );
  await page.locator('input[type=file]').setInputFiles({
    name: 'photo.png', mimeType: 'image/png', buffer: png,
  });
  await expect(page.getByAltText('selected photo')).toHaveCount(1);
};

const enterFromFeed = async (page: Page) => {
  await page.goto('/feed');
  await page.getByRole('link', { name: '오늘의 일기' }).first().click();
  await expect(page).toHaveURL(/\/diary\/new\/2026-09-09$/);
  await expect(content(page)).toBeEnabled();
};

const enterNewTab = async (page: Page) => {
  await page.evaluate(() => location.replace('http://localhost:3000/diary/new/2026-09-09'));
  await expect(page).toHaveURL(/\/diary\/new\/2026-09-09$/);
  expect(await page.evaluate(() => history.length)).toBe(1);
};

const expectConfirm = async (page: Page, action: () => Promise<unknown>, accept: boolean, photo = false) => {
  const dialogPromise = page.waitForEvent('dialog');
  const actionPromise = action();
  const dialog = await dialogPromise;
  expect(dialog.type()).toBe('confirm');
  expect(dialog.message()).toContain('일기 작성을 나갈까요?');
  if (photo) expect(dialog.message()).toContain('첨부한 사진은 다시 선택해야 해요.');
  if (accept) await dialog.accept();
  else await dialog.dismiss();
  await actionPromise;
};

test('마지막 입력과 공개 범위를 새로고침 직후 복원하고 사진은 복원하지 않는다', async ({ page }) => {
  const requests = await prepareDraft(page);
  await page.goto('/diary/new/2026-09-09');
  await expect(content(page)).toBeEnabled();
  expect(requests).toContain('/api/auth/me');
  expect(requests).toContain(`/api/diary/user/${user.id}/monthly`);
  await selectPrivacy(page, '전체 공개', '친구 공개');
  await addPhoto(page);
  await content(page).fill('첫 줄\n마지막 글자');
  const cancelDialog = page.waitForEvent('dialog');
  const cancelledReload = page.evaluate(() => location.reload()).catch(() => undefined);
  const cancelled = await cancelDialog;
  expect(cancelled.type()).toBe('beforeunload');
  await cancelled.dismiss();
  await cancelledReload;
  await expect(content(page)).toHaveValue('첫 줄\n마지막 글자');
  await expect(page.getByAltText('selected photo')).toHaveCount(1);
  await content(page).fill('첫 줄\n마지막 글자!');
  const dialogPromise = page.waitForEvent('dialog');
  const reloadPromise = page.reload().catch(() => undefined);
  const dialog = await dialogPromise;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.accept();
  await reloadPromise;
  await expect(content(page)).toHaveValue('첫 줄\n마지막 글자!');
  await expect(privacy(page, '친구 공개')).toBeVisible();
  await expect(page.getByAltText('selected photo')).toHaveCount(0);
  await expect(page.getByText(/사진.*다시 선택/)).toBeVisible();
  const alertPromise = page.waitForEvent('dialog');
  const submit = page.getByRole('button', { name: '완료', exact: true }).click();
  const alert = await alertPromise;
  expect(alert.type()).toBe('alert');
  expect(alert.message()).toContain('사진');
  await alert.accept();
  await submit;
  expect(requests.filter(path => path === '/api/diary')).toHaveLength(0);
});

for (const exit of ['뒤로가기', '닫기'] as const) {
  test(`SPA ${exit} 취소는 입력과 사진을 유지하고 확인 후 재진입하면 본문만 복원한다`, async ({ page }) => {
    await prepareDraft(page);
    await enterFromFeed(page);
    const url = page.url();
    await selectPrivacy(page, '전체 공개', '나만 보기');
    await addPhoto(page);
    await content(page).fill('취소와 확인의 마지막 글자');
    const action = exit === '닫기'
      ? () => closeForm(page).click()
      : () => page.evaluate(() => history.back());
    await expectConfirm(page, action, false, true);
    await expect(page).toHaveURL(url);
    await expect(content(page)).toHaveValue('취소와 확인의 마지막 글자');
    await expect(privacy(page, '나만 보기')).toBeVisible();
    await expect(page.getByAltText('selected photo')).toHaveCount(1);
    await expectConfirm(page, action, true, true);
    await expect(page).toHaveURL(/\/feed$/);
    await page.getByRole('link', { name: '오늘의 일기' }).first().click();
    await expect(content(page)).toHaveValue('취소와 확인의 마지막 글자');
    await expect(privacy(page, '나만 보기')).toBeVisible();
    await expect(page.getByAltText('selected photo')).toHaveCount(0);
  });
}

test('사진만 있어도 닫기 확인을 요청하고 재진입 때 사진을 복원하지 않는다', async ({ page }) => {
  await prepareDraft(page);
  await enterFromFeed(page);
  await addPhoto(page);
  await expectConfirm(page, () => closeForm(page).click(), false, true);
  await expect(page.getByAltText('selected photo')).toHaveCount(1);
  await expectConfirm(page, () => closeForm(page).click(), true, true);
  await expect(page).toHaveURL(/\/feed$/);
  await page.getByRole('link', { name: '오늘의 일기' }).first().click();
  await expect(content(page)).toHaveValue('');
  await expect(page.getByAltText('selected photo')).toHaveCount(0);
});

test('beforeunload 경고가 생략되어도 마지막 입력은 새로고침 후 복원한다', async ({ page }) => {
  await prepareDraft(page, true);
  await page.goto('/diary/new/2026-09-09');
  await expect(content(page)).toBeEnabled();
  await content(page).fill('경고 없이 복원할 마지막 글자');
  await page.reload();
  await expect(content(page)).toHaveValue('경고 없이 복원할 마지막 글자');
});

test('빈 본문으로 지우면 저장된 초안을 제거하고 빈 화면은 확인 없이 닫는다', async ({ page }) => {
  await prepareDraft(page);
  await enterFromFeed(page);
  await content(page).fill('지울 초안');
  await content(page).fill('');
  await closeForm(page).click();
  await expect(page).toHaveURL(/\/feed$/);
  await page.getByRole('link', { name: '오늘의 일기' }).first().click();
  await expect(content(page)).toHaveValue('');
});

const draftKey = (date: string) => `pikume:diary-draft:v1:${user.id}:${date}`;
const getDraft = (page: Page, date: string) =>
  page.evaluate(key => localStorage.getItem(key), draftKey(date));

const seedOtherDraft = (page: Page, date = '2026-09-08') => page.evaluate(key => {
  localStorage.setItem(key, JSON.stringify({
    version: 1, content: '다른 날짜 초안', status: 'PRIVATE', updatedAt: Date.now(),
  }));
}, draftKey(date));

for (const entry of ['피드에서 진입', '새 탭 직접 진입', '날짜 변경 후 피드에서 진입'] as const) {
  test(`${entry} 등록 성공 후 뒤로가면 작성된 빈 화면에서 X로 복귀한다`, async ({ page }) => {
    await prepareDraft(page);
    let submitted = false;
    const submittedDate = entry === '날짜 변경 후 피드에서 진입' ? '2026-09-08' : '2026-09-09';
    const dialogs: string[] = [];
    page.on('dialog', async dialog => { dialogs.push(dialog.type()); await dialog.accept(); });
    await page.route(`**/api/diary/user/${user.id}/monthly?*`, route => route.fulfill({
      json: submitted ? [{ date: submittedDate, status: 'ANONYMOUS' }] : [],
    }));
    const submissions: string[] = [];
    await page.route('**/api/diary', async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      submissions.push(route.request().postData() ?? '');
      submitted = true;
      await route.fulfill({ status: 201, json: { diaryId: 1 } });
    });
    if (entry !== '새 탭 직접 진입') {
      await enterFromFeed(page);
    } else {
      // The fixture starts in a new tab with no previous app destination.
      await expect(page).toHaveURL('about:blank');
      expect(await page.evaluate(() => window.opener === null)).toBe(true);
      await enterNewTab(page);
      await expect(content(page)).toBeEnabled();
    }
    const otherDate = entry === '날짜 변경 후 피드에서 진입' ? '2026-09-07' : '2026-09-08';
    await seedOtherDraft(page, otherDate);
    await selectPrivacy(page, '전체 공개', '익명');
    await addPhoto(page);
    await content(page).fill('등록할 일기');
    if (entry === '날짜 변경 후 피드에서 진입') {
      await page.locator('button[aria-haspopup=dialog]').click();
      await page.getByTestId('date-cell-2026-09-08').click();
      await expect(page).toHaveURL(/\/diary\/new\/2026-09-08$/);
    }
    await page.getByRole('button', { name: '완료', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    expect(submissions).toHaveLength(1);
    expect(submissions[0]).toContain('등록할 일기');
    expect(submissions[0]).toContain('ANONYMOUS');
    expect(submissions[0]).toContain(submittedDate);
    expect(await getDraft(page, '2026-09-09')).toBeNull();
    expect(await getDraft(page, submittedDate)).toBeNull();
    expect(await getDraft(page, otherDate)).toContain('다른 날짜 초안');
    await page.goBack();
    await expect(page).toHaveURL(`http://localhost:3000/diary/new/${submittedDate}`);
    if (entry === '날짜 변경 후 피드에서 진입') {
      await expect(page.getByRole('button', { name: /2026년 9월 8일/ })).toBeVisible();
    }
    await expect(page.getByText(/이미 작성/).first()).toBeVisible();
    await expect(content(page)).toHaveValue('');
    await expect(page.getByAltText('selected photo')).toHaveCount(0);
    await page.goForward();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId('home-calendar-slide').first()).toBeVisible();
    await expect(content(page)).toHaveCount(0);
    expect(submissions).toHaveLength(1);
    expect(await getDraft(page, submittedDate)).toBeNull();
    await page.goBack();
    await expect(page).toHaveURL(`http://localhost:3000/diary/new/${submittedDate}`);
    await expect(page.getByText(/이미 작성/).first()).toBeVisible();
    await closeForm(page).click();
    await expect(page).toHaveURL(entry === '새 탭 직접 진입' ? /\/$/ : /\/feed$/);
    expect(dialogs).toEqual([]);
    expect(submissions).toHaveLength(1);
  });
}

for (const changeDate of [false, true]) {
  for (const exit of ['뒤로가기', '닫기'] as const) {
    test(`미등록 작성에서 ${changeDate ? '날짜 변경 후 ' : ''}${exit}하고 앞으로가면 초안을 복원한다`, async ({ page }) => {
      await prepareDraft(page);
      let submissions = 0;
      page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/diary') submissions++;
      });
      await enterFromFeed(page);
      await content(page).fill('앞으로가기에서 복원할 내용');
      await selectPrivacy(page, '전체 공개', '나만 보기');
      if (changeDate) {
        await page.locator('button[aria-haspopup=dialog]').click();
        await page.getByTestId('date-cell-2026-09-08').click();
        await expect(page).toHaveURL(/\/diary\/new\/2026-09-08$/);
      }
      const formUrl = page.url();
      const date = changeDate ? '2026-09-08' : '2026-09-09';
      await expectConfirm(page, exit === '닫기' ? () => closeForm(page).click() : () => page.evaluate(() => history.back()), true);
      await expect(page).toHaveURL(/\/feed$/);
      await page.goForward();
      await expect(page).toHaveURL(formUrl);
      await expect(content(page)).toHaveValue('앞으로가기에서 복원할 내용');
      await expect(privacy(page, '나만 보기')).toBeVisible();
      await expectConfirm(page, () => page.evaluate(() => history.back()), false);
      await expect(page).toHaveURL(formUrl);
      await expect(content(page)).toHaveValue('앞으로가기에서 복원할 내용');
      await expectConfirm(page, () => page.evaluate(() => history.back()), true);
      await expect(page).toHaveURL(/\/feed$/);
      expect(await getDraft(page, date)).toContain('앞으로가기에서 복원할 내용');
      expect(submissions).toBe(0);
    });
  }
}

for (const exit of ['뒤로가기', '닫기'] as const) {
  test(`직접 진입 후 ${exit}하고 앞으로가면 선택 날짜의 초안과 이탈 경고를 복원한다`, async ({ page }) => {
    await prepareDraft(page);
    await enterNewTab(page);
    await expect(content(page)).toBeEnabled();
    await selectPrivacy(page, '전체 공개', '나만 보기');
    await page.locator('button[aria-haspopup=dialog]').click();
    await page.getByTestId('date-cell-2026-09-08').click();
    await expect(page).toHaveURL(/\/diary\/new\/2026-09-08$/);
    const formUrl = page.url();
    await content(page).fill('직접 진입 초안');
    await expectConfirm(page, exit === '닫기' ? () => closeForm(page).click() : () => page.evaluate(() => history.back()), true);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId('home-calendar-slide').first()).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(formUrl);
    await expect(content(page)).toHaveValue('직접 진입 초안');
    await expect(privacy(page, '나만 보기')).toBeVisible();
    await addPhoto(page);
    await expectConfirm(page, () => page.evaluate(() => history.back()), false, true);
    await expect(page).toHaveURL(formUrl);
    await expect(content(page)).toHaveValue('직접 진입 초안');
    await expectConfirm(page, () => page.evaluate(() => history.back()), true, true);
    await expect(page).toHaveURL(/\/$/);
    await expect.poll(() => getDraft(page, '2026-09-08')).toContain('직접 진입 초안');
  });
}

for (const kind of ['본문', '사진'] as const) {
  for (const withoutNavigation of [false, true]) {
    test(`모달 없이 직접 진입해 ${kind}만 작성한 뒤 X와 앞으로가기로 복원한다${withoutNavigation ? ' (Navigation API 없음)' : ''}`, async ({ page }) => {
      if (withoutNavigation) {
        await page.addInitScript(() => {
          Object.defineProperty(window, 'navigation', { value: undefined, configurable: true });
        });
      }
      await prepareDraft(page);
      await enterNewTab(page);
      if (withoutNavigation) {
        expect(await page.evaluate(() => Reflect.get(window, 'navigation'))).toBeUndefined();
      }
      await expect(content(page)).toBeEnabled();
      if (kind === '본문') await content(page).fill('직접 작성한 본문');
      else await addPhoto(page);
      const formUrl = page.url();
      await expectConfirm(page, () => closeForm(page).click(), true, kind === '사진');
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByTestId('home-calendar-slide').first()).toBeVisible();
      await page.goForward();
      await expect(page).toHaveURL(formUrl);
      await expect(content(page)).toHaveValue(kind === '본문' ? '직접 작성한 본문' : '');
      await expect(page.getByAltText('selected photo')).toHaveCount(0);
      if (kind === '사진') {
        // No warning is needed for the restored empty form.
        await page.goBack();
        await expect(page).toHaveURL(/\/$/);
        await page.goForward();
        await expect(page).toHaveURL(formUrl);
        await addPhoto(page);
      }
      await expectConfirm(page, () => page.evaluate(() => history.back()), false, kind === '사진');
      await expect(page).toHaveURL(formUrl);
      await expectConfirm(page, () => page.evaluate(() => history.back()), true, kind === '사진');
      await expect(page).toHaveURL(/\/$/);
    });
  }
}

for (const exit of ['뒤로가기', '닫기'] as const) {
  test(`외부 문서에서 referrer 없이 진입한 뒤 ${exit}하면 원래 문서로 복귀한다`, async ({ page }) => {
    await prepareDraft(page);
    const external = 'http://127.0.0.1:3000/entry';
    await page.route(external, route => route.fulfill({
      contentType: 'text/html; charset=utf-8',
      headers: { 'Referrer-Policy': 'no-referrer' },
      body: '<a href="http://localhost:3000/diary/new/2026-09-09" rel="noreferrer">일기 작성</a>',
    }));
    await page.goto(external);
    await page.getByRole('link', { name: '일기 작성' }).click();
    await expect(page).toHaveURL(/\/diary\/new\/2026-09-09$/);
    await expect(content(page)).toBeEnabled();
    expect(await page.evaluate(() => document.referrer)).toBe('');
    expect(await page.evaluate(() => history.length)).toBeGreaterThan(1);
    await content(page).click();
    await content(page).fill('외부 문서에서 작성한 내용');
    if (exit === '닫기') {
      await expectConfirm(page, () => closeForm(page).click(), true);
    } else {
      const cancelDialog = page.waitForEvent('dialog');
      const cancelBack = page.evaluate(() => history.back()).catch(() => undefined);
      const canceled = await cancelDialog;
      expect(canceled.type()).toBe('beforeunload');
      await canceled.dismiss();
      await cancelBack;
      await expect(content(page)).toHaveValue('외부 문서에서 작성한 내용');
      const confirmDialog = page.waitForEvent('dialog');
      const confirmBack = page.evaluate(() => history.back()).catch(() => undefined);
      const confirmed = await confirmDialog;
      expect(confirmed.type()).toBe('beforeunload');
      await confirmed.accept();
      await confirmBack;
    }
    await expect(page).toHaveURL(external);
    await expect(page.getByRole('link', { name: '일기 작성' })).toBeVisible();
  });
}

for (const status of [409, 500, '응답 유실'] as const) {
  test(`등록 ${status} 응답에 따라 해당 초안을 정리하거나 보존한다`, async ({ page }) => {
    await prepareDraft(page);
    let submissions = 0;
    await page.route('**/api/diary', async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      submissions++;
      if (status === '응답 유실') return route.abort('failed');
      await route.fulfill({
        status,
        contentType: 'application/problem+json',
        json: {
          type: status === 409 ? 'https://api.pikume.com/problems/diary/conflict' : 'about:blank',
          status, title: 'Error', detail: '요청을 처리하지 못했습니다.', instance: '/api/diary',
        },
      });
    });
    const dialogs: string[] = [];
    page.on('dialog', async dialog => {
      dialogs.push(dialog.type());
      await dialog.accept();
    });
    await page.goto('/diary/new/2026-09-09');
    await expect(content(page)).toBeEnabled();
    await seedOtherDraft(page);
    await addPhoto(page);
    await content(page).fill('실패해도 보존할 일기');
    await page.getByRole('button', { name: '완료', exact: true }).click();
    await expect.poll(() => submissions).toBe(1);
    if (status === 409) {
      await expect.poll(() => getDraft(page, '2026-09-09')).toBeNull();
    } else {
      await expect.poll(() => dialogs.length).toBeGreaterThan(0);
      expect(await getDraft(page, '2026-09-09')).toContain('실패해도 보존할 일기');
    }
    expect(await getDraft(page, '2026-09-08')).toContain('다른 날짜 초안');
    await expect(page).toHaveURL(/\/diary\/new\/2026-09-09$/);
    expect(submissions).toBe(1);
  });
}

test('이미 작성한 날짜에 직접 들어오면 해당 날짜 초안만 정리한다', async ({ page }) => {
  await prepareDraft(page);
  await page.goto('/feed');
  await seedOtherDraft(page);
  await page.evaluate(key => localStorage.setItem(key, JSON.stringify({
    version: 1, content: '이미 작성된 날짜의 초안', status: 'FRIENDS', updatedAt: Date.now(),
  })), draftKey('2026-09-09'));
  await page.route(`**/api/diary/user/${user.id}/monthly?*`, route => route.fulfill({
    json: [{ date: '2026-09-09', status: 'PRIVATE' }],
  }));
  await page.goto('/diary/new/2026-09-09');
  await expect.poll(() => getDraft(page, '2026-09-09')).toBeNull();
  expect(await getDraft(page, '2026-09-08')).toContain('다른 날짜 초안');
  await expect(page.getByText(/이미 작성/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: '완료', exact: true })).toBeDisabled();
});

test('이미 작성한 날짜에서 다른 날짜를 선택하면 새 일기를 작성할 수 있다', async ({ page }) => {
  await prepareDraft(page);
  await page.route(`**/api/diary/user/${user.id}/monthly?*`, route => route.fulfill({
    json: [{ date: '2026-09-09', status: 'PRIVATE' }],
  }));
  await page.goto('/diary/new/2026-09-09');
  await expect(page.getByText(/이미 작성/).first()).toBeVisible();
  await page.locator('button[aria-haspopup=dialog]').click();
  await page.getByTestId('date-cell-2026-09-08').click();
  await expect(page).toHaveURL(/\/diary\/new\/2026-09-08$/);
  await expect(content(page)).toBeEnabled();
  await content(page).fill('다른 날짜에 작성');
  await expect.poll(() => getDraft(page, '2026-09-08')).toContain('다른 날짜에 작성');
  expect(await getDraft(page, '2026-09-09')).toBeNull();
});

test('다른 탭에서 등록한 뒤 복귀하면 현재 입력을 보존하고 재등록을 막는다', async ({ page, context }) => {
  await prepareDraft(page);
  let submitted = false;
  let submissions = 0;
  await context.route(`**/api/diary/user/${user.id}/monthly?*`, route => route.fulfill({
    json: submitted ? [{ date: '2026-09-09', status: 'PRIVATE' }] : [],
  }));
  await context.route('**/api/diary', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    submissions++;
    submitted = true;
    await route.fulfill({ status: 201, json: { diaryId: 1 } });
  });
  // Page routes take precedence over context routes, so install the same monthly
  // response on the first page as well.
  await page.route(`**/api/diary/user/${user.id}/monthly?*`, route => route.fulfill({
    json: submitted ? [{ date: '2026-09-09', status: 'PRIVATE' }] : [],
  }));
  await page.goto('/diary/new/2026-09-09');
  await expect(content(page)).toBeEnabled();
  await content(page).fill('첫 탭에서 작성한 내용');
  const other = await context.newPage();
  await other.goto('/diary/new/2026-09-09');
  await expect(content(other)).toHaveValue('첫 탭에서 작성한 내용');
  await addPhoto(other);
  await other.getByRole('button', { name: '완료', exact: true }).click();
  await expect(other).toHaveURL(/\/$/);
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('button', { name: '완료', exact: true })).toBeDisabled();
  await expect(content(page)).toHaveValue('첫 탭에서 작성한 내용');
  expect(await getDraft(page, '2026-09-09')).toBeNull();
  expect(submissions).toBe(1);
  await other.close();
});

const holdIdentityCheck = async (page: Page) => {
  let release!: () => void;
  let requested = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/auth/me', async route => {
    requested = true;
    await gate;
    await route.fallback();
  });
  return { release, requested: () => requested };
};

const expectPrivateUntilVerified = async (page: Page) => {
  await expect.poll(() => content(page).evaluateAll(
    fields => fields.map(field => (field as HTMLTextAreaElement).value),
  )).not.toContain('복원 전 비공개 내용');
  await expect(page.getByAltText('selected photo')).toHaveCount(0);
};

test('pagehide/pageshow persisted 모사에서 재확인 전 내용과 사진을 숨긴다', async ({ page }) => {
  await prepareDraft(page);
  await page.goto('/diary/new/2026-09-09');
  await expect(content(page)).toBeEnabled();
  await selectPrivacy(page, '전체 공개', '나만 보기');
  await addPhoto(page);
  await content(page).fill('복원 전 비공개 내용');
  const held = await holdIdentityCheck(page);
  try {
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    await expectPrivateUntilVerified(page);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await expect.poll(held.requested).toBe(true);
    await expectPrivateUntilVerified(page);
  } finally {
    held.release();
  }
  await expect(content(page)).toHaveValue('복원 전 비공개 내용');
  await expect(privacy(page, '나만 보기')).toBeVisible();
  await expect(page.getByAltText('selected photo')).toHaveCount(0);
});

test('Chromium BFCache 실제 복원 시 재확인 전 내용을 숨긴다', async ({ browserName }) => {
  test.skip(browserName !== 'chromium', 'BFCache는 Chromium에서 확인한다.');
  const browser = await chromium.launch({
    channel: 'chromium',
    ignoreDefaultArgs: ['--disable-back-forward-cache'],
    args: ['--enable-features=BackForwardCache'],
  });
  try {
    const context = await browser.newContext({ baseURL: 'http://localhost:3000' });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    const cacheReasons: unknown[] = [];
    cdp.on('Page.backForwardCacheNotUsed', event => { cacheReasons.push(event); });
    await cdp.send('Page.enable');
    await prepareDraft(page);
    await page.addInitScript(() => {
      const state = window as Window & { __draftDocumentId?: string; __draftPersisted?: boolean };
      state.__draftDocumentId = crypto.randomUUID();
      window.addEventListener('pageshow', event => { state.__draftPersisted = event.persisted; });
    });
    page.on('dialog', dialog => dialog.accept());
    await page.goto('/diary/new/2026-09-09');
    await expect(content(page)).toBeEnabled();
    await selectPrivacy(page, '전체 공개', '나만 보기');
    await addPhoto(page);
    await content(page).fill('복원 전 비공개 내용');
    const documentId = await page.evaluate(() =>
      (window as Window & { __draftDocumentId?: string }).__draftDocumentId,
    );
    await page.goto('/login');
    const held = await holdIdentityCheck(page);
    try {
      await page.goBack({ waitUntil: 'commit' });
      await page.waitForFunction(() =>
        (window as Window & { __draftPersisted?: boolean }).__draftPersisted !== undefined,
      );
      const diagnostics = await page.evaluate(() => {
        const state = window as Window & { __draftDocumentId?: string; __draftPersisted?: boolean };
        const navigation = performance.getEntriesByType('navigation')[0] as
          PerformanceNavigationTiming & { notRestoredReasons?: unknown };
        return {
          documentId: state.__draftDocumentId,
          persisted: state.__draftPersisted,
          notRestoredReasons: navigation?.notRestoredReasons ?? null,
        };
      });
      test.skip(!diagnostics.persisted,
        `Chromium did not restore BFCache: ${JSON.stringify({ navigation: diagnostics.notRestoredReasons, cacheReasons })}`);
      expect(diagnostics.documentId).toBe(documentId);
      await expect.poll(held.requested).toBe(true);
      await expectPrivateUntilVerified(page);
    } finally {
      held.release();
    }
    await expect(content(page)).toHaveValue('복원 전 비공개 내용');
    await expect(privacy(page, '나만 보기')).toBeVisible();
    await expect(page.getByAltText('selected photo')).toHaveCount(0);
  } finally {
    await browser.close();
  }
});

for (const changeDate of [false, true]) {
  test(`문서 진입 후 ${changeDate ? '날짜 변경과 ' : ''}뒤로가기는 기본 경고 한 번으로 피드에 복귀한다`, async ({ page }) => {
    await prepareDraft(page);
    await page.goto('/feed');
    await page.goto('/diary/new/2026-09-09');
    await expect(content(page)).toBeEnabled();
    await content(page).click();
    await content(page).fill('문서 뒤로가기 직전 마지막 입력');

    if (changeDate) {
      await page.locator('button[aria-haspopup=dialog]').click();
      await page.getByTestId('date-cell-2026-09-08').click();
      await expect(page).toHaveURL(/\/diary\/new\/2026-09-08$/);
      await expect.poll(() => getDraft(page, '2026-09-08')).toContain('문서 뒤로가기 직전 마지막 입력');
      expect(await getDraft(page, '2026-09-09')).toBeNull();
    }
    const draftDate = changeDate ? '2026-09-08' : '2026-09-09';

    const dialogs: string[] = [];
    let accept = false;
    page.on('dialog', async dialog => {
      dialogs.push(dialog.type());
      if (accept) await dialog.accept();
      else await dialog.dismiss();
    });
    const goBack = () => page.evaluate(() => history.back()).catch(() => undefined);
    const cancelDialog = page.waitForEvent('dialog');
    const cancelBack = goBack();
    expect((await cancelDialog).type()).toBe('beforeunload');
    await cancelBack;
    await expect(page).toHaveURL(`http://localhost:3000/diary/new/${draftDate}`);
    expect(await getDraft(page, draftDate)).toContain('문서 뒤로가기 직전 마지막 입력');
    await expect(content(page)).toHaveValue('문서 뒤로가기 직전 마지막 입력');
    expect(dialogs).toEqual(['beforeunload']);

    accept = true;
    const confirmDialog = page.waitForEvent('dialog');
    const confirmBack = goBack();
    expect((await confirmDialog).type()).toBe('beforeunload');
    await confirmBack;
    await expect(page).toHaveURL(/\/feed$/);
    expect(dialogs).toEqual(['beforeunload', 'beforeunload']);
  });
}

test('로그아웃 응답을 기다리는 동안 다른 탭은 편집과 초안 재저장을 할 수 없다', async ({ page, context }) => {
  await prepareDraft(page);
  await page.goto('/feed');
  const editor = await context.newPage();
  let release!: () => void;
  let requested = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await context.route('**/api/auth/logout', async route => {
    requested = true;
    await gate;
    await route.fulfill({ status: 200, json: {} });
  });
  try {
    await editor.goto('/diary/new/2026-09-09');
    await expect(content(editor)).toBeEnabled();
    await content(editor).fill('다른 탭의 초안');
    await expect.poll(() => getDraft(editor, '2026-09-09')).toContain('다른 탭의 초안');
    await page.getByRole('button', { name: '더 보기' }).click();
    await page.getByRole('button', { name: '로그아웃' }).click();
    await expect.poll(() => requested).toBe(true);
    await editor.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(content(editor)).toHaveCount(0);
    await expect(editor.getByRole('status')).toHaveText('작성 여부를 확인하지 못했어요.');
    await expect(editor.getByRole('button', { name: '닫기', exact: true })).toBeVisible();
    await editor.keyboard.type('다시 저장하면 안 됨');
    expect(await getDraft(editor, '2026-09-09')).toBeNull();
    release();
    await expect(page).toHaveURL(/\/login$/);
    expect(await getDraft(editor, '2026-09-09')).toBeNull();
  } finally {
    release();
    await editor.close();
  }
});
