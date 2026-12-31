import { chromium, expect, test, type Page } from '@playwright/test';

const sent = {
  message: '인증코드가 발송되었습니다.',
  expiresAt: '2099-10-01T09:05:00',
};
const verified = {
  message: '이메일 인증이 완료되었습니다.',
  emailVerificationToken: 'mock-signup-verification-token',
  expiresAt: '2099-10-01T09:10:00',
};
const verificationSnapshotKey = 'pikume:signup-email-verification:v1';

type SignupMockMode = 'success' | 'agreement-errors-once' | 'delayed-success' | 'lost-response';

const mockAuthApi = async (
  page: Page,
  reservationUnavailable = false,
  signupMockMode: SignupMockMode = 'success',
) => {
  const calls: { path: string; body: string | null; headers: Record<string, string> }[] = [];
  await page.context().route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST') {
      calls.push({ path, body: request.postData(), headers: await request.allHeaders() });
    }
    const signupAttempt = calls.filter(call => call.path === '/api/auth/signup').length;
    if (path === '/api/auth/signup' && signupMockMode === 'lost-response') {
      await route.abort();
      return;
    }
    if (path === '/api/auth/signup' && signupMockMode === 'delayed-success') {
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    const agreementError = path === '/api/auth/signup'
      && signupMockMode === 'agreement-errors-once'
      && signupAttempt === 1;
    const body = agreementError
      ? {
          type: 'about:blank',
          title: '동의 검증 오류',
          status: 400,
          detail: '필수 동의가 필요합니다.',
          instance: path,
          fieldErrors: {
            'agreements.privacy': '개인정보 처리방침에 동의해주세요.',
          },
        }
      : path === '/api/diary'
      ? { items: [], nextCursor: null, hasNext: false }
      : path === '/api/auth/signup/nickname-reservations' && reservationUnavailable
      ? {
          type: 'about:blank', title: 'Service Unavailable', status: 503,
          detail: '예약 상태를 확인하지 못했습니다. 다시 확인해 주세요.',
          instance: path, code: 'NICKNAME_RESERVATION_UNAVAILABLE',
        }
      : path === '/api/auth/signup/nickname-reservations'
        ? { nickname: '브라우저테스터', expiresAt: '2099-10-01T09:20:00' }
        : path === '/api/auth/email-domains'
      ? ['example.test']
      : path === '/api/characters/fixed'
        ? [{ id: 1, type: 'CAT', displayImageUrl: '/cat.png' }]
        : path === '/api/auth/send-verification/sign-up'
          ? sent
          : path === '/api/auth/verify-code'
            ? verified
            : { message: '회원가입이 완료되었습니다.' };
    await route.fulfill({
      status: agreementError ? 400 : path === '/api/auth/signup' ? 201 : path === '/api/auth/signup/nickname-reservations' && reservationUnavailable ? 503 : 200,
      contentType: agreementError ? 'application/problem+json' : 'application/json',
      body: JSON.stringify(body),
    });
  });
  return calls;
};

const sendAndVerify = async (page: Page) => {
  await page.getByPlaceholder('이메일을 입력해주세요').fill('signup@example.test');
  await page.getByRole('button', { name: '전송' }).click();
  await expect(page.getByPlaceholder('인증코드를 입력하세요')).toBeVisible();
  await expect(page.getByRole('button', { name: '재전송' })).toBeEnabled();
  await page.getByPlaceholder('인증코드를 입력하세요').fill('123456');
  await page.getByRole('button', { name: '인증' }).click();
  await expect(page.getByRole('button', { name: /^(전송|재전송.*|인증완료|인증)$/ })).toHaveCount(0);
  await expect(page.getByText('이메일 인증 완료', { exact: true })).toHaveCount(0);
};

const fillSignupInputs = async (page: Page) => {
  await page.getByPlaceholder('비밀번호를 입력해주세요').fill('password1!');
  await page.getByPlaceholder('비밀번호를 다시 입력해주세요').fill('password1!');
  await page.getByPlaceholder('닉네임을 입력해주세요').fill('브라우저테스터');
};

