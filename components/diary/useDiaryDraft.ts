'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { getCurrentUser } from '@/lib/api/auth';
import { getMonthlyDiaries } from '@/lib/api/diary';
import useAuthStore from '@/components/store/authStore';
import { getAccessToken } from '@/lib/auth/tokenManager';
import {
  clearDiaryDraft, diaryDraftKey, readDiaryDraft, saveDiaryDraft,
} from '@/lib/utils/diaryDraft';
import type { PrivacyStatus } from '@/types/diary';

type Availability = 'checking' | 'ready' | 'occupied' | 'error';
type FormValues = { date: string; content: string; privacy: PrivacyStatus };
const STORAGE_WARNING = '임시저장을 사용할 수 없어요. 현재 화면에서 계속 작성할 수 있어요.';

const CHECK_TIMEOUT_MS = 10000;

// Bound the whole verification, including an authentication refresh.
const withCheckTimeout = async <T,>(operation: (signal: AbortSignal) => Promise<T>, external?: AbortSignal): Promise<T> => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Verification timed out'));
      }, CHECK_TIMEOUT_MS);
    });
    const canceled = new Promise<never>((_, reject) => {
      cancel = () => { controller.abort(); reject(new Error('Verification canceled')); };
      if (external?.aborted) cancel();
      else external?.addEventListener('abort', cancel, { once: true });
    });
    return await Promise.race([operation(controller.signal), timeout, canceled]);
  } finally {
    if (timer) clearTimeout(timer);
    if (cancel) external?.removeEventListener('abort', cancel);
  }
};

// Verify the same token before and after /me. A refresh can replace it once.
const verifyAccount = async (signal: AbortSignal) => {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal.aborted) throw new Error('Verification canceled');
    const token = getAccessToken();
    if (!token) throw new Error('Account unavailable');
    const user = await getCurrentUser({ fresh: true, signal });
    if (signal.aborted) throw new Error('Verification canceled');
    if (getAccessToken() === token) return { user, token };
  }
  throw new Error('Account changed');
};

const fetchVerifiedMonth = async (id: string, year: number, month: number, signal: AbortSignal) => {
  const account = await verifyAccount(signal);
  if (account.user.id !== id || signal.aborted) return { ...account, diaries: [] };
  const diaries = await getMonthlyDiaries(id, year, month, { fresh: true, signal });
  return { ...account, diaries };
};

const notifySettledDate = (userId: string, date: string) => {
  window.dispatchEvent(new CustomEvent('diary-draft-date-settled', { detail: { userId, date } }));
};

const monthParts = (date: string) => {
  const [year, month] = date.split('-').map(Number);
  return { year, month };
};

