'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

type Options = {
  date: string;
  dirty: boolean;
  hasPhotos: boolean;
  modalOpen: boolean;
  modalLocked: boolean;
  closeModal: () => void;
  onLeave: () => void;
  skipWarning: { current: boolean };
};

type NavigationEntry = { index: number; sameDocument: boolean; url?: string };

// A direct-entry guard whose original entry was replaced by Home.
let lastHomeGuardId: string | null = null;

const previousNavigation = (): 'same-document' | 'document' | 'none' => {
  const navigation = (window as Window & {
    navigation?: { currentEntry?: NavigationEntry; entries?: () => NavigationEntry[] };
  }).navigation;
  const index = navigation?.currentEntry?.index;
  if (typeof index === 'number' && navigation?.entries) {
    const entries = navigation.entries();
    const previous = entries.find(entry => entry.index === index - 1);
    if (previous) return previous.sameDocument ? 'same-document' : 'document';
    // Entries from another origin are not exposed by the Navigation API.
    return window.history.length > entries.length ? 'document' : 'none';
  }
  return window.history.length > 1 ? 'same-document' : 'none';
};

export const useDiaryLeaveGuard = ({ date, dirty, hasPhotos, modalOpen, modalLocked, closeModal, onLeave, skipWarning }: Options) => {
  const router = useRouter();
  const guard = useRef<string | null>(null);
  const hadPrevious = useRef(false);
  const previousDocument = useRef(false);
  const leaving = useRef(false);
  const closingGuard = useRef(false);
  const latest = useRef({ date, dirty, hasPhotos, modalOpen, modalLocked, closeModal, onLeave });
  latest.current = { date, dirty, hasPhotos, modalOpen, modalLocked, closeModal, onLeave };

  const confirmLeave = useCallback(() => {
    const current = latest.current;
    if (!current.dirty || skipWarning.current) return true;
    return window.confirm('일기 작성을 나갈까요?' + (current.hasPhotos ? '\n첨부한 사진은 다시 선택해야 해요.' : ''));
  }, [skipWarning]);

  useEffect(() => {
    if (skipWarning.current || guard.current) return;
    let existing = window.history.state?.diaryDraftGuard;
    if (typeof existing === 'string' && existing === lastHomeGuardId) existing = undefined;
    const previous = previousNavigation();
    // A direct-entry guard may now sit ahead of the home page after Forward.
    // Pair it with a fresh origin so the next Back can be guarded normally.
    if (typeof existing === 'string' && window.history.state?.diaryDraftHasPrevious !== true && previous === 'same-document') {
      const navigation = (window as Window & {
        navigation?: { currentEntry?: NavigationEntry; entries?: () => NavigationEntry[] };
      }).navigation;
      const index = navigation?.currentEntry?.index;
      const prior = navigation?.entries?.().find(entry => entry.index === (index ?? 0) - 1);
      if (prior?.url && new URL(prior.url).pathname === '/') existing = undefined;
    }
    if (typeof existing !== 'string' && !modalOpen && (!dirty || previous === 'document')) return;
    const id = typeof existing === 'string' ? existing : `diary-${Date.now()}-${Math.random()}`;
    guard.current = id;
    hadPrevious.current = typeof existing === 'string'
      ? window.history.state?.diaryDraftHasPrevious === true : previous !== 'none';
    previousDocument.current = typeof existing === 'string'
      ? window.history.state?.diaryDraftPreviousDocument === true : previous === 'document';
    if (existing !== id) {
      window.history.replaceState({ ...window.history.state, diaryDraftGuard: undefined, diaryDraftOrigin: id }, '');
      window.history.pushState({
        ...window.history.state, diaryDraftOrigin: undefined, diaryDraftGuard: id,
        diaryDraftHasPrevious: hadPrevious.current, diaryDraftPreviousDocument: previousDocument.current,
      }, '');
    }
  }, [dirty, modalOpen, skipWarning]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!latest.current.dirty || skipWarning.current || leaving.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const pop = (event: PopStateEvent) => {
      if (!guard.current || window.history.state?.diaryDraftGuard === guard.current) return;
      const id = guard.current;
      if (window.history.state?.diaryDraftOrigin !== id) {
        guard.current = null;
        return;
      }
      guard.current = null;
      if ((leaving.current || skipWarning.current) && !closingGuard.current) return;
      // The guard entry is on the same document. Let the next pop reach Next
      // only after the user has confirmed leaving.
      event.stopImmediatePropagation();
      const current = latest.current;
      const alignDate = () => {
        const path = `/diary/new/${current.date}`;
        if (window.location.pathname !== path) {
          window.history.replaceState({ ...window.history.state, diaryDraftGuard: undefined, diaryDraftOrigin: id }, '', path);
        }
      };
      const stay = () => {
        alignDate();
        guard.current = id;
        window.history.pushState({
          ...window.history.state, diaryDraftOrigin: undefined, diaryDraftGuard: id, diaryDraftHasPrevious: hadPrevious.current,
          diaryDraftPreviousDocument: previousDocument.current,
        }, '');
      };
      if (closingGuard.current) {
        closingGuard.current = false;
        alignDate();
        if (hadPrevious.current) window.history.back();
        else {
          lastHomeGuardId = id;
          router.replace('/');
        }
        return;
      }
      if (current.modalOpen) {
        if (!current.modalLocked) current.closeModal();
        stay();
        return;
      }
      if (previousDocument.current) {
        // Keep the form URL correct if beforeunload cancels the next navigation.
        alignDate();
        window.history.back();
        return;
      }
      if (!confirmLeave()) { stay(); return; }
      alignDate();
      leaving.current = true;
      current.onLeave();
      if (!hadPrevious.current) {
        lastHomeGuardId = id;
        router.replace('/');
      } else window.history.back();
    };
    const pageShow = (event: PageTransitionEvent) => {
      if (event.persisted) leaving.current = false;
    };
    window.addEventListener('pageshow', pageShow);
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('popstate', pop, true);
    return () => {
      window.removeEventListener('pageshow', pageShow);
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('popstate', pop, true);
    };
  }, [confirmLeave, router, skipWarning]);

  const close = useCallback(() => {
    if (leaving.current || latest.current.modalLocked || !confirmLeave()) return;
    leaving.current = true;
    latest.current.onLeave();
    if (guard.current && window.history.state?.diaryDraftGuard === guard.current) {
      // Visit the form entry to align its URL before leaving it behind.
      closingGuard.current = true;
      window.history.back();
    } else if (previousNavigation() === 'none') {
      router.replace('/');
    } else {
      router.back();
    }
  }, [confirmLeave, router]);

  return close;
};