test('mock API로 이메일 인증 후 가입하고 토큰을 가입 요청에만 전달한다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const calls = await mockAuthApi(page);
  await page.goto('/signup');
  await sendAndVerify(page);
  await fillSignupInputs(page);
  await page.getByAltText('캐릭터 CAT').click();

  await page.getByLabel('개인정보 취급방침 동의').check();
  await expect(page.getByRole('button', { name: '회원 가입' })).toBeDisabled();
  expect(calls.filter(call => call.path === '/api/auth/signup')).toHaveLength(0);
  await page.getByLabel('모두 동의').check();
  await expect(page.getByRole('button', { name: '회원 가입' })).toBeEnabled();
  await page.getByLabel('이용약관 동의').uncheck();
  await expect(page.getByRole('button', { name: '회원 가입' })).toBeDisabled();
  await page.getByLabel('모두 동의').check();
  await page.getByLabel('개인정보 취급방침 동의').uncheck();
  await expect(page.getByRole('button', { name: '회원 가입' })).toBeDisabled();
  expect(calls.filter(call => call.path === '/api/auth/signup')).toHaveLength(0);
  await page.getByRole('button', { name: '보기' }).nth(1).click();
  await expect(page.getByRole('heading', { name: '개인정보 처리방침' })).toBeVisible();
  await page.getByRole('button', { name: '동의', exact: true }).click();
  await expect(page.getByLabel('개인정보 취급방침 동의')).toBeChecked();

  await page.getByRole('button', { name: '중복확인' }).click();
  await expect(page.getByText(/브라우저테스터 예약 중|예약은 선택사항입니다/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '중복확인' })).toHaveCount(0);
  await page.getByRole('button', { name: '회원 가입' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText('회원가입이 완료되었습니다.')).toHaveCount(0);

  const sendCall = calls.find(call => call.path === '/api/auth/send-verification/sign-up');
  const verifyCall = calls.find(call => call.path === '/api/auth/verify-code');
  const signupCall = calls.find(call => call.path === '/api/auth/signup');
  const reservationCall = calls.find(call => call.path === '/api/auth/signup/nickname-reservations');
  expect(JSON.parse(sendCall!.body!)).toEqual({ email: 'signup@example.test' });
  expect(JSON.parse(verifyCall!.body!)).toEqual({ email: 'signup@example.test', code: '123456', type: 'SIGN_UP' });
  expect(JSON.parse(signupCall!.body!)).toEqual({
    email: 'signup@example.test', password: 'password1!', nickname: '브라우저테스터',
    fixedCharacterId: 1, emailVerificationToken: verified.emailVerificationToken,
    agreements: { terms: true, privacy: true },
  });
  expect(JSON.parse(reservationCall!.body!)).toEqual({
    email: 'signup@example.test',
    emailVerificationToken: verified.emailVerificationToken,
    nickname: '브라우저테스터',
  });
  expect(reservationCall!.headers['cache-control']).toBe('no-store');
  expect(sendCall!.headers['cache-control']).toBe('no-store');
  expect(verifyCall!.headers['cache-control']).toBe('no-store');
  expect(signupCall!.headers['cache-control']).toBe('no-store');
  expect(await page.evaluate(() => Object.values(localStorage).join('\n'))).not.toContain(verified.emailVerificationToken);
  expect(await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey)).toBeNull();
});

test('좁은 웹에서 약관별 오류는 동의 단계로 돌아와 재동의 후 가입을 재시도한다', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const calls = await mockAuthApi(page, false, 'agreement-errors-once');
  await page.goto('/signup');
  await sendAndVerify(page);
  await fillSignupInputs(page);
  await page.getByLabel('모두 동의').check();
  await page.getByRole('button', { name: '중복확인' }).click();
  await expect(page.getByRole('button', { name: '중복확인' })).toHaveCount(0);
  await page.getByRole('button', { name: '다음' }).click();
  await expect(page.getByRole('heading', { name: '캐릭터 선택' })).toBeVisible();
  await page.getByAltText('캐릭터 CAT').click();
  await page.getByRole('button', { name: '회원 가입' }).click();

  const terms = page.getByLabel('이용약관 동의');
  const privacy = page.getByLabel('개인정보 취급방침 동의');
  await expect(terms).toBeVisible();
  await expect(page.getByText('개인정보 처리방침에 동의해주세요.')).toHaveAttribute('role', 'alert');
  await expect(terms).toBeChecked();
  await expect(terms).toHaveAttribute('aria-invalid', 'false');
  await expect(privacy).toHaveAttribute('aria-invalid', 'true');
  await expect(privacy).not.toBeChecked();
  await expect(page.getByRole('button', { name: '다음' })).toBeDisabled();
  expect(calls.filter(call => call.path === '/api/auth/signup')).toHaveLength(1);
  await expect(page.getByRole('button', { name: '중복확인' })).toHaveCount(0);
  await expect(page.getByPlaceholder('비밀번호를 입력해주세요')).toHaveValue('password1!');
  await expect(page.getByPlaceholder('닉네임을 입력해주세요')).toHaveValue('브라우저테스터');
  expect(await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey))
    .toContain(verified.emailVerificationToken);

  await privacy.check();
  await expect(page.getByRole('button', { name: '다음' })).toBeEnabled();
  await page.getByRole('button', { name: '다음' }).click();
  await page.getByRole('button', { name: '회원 가입' }).click();
  await expect(page).toHaveURL(/\/login$/);

  const signupCalls = calls.filter(call => call.path === '/api/auth/signup');
  expect(signupCalls).toHaveLength(2);
  expect(JSON.parse(signupCalls[0].body!).agreements).toEqual({ terms: true, privacy: true });
  expect(JSON.parse(signupCalls[1].body!).agreements).toEqual({ terms: true, privacy: true });
  expect(calls.filter(call => call.path === '/api/auth/verify-code')).toHaveLength(1);
  expect(calls.filter(call => call.path === '/api/auth/signup/nickname-reservations')).toHaveLength(1);
});