export const useDiaryDraft = (date: string, defaultPrivacy: PrivacyStatus) => {
  const { user, authStatus } = useAuthStore();
  const userId = authStatus === 'authenticated' ? user?.id : undefined;
  const initial = { date, content: '', privacy: defaultPrivacy };
  const [values, setValues] = useState<FormValues>(initial);
  const valuesRef = useRef<FormValues>(initial);
  const lastSaved = useRef<FormValues | null>(null);
  const [availability, setAvailability] = useState<Availability>('checking');
  const availabilityRef = useRef<Availability>('checking');
  const [initialized, setInitialized] = useState(false);
  const initializedRef = useRef(false);
  const [owner, setOwner] = useState<string | undefined>();
  const ownerRef = useRef<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [moving, setMoving] = useState(false);
  const movingRef = useRef(false);
  const movingTarget = useRef<{ date: string; invalidated: boolean } | null>(null);
  const pendingRecheck = useRef(false);
  const [sessionVersion, setSessionVersion] = useState(0);
  const generation = useRef(0);
  const contextEpoch = useRef(0);
  const mounted = useRef(false);
  const completed = useRef(false);
  const pendingSuccess = useRef(false);
  const settledConflict = useRef(false);
  const [completionReady, setCompletionReady] = useState(false);
  const occupiedRef = useRef(false);
  const suspendedRef = useRef(false);
  const [identityLocked, setIdentityLocked] = useState(false);
  const [pageSuspended, setPageSuspended] = useState(false);
  const [accountUncertain, setAccountUncertain] = useState(false);
  const pageHidden = useRef(false);
  const identityLockedRef = useRef(false);
  const skipWarning = useRef(false);

  const updateValues = useCallback((next: FormValues) => {
    valuesRef.current = next;
    setValues(next);
  }, []);
  const updateAvailability = useCallback((next: Availability) => {
    availabilityRef.current = next;
    setAvailability(next);
  }, []);
  const warnStorage = useCallback(() => setNotice(STORAGE_WARNING), []);
  const invalidateOwner = useCallback(() => {
    ++generation.current;
    ++contextEpoch.current;
    ownerRef.current = undefined;
    setOwner(undefined);
    initializedRef.current = false;
    setInitialized(false);
    identityLockedRef.current = true;
    setIdentityLocked(true);
    setAccountUncertain(true);
    skipWarning.current = true;
    pendingSuccess.current = false;
    settledConflict.current = false;
    setCompletionReady(false);
    pendingRecheck.current = false;
    movingRef.current = false;
    setMoving(false);
    updateValues({ date: valuesRef.current.date, content: '', privacy: defaultPrivacy });
    setRestored(false);
    setSessionVersion(v => v + 1);
    updateAvailability('error');
    setNotice('로그인 계정을 다시 확인해 주세요.');
  }, [defaultPrivacy, updateAvailability, updateValues]);

  const check = useCallback(async () => {
    const id = ownerRef.current;
    if (!id || (completed.current && !pendingSuccess.current) || pageHidden.current) return;
    if (movingRef.current) { pendingRecheck.current = true; return; }
    const targetDate = valuesRef.current.date;
    const request = ++generation.current;
    updateAvailability('checking');
    const current = () => mounted.current && generation.current === request &&
      ownerRef.current === id && valuesRef.current.date === targetDate &&
      useAuthStore.getState().authStatus === 'authenticated' &&
      useAuthStore.getState().user?.id === id;
    try {
      const { user: me, token, diaries } = await withCheckTimeout(async signal => {
        if (pendingSuccess.current) return { ...await verifyAccount(signal), diaries: [] };
        const { year, month } = monthParts(targetDate);
        return fetchVerifiedMonth(id, year, month, signal);
      });
      if (!current()) return;
      if (me.id !== id) { invalidateOwner(); return; }
      if (getAccessToken() !== token) throw new Error('Account changed');
      identityLockedRef.current = false;
      setIdentityLocked(false);
      setAccountUncertain(false);
      setPageSuspended(false);
      suspendedRef.current = false;
      if (pendingSuccess.current) {
        updateAvailability('occupied');
        setCompletionReady(true);
        return;
      }
      if (settledConflict.current) {
        updateAvailability('occupied');
        return;
      }
      if (diaries.some(diary => diary.date === targetDate)) {
        occupiedRef.current = true;
        if (!clearDiaryDraft(id, targetDate)) warnStorage();
        updateAvailability('occupied');
        return;
      }
      occupiedRef.current = false;
      if (!initializedRef.current) {
        const result = readDiaryDraft(id, targetDate);
        if (!result.ok) warnStorage();
        else if (result.draft) {
          const restoredValues = { date: targetDate, content: result.draft.content, privacy: result.draft.status };
          lastSaved.current = restoredValues;
          updateValues(restoredValues);
          setRestored(true);
        }
        initializedRef.current = true;
        setInitialized(true);
      }
      updateAvailability('ready');
    } catch {
      if (current()) updateAvailability('error');
    }
  }, [invalidateOwner, updateAvailability, updateValues, warnStorage]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++generation.current; };
  }, []);

  useEffect(() => {
    ++generation.current;
    ++contextEpoch.current;
    ownerRef.current = userId;
    lastSaved.current = null;
    setOwner(userId);
    initializedRef.current = false;
    setInitialized(false);
    completed.current = false;
    pendingSuccess.current = false;
    settledConflict.current = false;
    setCompletionReady(false);
    occupiedRef.current = false;
    suspendedRef.current = false;
    identityLockedRef.current = false;
    setIdentityLocked(false);
    setAccountUncertain(false);
    skipWarning.current = false;
    movingRef.current = false;
    pendingRecheck.current = false;
    setMoving(false);
    setRestored(false);
    setNotice(null);
    setSessionVersion(v => v + 1);
    updateValues({ date, content: '', privacy: defaultPrivacy });
    updateAvailability('checking');
    if (userId) void check();
    return () => { ++generation.current; };
  // A route date change begins a new form context. The privacy default is sampled at entry.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, date, check, updateAvailability, updateValues]);

  useEffect(() => {
    const recheck = () => { if (!document.hidden) void check(); };
    const onStorage = (event: StorageEvent) => {
      const id = ownerRef.current;
      if (!id) return;
      if (event.key === 'auth-storage' || event.key === 'am' || event.key === null) {
        if (event.key === null || (event.key === 'am' && !event.newValue)) {
          invalidateOwner();
          return;
        }
        if (event.key === 'auth-storage') {
          try {
            const stored = JSON.parse(event.newValue ?? 'null') as { state?: { user?: { id?: string } } } | null;
            if (stored?.state?.user?.id !== id) { invalidateOwner(); return; }
          } catch { invalidateOwner(); return; }
        }
        identityLockedRef.current = true;
        setIdentityLocked(true);
        setAccountUncertain(true);
        suspendedRef.current = true;
        void check();
        return;
      }
      if (movingTarget.current && event.newValue === null &&
        event.key === diaryDraftKey(id, movingTarget.current.date)) {
        movingTarget.current.invalidated = true;
      }
      if (event.key === diaryDraftKey(id, valuesRef.current.date)) {
        if (event.newValue === null) {
          // Do not accept edits until a fresh check establishes whether the date was written.
          suspendedRef.current = true;
          identityLockedRef.current = true;
          setIdentityLocked(true);
          void check();
        }
      }
    };
    const onSettled = (event: Event) => {
      const detail = (event as CustomEvent<{ userId: string; date: string }>).detail;
      if (!detail || detail.userId !== ownerRef.current || completed.current) return;
      if (movingTarget.current?.date === detail.date) movingTarget.current.invalidated = true;
      if (detail.date !== valuesRef.current.date) return;
      // A previous request settled in this document after this form was reopened.
      if (movingRef.current) pendingRecheck.current = true;
      else ++generation.current;
      settledConflict.current = true;
      occupiedRef.current = true;
      suspendedRef.current = true;
      updateAvailability('occupied');
      if (identityLockedRef.current) void check();
    };
    const onLogout = (event: Event) => {
      const id = (event as CustomEvent<{ userId?: string }>).detail?.userId;
      if (id && id === ownerRef.current) invalidateOwner();
    };
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      pageHidden.current = true;
      ++generation.current;
      ++contextEpoch.current;
      ownerRef.current = undefined;
      initializedRef.current = false;
      identityLockedRef.current = true;
      skipWarning.current = true;
      pendingSuccess.current = false;
      settledConflict.current = false;
      setCompletionReady(false);
      movingRef.current = false;
      pendingRecheck.current = false;
      // Remove private content from the DOM before the browser snapshots it.
      flushSync(() => {
        setPageSuspended(true);
        setOwner(undefined);
        setInitialized(false);
        setIdentityLocked(true);
        setMoving(false);
        setRestored(false);
        setNotice(null);
        setSessionVersion(v => v + 1);
        updateValues({ date: valuesRef.current.date, content: '', privacy: 'PUBLIC' });
        updateAvailability('checking');
      });
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        pageHidden.current = false;
        completed.current = false;
        skipWarning.current = false;
        const auth = useAuthStore.getState();
        const id = auth.authStatus === 'authenticated' ? auth.user?.id : undefined;
        ownerRef.current = id;
        setOwner(id);
        if (!id) { invalidateOwner(); return; }
      }
      recheck();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('storage', onStorage);
    window.addEventListener('diary-draft-date-settled', onSettled);
    window.addEventListener('diary-drafts-logout', onLogout);
    return () => {
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('diary-draft-date-settled', onSettled);
      window.removeEventListener('diary-drafts-logout', onLogout);
    };
  }, [check, invalidateOwner, updateAvailability, updateValues]);

  const change = useCallback((patch: Partial<Pick<FormValues, 'content' | 'privacy'>>) => {
    if (!initializedRef.current || completed.current || movingRef.current ||
      occupiedRef.current || identityLockedRef.current || suspendedRef.current || !ownerRef.current) return;
    const previous = valuesRef.current;
    const next = { ...previous, ...patch };
    if (next.content.length > 500) next.content = next.content.slice(0, 500);
    updateValues(next);
    // An empty tab changing visibility must not delete another tab's draft.
    if (!previous.content && !next.content) return;
    if (!saveDiaryDraft(ownerRef.current, next.date, next.content, next.privacy)) warnStorage();
    else lastSaved.current = next.content ? next : null;
  }, [updateValues, warnStorage]);

  const changeDate = useCallback(async (target: string) => {
    const id = ownerRef.current;
    const source = valuesRef.current;
    if (!id || target === source.date || movingRef.current || completed.current ||
      availabilityRef.current === 'checking' || availabilityRef.current === 'error') return false;
    movingRef.current = true;
    movingTarget.current = { date: target, invalidated: false };
    setMoving(true);
    const request = ++generation.current;
    const current = () => mounted.current && generation.current === request &&
      ownerRef.current === id && useAuthStore.getState().user?.id === id;
    try {
      const { user: me, token, diaries } = await withCheckTimeout(async signal => {
        const { year, month } = monthParts(target);
        return fetchVerifiedMonth(id, year, month, signal);
      });
      if (!current()) return false;
      if (me.id !== id) { invalidateOwner(); return false; }
      if (getAccessToken() !== token) throw new Error('Account changed');
      if (movingTarget.current?.invalidated) {
        setNotice('선택한 날짜의 상태가 바뀌었어요. 다시 확인해 주세요.');
        return false;
      }
      if (diaries.some(diary => diary.date === target)) {
        clearDiaryDraft(id, target);
        setNotice('이미 작성한 날짜예요. 다른 날짜를 선택해 주세요.');
        return false;
      }
      const result = readDiaryDraft(id, target);
      if (!result.ok) { warnStorage(); return false; }
      if (source.content && result.draft) {
        setNotice('선택한 날짜에 임시저장된 내용이 있어요. 현재 내용을 보존했어요.');
        return false;
      }
      if (source.content) {
        const sourceDraft = readDiaryDraft(id, source.date);
        if (!sourceDraft.ok) { warnStorage(); return false; }
        if (!saveDiaryDraft(id, target, source.content, source.privacy)) {
          warnStorage(); return false;
        }
        // Compare with the last successful save, even if a later save failed.
        const saved = lastSaved.current;
        if (saved?.date === source.date && sourceDraft.draft?.content === saved.content &&
          sourceDraft.draft.status === saved.privacy && !clearDiaryDraft(id, source.date)) warnStorage();
      }
      const next = source.content ? { ...source, date: target } : result.draft
        ? { date: target, content: result.draft.content, privacy: result.draft.status }
        : { ...source, date: target };
      ++contextEpoch.current;
      lastSaved.current = next.content ? next : null;
      updateValues(next);
      initializedRef.current = true;
      setInitialized(true);
      occupiedRef.current = false;
      // The old date may have been removed in another tab while moving.
      // The destination was verified and saved above, so it can accept edits.
      if (!identityLockedRef.current) suspendedRef.current = false;
      settledConflict.current = false;
      setRestored(!source.content && !!result.draft);
      if (!source.content && result.draft) setNotice(null);
      updateAvailability('ready');
      return true;
    } catch {
      if (current()) setNotice('작성된 날짜를 확인하지 못했어요. 다시 시도해 주세요.');
      return false;
    } finally {
      if (generation.current === request) {
        movingTarget.current = null;
        movingRef.current = false;
        setMoving(false);
        if (pendingRecheck.current) {
          pendingRecheck.current = false;
          void check();
        }
      }
    }
  }, [check, invalidateOwner, updateAvailability, updateValues, warnStorage]);

  const loadMonth = useCallback(async (year: number, month: number, signal: AbortSignal) => {
    const id = ownerRef.current;
    const date = valuesRef.current.date;
    const epoch = contextEpoch.current;
    if (!id || pageHidden.current) throw new Error('Account unavailable');
    const result = await withCheckTimeout(inner => fetchVerifiedMonth(id, year, month, inner), signal);
    if (signal.aborted || !mounted.current || ownerRef.current !== id ||
      contextEpoch.current !== epoch || valuesRef.current.date !== date ||
      useAuthStore.getState().authStatus !== 'authenticated' ||
      useAuthStore.getState().user?.id !== id) throw new Error('Verification canceled');
    if (result.user.id !== id) { invalidateOwner(); throw new Error('Account changed'); }
    if (getAccessToken() !== result.token) throw new Error('Account changed');
    // A fresh calendar response can also reveal that the current date was written elsewhere.
    if (result.diaries.some(diary => diary.date === date)) {
      if (movingRef.current) pendingRecheck.current = true;
      else ++generation.current;
      occupiedRef.current = true;
      suspendedRef.current = true;
      if (!clearDiaryDraft(id, date)) warnStorage();
      updateAvailability('occupied');
      // The calendar superseded an in-flight check. Reverify if that check
      // was responsible for unlocking the form after a storage change.
      if (!movingRef.current && identityLockedRef.current) void check();
    }
    return result.diaries;
  }, [check, invalidateOwner, updateAvailability, warnStorage]);

  const isSameContext = useCallback((id: string, target: string) =>
    mounted.current && ownerRef.current === id && valuesRef.current.date === target &&
    useAuthStore.getState().authStatus === 'authenticated' &&
    useAuthStore.getState().user?.id === id && !completed.current, []);
  const isCurrent = useCallback((id: string, target: string) =>
    isSameContext(id, target) && !identityLockedRef.current, [isSameContext]);
  const finish = useCallback((id: string, target: string, sameSession: boolean) => {
    const active = sameSession && isSameContext(id, target);
    if (!clearDiaryDraft(id, target) && active) warnStorage();
    if (!active) {
      notifySettledDate(id, target);
      return false;
    }
    completed.current = true;
    skipWarning.current = true;
    ++generation.current;
    occupiedRef.current = true;
    updateValues({ ...valuesRef.current, content: '' });
    if (identityLockedRef.current) {
      pendingSuccess.current = true;
      void check();
      return false;
    }
    updateAvailability('occupied');
    return true;
  }, [check, isSameContext, updateAvailability, updateValues, warnStorage]);
  const depart = useCallback(() => {
    ++contextEpoch.current;
    completed.current = true;
    skipWarning.current = true;
    ++generation.current;
    setSessionVersion(v => v + 1);
  }, []);
  const markOccupied = useCallback((id: string, target: string, sameSession: boolean) => {
    const active = sameSession && isSameContext(id, target);
    if (!clearDiaryDraft(id, target) && active) warnStorage();
    if (!active) {
      notifySettledDate(id, target);
      return;
    }
    ++generation.current;
    settledConflict.current = true;
    occupiedRef.current = true;
    updateAvailability('occupied');
    if (identityLockedRef.current) void check();
  }, [check, isSameContext, updateAvailability, warnStorage]);

  return {
    ...values, userId, ownerMatches: !!userId && owner === userId,
    availability, initialized, moving, notice, restored, sessionVersion, identityLocked, pageSuspended, accountUncertain, completionReady,
    occupied: occupiedRef.current,
    change, changeDate, loadMonth, retry: check, isCurrent, isSameContext, finish, markOccupied, depart, skipWarning, invalidateAccount: invalidateOwner,
    setNotice,
  };
};