test('가입 중 빠른 연속 탭은 한 요청만 만든다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const calls = await mockAuthApi(page, false, 'delayed-success');
  await page.goto('/signup');
  await sendAndVerify(page);
  await fillSignupInputs(page);
  await page.getByLabel('모두 동의').check();
  await page.getByAltText('캐릭터 CAT').click();
  await page.getByRole('button', { name: '회원 가입' }).dblclick();
  await expect(page).toHaveURL(/\/login$/);
  expect(calls.filter(call => call.path === '/api/auth/signup')).toHaveLength(1);
});

test('가입 응답 유실은 자동 재제출이나 화면 이동을 하지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const calls = await mockAuthApi(page, false, 'lost-response');
  await page.goto('/signup');
  await sendAndVerify(page);
  await fillSignupInputs(page);
  await page.getByLabel('모두 동의').check();
  await page.getByAltText('캐릭터 CAT').click();
  await page.getByRole('button', { name: '회원 가입' }).click();
  await expect(page.getByText(/가입 결과를 확인하지 못했습니다/)).toBeVisible();
  expect(calls.filter(call => call.path === '/api/auth/signup')).toHaveLength(1);
  const retryRequest = await page.waitForRequest(
    request => new URL(request.url()).pathname === '/api/auth/signup',
    { timeout: 750 },
  ).catch(() => null);
  expect(retryRequest).toBeNull();
  await expect(page).toHaveURL(/\/signup$/);
  expect(calls.filter(call => call.path === '/api/auth/signup')).toHaveLength(1);
});

test('같은 가입 탭 새로고침을 반복해도 기존 토큰과 서버 만료 시각을 유지한다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const calls = await mockAuthApi(page);
  await page.goto('/signup');
  await sendAndVerify(page);
  await page.getByLabel('모두 동의').check();

  const beforeReload = await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey);
  expect(JSON.parse(beforeReload!)).toEqual({
    version: 1,
    email: 'signup@example.test',
    emailVerificationToken: verified.emailVerificationToken,
    expiresAt: verified.expiresAt,
  });
  const verificationPostCount = calls.filter(call =>
    call.path === '/api/auth/send-verification/sign-up' || call.path === '/api/auth/verify-code',
  ).length;

  await page.reload();
  await expect(page.getByPlaceholder('이메일을 입력해주세요')).toHaveValue('signup@example.test');
  await expect(page.getByPlaceholder('인증코드를 입력하세요')).toHaveCount(0);
  await expect(page.getByLabel('모두 동의')).not.toBeChecked();
  await expect(page.getByLabel('이용약관 동의')).not.toBeChecked();
  await expect(page.getByLabel('개인정보 취급방침 동의')).not.toBeChecked();
  expect(await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey)).toBe(beforeReload);
  expect(calls.filter(call =>
    call.path === '/api/auth/send-verification/sign-up' || call.path === '/api/auth/verify-code',
  )).toHaveLength(verificationPostCount);

  await page.reload();
  await expect(page.getByPlaceholder('이메일을 입력해주세요')).toHaveValue('signup@example.test');
  await expect(page.getByLabel('모두 동의')).not.toBeChecked();
  expect(await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey)).toBe(beforeReload);

  await fillSignupInputs(page);
  await page.getByLabel('모두 동의').check();
  await page.getByAltText('캐릭터 CAT').click();
  await page.getByRole('button', { name: '회원 가입' }).click();
  await expect(page).toHaveURL(/\/login$/);

  const signupCall = calls.find(call => call.path === '/api/auth/signup');
  expect(JSON.parse(signupCall!.body!).emailVerificationToken).toBe(verified.emailVerificationToken);
  expect(await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey)).toBeNull();
});

test('모바일 가입 탭 새로고침 뒤에도 기존 인증을 사용한다', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const calls = await mockAuthApi(page);
  await page.goto('/signup');
  await sendAndVerify(page);
  await page.getByLabel('모두 동의').check();

  const beforeReload = await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey);
  const verificationPostCount = calls.filter(call =>
    call.path === '/api/auth/send-verification/sign-up' || call.path === '/api/auth/verify-code',
  ).length;
  await page.reload();

  await expect(page.getByPlaceholder('이메일을 입력해주세요')).toHaveValue('signup@example.test');
  await expect(page.getByLabel('모두 동의')).not.toBeChecked();
  expect(await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey)).toBe(beforeReload);
  expect(calls.filter(call =>
    call.path === '/api/auth/send-verification/sign-up' || call.path === '/api/auth/verify-code',
  )).toHaveLength(verificationPostCount);

  await fillSignupInputs(page);
  await page.getByLabel('모두 동의').check();
  await page.getByRole('button', { name: '다음' }).click();
  await expect(page.getByRole('heading', { name: '캐릭터 선택' })).toBeVisible();
  await page.getByAltText('캐릭터 CAT').click();
  await page.getByRole('button', { name: '회원 가입' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(JSON.parse(calls.find(call => call.path === '/api/auth/signup')!.body!).emailVerificationToken)
    .toBe(verified.emailVerificationToken);
});

test('opener에서 복사된 인증 스냅샷은 새 가입 탭에서 폐기한다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockAuthApi(page);
  await page.goto('/signup');
  await sendAndVerify(page);
  const inheritedSnapshot = await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey);
  await page.context().addInitScript((key: string) => {
    (window as Window & { __signupProofAtDocumentStart?: string | null }).__signupProofAtDocumentStart =
      sessionStorage.getItem(key);
  }, verificationSnapshotKey);

  const popupPromise = page.waitForEvent('popup');
  await page.evaluate(() => window.open('/signup', '_blank'));
  const popup = await popupPromise;

  expect(await popup.evaluate(() =>
    (window as Window & { __signupProofAtDocumentStart?: string | null }).__signupProofAtDocumentStart,
  )).toBe(inheritedSnapshot);
  await expect(popup.getByPlaceholder('이메일을 입력해주세요')).toHaveValue('');
  await expect.poll(() => popup.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey)).toBeNull();
  await popup.reload();
  await expect(popup.getByPlaceholder('이메일을 입력해주세요')).toHaveValue('');
  await expect.poll(() => popup.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey)).toBeNull();
});

test('실제 BFCache pageshow 복원은 회원가입 인증을 폐기한다', async ({ browserName }) => {
  test.skip(browserName !== 'chromium', 'BFCache 검증은 Chromium에서 수행한다.');
  const browser = await chromium.launch({
    channel: 'chromium',
    ignoreDefaultArgs: ['--disable-back-forward-cache'],
    args: ['--enable-features=BackForwardCache'],
  });
  try {
    const context = await browser.newContext({ baseURL: 'http://localhost:3000' });
    const page = await context.newPage();
    await page.addInitScript(() => {
      const windowWithEvents = window as Window & {
        __signupPersistedPageshows?: boolean[];
        __signupDocumentId?: string;
      };
      windowWithEvents.__signupPersistedPageshows = [];
      windowWithEvents.__signupDocumentId = crypto.randomUUID();
      window.addEventListener('pageshow', event => {
        windowWithEvents.__signupPersistedPageshows?.push((event as PageTransitionEvent).persisted);
      });
    });
    await page.goto('/signup');
    await expect(page.getByPlaceholder('이메일을 입력해주세요')).toBeVisible();
    const syntheticSnapshot = {
      version: 1,
      email: 'signup@example.test',
      emailVerificationToken: verified.emailVerificationToken,
      expiresAt: verified.expiresAt,
    };
    await page.evaluate(({ key, snapshot }) => {
      sessionStorage.setItem(key, JSON.stringify(snapshot));
    }, { key: verificationSnapshotKey, snapshot: syntheticSnapshot });
    await page.reload();
    await expect(page.getByPlaceholder('이메일을 입력해주세요')).toHaveValue(syntheticSnapshot.email);
    const signupDocumentId = await page.evaluate(() =>
      (window as Window & { __signupDocumentId?: string }).__signupDocumentId,
    );
    await page.goto('/login');
    await expect(page).toHaveURL(/\/login$/);
    await page.goBack({ waitUntil: 'commit' });
    await expect(page).toHaveURL(/\/signup$/);
    await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey)).toBeNull();
    await expect(page.getByRole('button', { name: '전송', exact: true })).toBeVisible();

    const diagnostics = await page.evaluate(expectedDocumentId => {
      const windowWithEvents = window as Window & {
        __signupPersistedPageshows?: boolean[];
        __signupDocumentId?: string;
      };
      const navigation = performance.getEntriesByType('navigation')[0] as
        (PerformanceNavigationTiming & { notRestoredReasons?: unknown }) | undefined;
      return {
        persisted: windowWithEvents.__signupPersistedPageshows?.includes(true) ?? false,
        sameDocument: windowWithEvents.__signupDocumentId === expectedDocumentId,
        navigationType: navigation?.type,
        notRestoredReasons: navigation?.notRestoredReasons ?? null,
      };
    }, signupDocumentId);
    test.skip(
      !diagnostics.persisted,
      `Chromium did not restore this document from BFCache (type=${diagnostics.navigationType}, sameDocument=${diagnostics.sameDocument}, notRestoredReasons=${JSON.stringify(diagnostics.notRestoredReasons)}).`,
    );
    expect(diagnostics.sameDocument).toBe(true);
  } finally {
    await browser.close();
  }
});

test('모바일 예약 503은 이전 예약 확보를 단정하지 않고 성공 재확인 전 가입을 막는다', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const calls = await mockAuthApi(page, true);
  await page.goto('/signup');
  await sendAndVerify(page);
  await fillSignupInputs(page);
  await page.getByLabel('모두 동의').check();
  await page.getByRole('button', { name: '중복확인' }).click();

  await expect(page.getByText(/예약 상태를 확인하지 못했습니다/)).toBeVisible();
  await page.getByRole('button', { name: '다음' }).click();
  await expect(page.getByRole('heading', { name: '캐릭터 선택' })).toBeVisible();
  await page.getByAltText('캐릭터 CAT').click();
  await expect(page.getByRole('button', { name: '회원 가입' })).toBeDisabled();
  await page.getByRole('button', { name: '<' }).click();
  await expect(page.getByRole('button', { name: '중복확인' })).toBeEnabled();
  await page.getByRole('button', { name: '중복확인' }).click();
  await expect(page.getByRole('button', { name: '중복확인' })).toBeEnabled();
  expect(calls.filter(call => call.path === '/api/auth/signup/nickname-reservations')).toHaveLength(2);
  expect(calls.filter(call => call.path === '/api/auth/signup')).toHaveLength(0);
});

test('모바일 내부 단계 이동은 인증 상태를 유지한다', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockAuthApi(page);
  await page.goto('/signup');
  await sendAndVerify(page);
  await page.getByLabel('모두 동의').check();
  await page.getByRole('button', { name: '다음' }).click();
  await expect(page.getByRole('heading', { name: '캐릭터 선택' })).toBeVisible();
  await page.getByRole('button', { name: '<' }).click();
  await expect(page.getByRole('button', { name: /^(전송|재전송.*|인증완료|인증)$/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '다음' })).toBeEnabled();
});

test('가입 경로를 나갔다 브라우저 뒤로가기로 돌아오면 화면 인증을 요구한다', async ({ page }) => {
  await page.setViewportSize({ width: 1279, height: 900 });
  await mockAuthApi(page);
  await page.goto('/signup');
  await sendAndVerify(page);
  await page.locator('a[href="/"] button').click();
  await expect(page).toHaveURL(/\/$/);
  await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey)).toBeNull();
  expect(await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey)).toBeNull();
  await page.goBack();
  await expect(page).toHaveURL(/\/signup$/);
  await expect(page.getByPlaceholder('인증코드를 입력하세요')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '전송', exact: true })).toBeVisible();
});

test('mock RATE_LIMITED 응답의 resendAvailableAt만 재전송 카운트다운으로 표시한다', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const body = path === '/api/auth/email-domains'
      ? ['example.test']
      : path === '/api/auth/send-verification/sign-up'
        ? {
            type: 'about:blank', title: '요청 제한', status: 429, detail: '잠시 후 다시 시도해주세요.',
            instance: path, code: 'RATE_LIMITED', resendAvailableAt: '2099-10-01T09:11:00',
          }
        : [{ id: 1, type: 'CAT', displayImageUrl: '/cat.png' }];
    await route.fulfill({
      status: path === '/api/auth/send-verification/sign-up' ? 429 : 200,
      contentType: 'application/json', body: JSON.stringify(body),
    });
  });
  await page.goto('/signup');
  await page.getByPlaceholder('이메일을 입력해주세요').fill('signup@example.test');
  await page.getByRole('button', { name: '전송' }).click();
  await expect(page.getByRole('button', { name: /재전송 \(\d+초\)/ })).toBeDisabled();
  await expect(page.getByText('잠시 후 다시 시도해주세요.')).toBeVisible();
});

for (const stage of ['send', 'verify', 'reserve'] as const) {
  test(stage + ' 대기 중에도 키보드로 동의하고 본문을 볼 수 있다', async ({ page }) => {
    await mockAuthApi(page);
    let release!: () => void;
    let requested!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { requested = resolve; });
    const path = stage === 'send' ? '**/api/auth/send-verification/sign-up'
      : stage === 'verify' ? '**/api/auth/verify-code' : '**/api/auth/signup/nickname-reservations';
    await page.route(path, async route => {
      requested();
      await gate;
      await route.fallback();
    });
    await page.goto('/signup');
    if (stage === 'send') {
      await page.getByPlaceholder('이메일을 입력해주세요').fill('signup@example.test');
      await page.getByRole('button', { name: '전송' }).click();
    } else if (stage === 'verify') {
      await page.getByPlaceholder('이메일을 입력해주세요').fill('signup@example.test');
      await page.getByRole('button', { name: '전송' }).click();
      await page.getByPlaceholder('인증코드를 입력하세요').fill('123456');
      await page.getByRole('button', { name: '인증' }).click();
    } else {
      await sendAndVerify(page);
      await page.getByPlaceholder('닉네임을 입력해주세요').fill('브라우저테스터');
      await page.getByRole('button', { name: '중복확인' }).click();
    }
    await started;
    try {
      const all = page.getByLabel('모두 동의');
      const terms = page.getByLabel('이용약관 동의');
      const privacy = page.getByLabel('개인정보 취급방침 동의');
      const views = page.getByRole('button', { name: '보기' });
      const tabTo = async (target: ReturnType<Page['getByRole']>, reverse = false) => {
        for (let attempt = 0; attempt < 40; attempt += 1) {
          if (await target.evaluate(element => element === document.activeElement)) return;
          await page.keyboard.press(reverse ? 'Shift+Tab' : 'Tab');
        }
        await expect(target).toBeFocused();
      };
      await tabTo(all);
      await page.keyboard.press('Space');
      await expect(terms).toBeChecked();
      await expect(privacy).toBeChecked();
      await page.keyboard.press('Tab');
      await expect(terms).toBeFocused();
      await page.keyboard.press('Space');
      await expect(terms).not.toBeChecked();
      await expect(privacy).toBeChecked();
      await page.keyboard.press('Tab');
      await expect(views.nth(0)).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(privacy).toBeFocused();
      await page.keyboard.press('Space');
      await expect(privacy).not.toBeChecked();
      await page.keyboard.press('Tab');
      await expect(views.nth(1)).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(privacy).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(views.nth(0)).toBeFocused();

      for (const index of [0, 1]) {
        await tabTo(views.nth(index));
        await page.keyboard.press('Enter');
        const title = index === 0 ? '이용약관' : '개인정보 처리방침';
        const dialog = page.getByRole('dialog', { name: title });
        const content = dialog.getByRole('region', { name: title });
        const closeIcon = dialog.getByRole('button', { name: '약관 창 닫기' });
        const close = dialog.getByRole('button', { name: '닫기', exact: true });
        const agree = dialog.getByRole('button', { name: '동의' });
        await expect(dialog).toBeVisible();
        await expect(content).toBeFocused();
        await page.keyboard.press('PageDown');
        await expect.poll(() => content.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
        await page.keyboard.press('Shift+Tab');
        await expect(closeIcon).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(agree).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(closeIcon).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(content).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(close).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(dialog).toHaveCount(0);
        await expect(views.nth(index)).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(content).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(closeIcon).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(agree).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(dialog).toHaveCount(0);
        await expect(views.nth(index)).toBeFocused();
        await expect(index === 0 ? terms : privacy).toBeChecked();
      }
      await expect(all).toBeChecked();
    } finally {
      release();
    }
  });
}

test('가입 401은 재발급 없이 한 번만 요청하고 인증을 유지한다', async ({ page }) => {
  await mockAuthApi(page);
  const requests: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (['/api/auth/signup', '/api/auth/reissue', '/api/auth/logout'].includes(path)) requests.push(path);
  });
  await page.route('**/api/auth/signup', route => route.fulfill({
    status: 401,
    contentType: 'application/problem+json',
    body: JSON.stringify({
      type: 'about:blank', title: 'Unauthorized', status: 401,
      detail: '가입 요청을 확인해주세요.', instance: '/api/auth/signup',
    }),
  }));
  await page.goto('/signup');
  await sendAndVerify(page);
  await fillSignupInputs(page);
  await page.getByLabel('모두 동의').check();
  await page.getByAltText('캐릭터 CAT').click();
  await page.getByRole('button', { name: '회원 가입' }).click();
  await expect(page.getByText('가입 요청을 확인해주세요.')).toBeVisible();
  await expect(page).toHaveURL(/\/signup$/);
  await expect(page.getByRole('button', { name: '회원 가입' })).toBeEnabled();
  expect(requests).toEqual(['/api/auth/signup']);
  expect(await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey))
    .toContain(verified.emailVerificationToken);
});

test('가입 제출 중에는 약관 컨트롤을 잠그고 중복 요청을 막는다', async ({ page }) => {
  await mockAuthApi(page);
  let release!: () => void;
  let requested!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { requested = resolve; });
  let attempts = 0;
  await page.route('**/api/auth/signup', async route => {
    attempts += 1;
    requested();
    await gate;
    await route.fallback();
  });
  await page.goto('/signup');
  await sendAndVerify(page);
  await fillSignupInputs(page);
  await page.getByLabel('모두 동의').check();
  await page.getByAltText('캐릭터 CAT').click();
  await page.getByRole('button', { name: '회원 가입' }).click();
  await started;
  try {
    await expect(page.getByLabel('모두 동의')).toBeDisabled();
    await expect(page.getByLabel('이용약관 동의')).toBeDisabled();
    await expect(page.getByLabel('개인정보 취급방침 동의')).toBeDisabled();
    for (const button of await page.getByRole('button', { name: '보기' }).all()) {
      await expect(button).toBeDisabled();
    }
    await expect(page.getByRole('button', { name: '가입 중...' })).toBeDisabled();
    expect(attempts).toBe(1);
  } finally {
    release();
  }
  await expect(page).toHaveURL(/\/login$/);
  expect(attempts).toBe(1);
});

for (const response of [
  { status: 204, contentType: 'application/json', body: '' },
  { status: 200, contentType: 'application/json', body: JSON.stringify({ message: '완료' }) },
  { status: 201, contentType: 'text/plain', body: JSON.stringify({ message: '완료' }) },
  { status: 201, contentType: 'application/json; charset=UTF-8', body: JSON.stringify({ message: ' ' }) },
]) {
  test('가입 응답 ' + response.status + ' ' + response.contentType + ' 계약 불일치는 결과 불명으로 안내한다', async ({ page }) => {
    await mockAuthApi(page);
    let attempts = 0;
    await page.route('**/api/auth/signup', route => {
      attempts += 1;
      return route.fulfill(response);
    });
    await page.goto('/signup');
    await sendAndVerify(page);
    await fillSignupInputs(page);
    await page.getByLabel('모두 동의').check();
    await page.getByAltText('캐릭터 CAT').click();
    await page.getByRole('button', { name: '회원 가입' }).click();
    await expect(page.getByText(/가입 결과를 확인하지 못했습니다/)).toBeVisible();
    await expect(page).toHaveURL(/\/signup$/);
    await expect(page.getByPlaceholder('닉네임을 입력해주세요')).toHaveValue('브라우저테스터');
    await expect(page.getByRole('button', { name: '회원 가입' })).toBeEnabled();
    expect(await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey))
      .toContain(verified.emailVerificationToken);
    expect(attempts).toBe(1);
  });
}

test('가입 403은 로그아웃이나 갱신 없이 가입 화면에 오류를 표시한다', async ({ page }) => {
  await mockAuthApi(page);
  const requests: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (['/api/auth/signup', '/api/auth/reissue', '/api/auth/logout'].includes(path)) requests.push(path);
  });
  await page.route('**/api/auth/signup', route => route.fulfill({
    status: 403,
    contentType: 'application/problem+json',
    body: JSON.stringify({
      type: 'about:blank', title: '가입 오류', status: 403,
      detail: '가입 요청을 확인해주세요.', instance: '/api/auth/signup',
    }),
  }));
  await page.goto('/signup');
  await sendAndVerify(page);
  await fillSignupInputs(page);
  await page.getByLabel('모두 동의').check();
  await page.getByAltText('캐릭터 CAT').click();
  await page.getByRole('button', { name: '회원 가입' }).click();
  await expect(page.getByText('가입 요청을 확인해주세요.')).toBeVisible();
  await expect(page).toHaveURL(/\/signup$/);
  await expect(page.getByRole('button', { name: '회원 가입' })).toBeEnabled();
  expect(requests).toEqual(['/api/auth/signup']);
  expect(await page.evaluate(key => sessionStorage.getItem(key), verificationSnapshotKey))
    .toContain(verified.emailVerificationToken);
});

for (const index of [0, 1]) {
  test('본문 ' + index + ' 동의는 해당 항목만 선택한다', async ({ page }) => {
    const calls = await mockAuthApi(page);
    await page.goto('/signup');
    await sendAndVerify(page);
    await fillSignupInputs(page);
    await page.getByAltText('캐릭터 CAT').click();
    const terms = page.getByLabel('이용약관 동의');
    const privacy = page.getByLabel('개인정보 취급방침 동의');
    const all = page.getByLabel('모두 동의');
    await expect(terms).not.toBeChecked();
    await expect(privacy).not.toBeChecked();
    await page.getByRole('button', { name: '보기' }).nth(index).click();
    await page.getByRole('button', { name: '동의', exact: true }).click();
    await expect(index === 0 ? terms : privacy).toBeChecked();
    await expect(index === 0 ? privacy : terms).not.toBeChecked();
    await expect(all).not.toBeChecked();
    await expect(page.getByRole('button', { name: '회원 가입' })).toBeDisabled();
    expect(calls.filter(call => call.path === '/api/auth/signup')).toHaveLength(0);
  });
}

for (const target of ['title', 'backdrop'] as const) {
  test(target + ' 클릭 후에도 약관 창 안에서 키보드 이동과 닫기가 유지된다', async ({ page }) => {
    await mockAuthApi(page);
    await page.goto('/signup');
    const trigger = page.getByRole('button', { name: '보기' }).first();
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: '이용약관' });
    const content = dialog.getByRole('region', { name: '이용약관' });
    await expect(content).toBeFocused();
    if (target === 'title') await dialog.getByRole('heading', { name: '이용약관' }).click();
    else await page.mouse.click(5, 5);
    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Tab');
    await expect.poll(() => dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
}

test('약관 본문을 마우스로 선택하고 닫기와 동의를 사용할 수 있다', async ({ page }) => {
  await mockAuthApi(page);
  await page.goto('/signup');
  const trigger = page.getByRole('button', { name: '보기' }).first();
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '이용약관' });
  const points = await dialog.locator('pre').evaluate(element => {
    const text = element.firstChild!;
    const start = text.textContent!.indexOf('이용약관');
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + 4);
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(points.left + 1, points.y);
  await page.mouse.down();
  await page.mouse.move(points.right - 1, points.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().trim().length ?? 0)).toBeGreaterThan(0);
  await dialog.getByRole('button', { name: '닫기', exact: true }).click();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await dialog.getByRole('button', { name: '동의' }).click();
  await expect(trigger).toBeFocused();
  await expect(page.getByLabel('이용약관 동의')).toBeChecked();
});
