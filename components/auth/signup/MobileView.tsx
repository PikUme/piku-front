'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { ChevronLeft, ChevronRight, Eye, EyeOff, X } from 'lucide-react';
import { AuthFormProps } from '@/types/auth';
import { FixedCharacter } from '@/lib/api/character';
import { useSignupCharacters } from '@/lib/api/useSignupCharacters';
import { termsOfService } from '@/lib/policies/terms';
import { privacyPolicy } from '@/lib/policies/privacy';
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { characterName } from '@/lib/utils/characterName';

type Step = 'email' | 'code' | 'password' | 'nickname' | 'agreements' | 'character';
type AnswerStep = Exclude<Step, 'code' | 'character'>;
type EditingState = { target: AnswerStep; returnStep: Step; completed: AnswerStep[]; value: string; agreements: AuthFormProps['agreements'] };
export type MobileProgress = { step: Step; completed: AnswerStep[]; editing?: EditingState | null; historySteps?: Step[]; historyIndex?: number };
const order: Step[] = ['email', 'code', 'password', 'nickname', 'agreements', 'character'];
const answerOrder: AnswerStep[] = ['email', 'password', 'nickname', 'agreements'];
const labels: Record<AnswerStep, string> = {
  email: '이메일', password: '비밀번호', nickname: '닉네임', agreements: '약관 동의',
};
const titles: Record<Step, string> = {
  email: '이메일을 입력해 주세요', code: '인증번호를 입력해 주세요',
  password: '비밀번호를 설정해 주세요', nickname: '닉네임을 입력해 주세요',
  agreements: '약관에 동의해 주세요', character: '캐릭터를 선택해 주세요',
};
const inputClass = 'w-full min-w-0 h-[52px] border-0 border-b border-gray-700 dark:border-gray-300 bg-transparent px-0 text-[20px] text-gray-950 dark:text-white outline-none focus:border-b-2 focus:border-black dark:focus:border-white';
const primaryClass = 'w-full min-h-[52px] rounded-xl bg-black text-white dark:bg-white dark:text-black text-base font-semibold disabled:bg-gray-100 disabled:text-gray-500 dark:disabled:bg-gray-800 dark:disabled:text-gray-400 disabled:cursor-not-allowed';
const secondaryClass = 'min-h-11 text-sm font-medium underline underline-offset-4 text-gray-700 dark:text-gray-300 disabled:opacity-50';

interface MobileViewProps extends Omit<AuthFormProps, 'handleSubmit' | 'handleVerifyCode' | 'emailDomains' | 'canReserveNickname'> {
  message: string;
  onClearMessage: () => void;
  onMobileSubmit: (character: FixedCharacter) => void;
  onCharacterSelected: (character: FixedCharacter) => void;
  isSubmitting: boolean;
  isNicknameReservedFor: (nickname: string) => boolean;
  isNicknameReservedNow: () => boolean;
  isEmailVerifiedNow: () => boolean;
  restoreNicknameReservation: (nickname: string) => void;
  onCodeComplete: (code: string) => void;
  mobilePasswordError: string;
  validateMobilePassword: (password: string) => string;
  resumeProgress: MobileProgress | null;
  initialEmailDraft: string;
  onEmailDraftChange: (draft: string) => void;
  onProgress: (progress: MobileProgress) => void;
}

function AgreementsSheet({ agreements, errors, isSubmitting, onChange, onChangeAll, onClose, onNext }: {
  errors?: AuthFormProps['errors'];
  isSubmitting: boolean;
  agreements: AuthFormProps['agreements'];
  onChange: AuthFormProps['handleAgreementChange'];
  onChangeAll: AuthFormProps['handleAgreeAllChange'];
  onClose: () => void;
  onNext: () => void;
}) {
  useBodyScrollLock(true);
  const [detail, setDetail] = useState<'terms' | 'privacy' | null>(null);
  const detailTrigger = useRef<'terms' | 'privacy' | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const detailButtons = useRef<Partial<Record<'terms' | 'privacy', HTMLButtonElement | null>>>({});
  const close = () => { if (detail) setDetail(null); else onClose(); };
  const dialogRef = useDialogFocus<HTMLElement>(close);
  useLayoutEffect(() => {
    if (detail) detailHeading.current?.focus();
    else if (detailTrigger.current) {
      detailButtons.current[detailTrigger.current]?.focus();
      detailTrigger.current = null;
    }
  }, [detail]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={close}>
      <section ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="signup-policy-title" onClick={event => event.stopPropagation()}
        className="flex max-h-[85dvh] w-full max-w-[480px] flex-col rounded-t-2xl bg-white px-6 pt-6 pb-[max(24px,env(safe-area-inset-bottom))] dark:bg-gray-950">
        <div className="flex shrink-0 items-center justify-between gap-3">
          <h2 ref={detailHeading} tabIndex={-1} id="signup-policy-title" className="text-2xl font-bold leading-8">{detail === 'terms' ? '이용약관' : detail === 'privacy' ? '개인정보 처리방침' : titles.agreements}</h2>
          <button type="button" className="min-h-11 min-w-11" aria-label="약관 닫기" onClick={close}><X size={22} className="mx-auto" /></button>
        </div>
        {detail ? <>
          <div tabIndex={0} role="region" aria-label="약관 본문" className="my-4 min-h-0 overflow-y-auto whitespace-pre-wrap text-sm leading-6 text-gray-700 dark:text-gray-300">
            {detail === 'terms' ? termsOfService : privacyPolicy}
          </div>
          <button type="button" disabled={isSubmitting} className={primaryClass} onClick={() => {
            onChange({ target: { name: detail, checked: true } } as React.ChangeEvent<HTMLInputElement>);
            setDetail(null);
          }}>동의</button>
        </> : <>
          <div className="my-4 min-h-0 space-y-2 overflow-y-auto">
            <label className="flex min-h-12 items-center gap-3 border-b border-gray-200 dark:border-gray-700">
              <input type="checkbox" disabled={isSubmitting} checked={agreements.terms && agreements.privacy} onChange={onChangeAll} className="h-5 w-5 accent-black" /> 모두 동의
            </label>
            {(['terms', 'privacy'] as const).map(name => <div key={name} className="flex min-h-12 items-center justify-between gap-2">
              <label className="flex items-center gap-3"><input type="checkbox" disabled={isSubmitting} aria-label={name === 'terms' ? '이용약관 동의' : '개인정보 처리방침 동의'} checked={agreements[name]} onChange={onChange} name={name} className="h-5 w-5 accent-black" />
                {name === 'terms' ? '이용약관 동의' : '개인정보 처리방침 동의'} <span className="text-xs text-gray-500 dark:text-gray-400">필수</span></label>
              <button ref={element => { detailButtons.current[name] = element; }} type="button" disabled={isSubmitting} className={secondaryClass} aria-label={name === 'terms' ? '이용약관 보기' : '개인정보 처리방침 보기'} onClick={() => { detailTrigger.current = name; setDetail(name); }}>보기</button>
            </div>)}
            {(['terms', 'privacy'] as const).map(name => errors?.[name] && <p key={name} role="alert" className="text-sm text-red-500">{name === 'terms' ? '이용약관' : '개인정보 처리방침'}: {errors[name]}</p>)}
          </div>
          <button type="button" className={`${primaryClass} shrink-0`} disabled={isSubmitting || !agreements.terms || !agreements.privacy} onClick={onNext}>다음</button>
        </>}
      </section>
    </div>
  );
}

function MobileView({
  handleChange, values, isLoading, isEmailVerified, isVerificationSent,
  handleSendVerification, verificationMessage, agreements,
  handleAgreementChange, handleAgreeAllChange, errors, isSendingVerification, isVerifyingCode,
  resendSeconds = 0, codeSeconds, handleReserveNickname, isReservingNickname,
  isNicknameReserved, isNicknameReservedFor, isNicknameReservedNow, isEmailVerifiedNow, restoreNicknameReservation, nicknameReservationError, isReservationUncertain,
  message, onClearMessage, mobilePasswordError, resumeProgress, onProgress, initialEmailDraft, onEmailDraftChange, isSubmitting, onCodeComplete, onMobileSubmit, onCharacterSelected, validateMobilePassword,
}: MobileViewProps) {
  const validAnswer = (answer: AnswerStep, previous?: EditingState) => {
    if (answer === 'email') return isEmailVerifiedNow() && !errors?.email;
    if (answer === 'password') {
      const password = previous?.target === 'password' ? previous.value : values.password;
      return Boolean(password && !validateMobilePassword(password));
    }
    if (answer === 'nickname') {
      const nickname = previous?.target === 'nickname' ? previous.value : values.nickname;
      return Boolean(nickname.trim() && (previous?.target === 'nickname'
        ? isNicknameReservedFor(nickname) : isNicknameReservedNow()));
    }
    const agreement = previous?.target === 'agreements' ? previous.agreements : agreements;
    return agreement.terms && agreement.privacy;
  };
  const safeStep = (target: Step, previous?: EditingState): Step => {
    if (!validAnswer('email')) return target === 'code' && isVerificationSent && !isEmailVerified ? 'code' : 'email';
    if (target === 'code') return 'email';
    const index = order.indexOf(target);
    for (const answer of ['password', 'nickname', 'agreements'] as const) {
      if (index > order.indexOf(answer) && !validAnswer(answer, previous)) return answer;
    }
    return target;
  };
  const [step, setStep] = useState<Step>(() => isEmailVerified
    ? safeStep(resumeProgress?.step ?? 'password')
    : resumeProgress?.step === 'code' && isVerificationSent ? 'code' : 'email');
  const [completed, setCompleted] = useState<AnswerStep[]>(() => isEmailVerified
    ? (resumeProgress?.completed ?? ['email']).filter(item => validAnswer(item))
    : []);
  const [emailDraft, setEmailDraftState] = useState(initialEmailDraft);
  const setEmailDraft = (draft: string) => {
    setEmailDraftState(draft);
    onEmailDraftChange(draft);
  };
  const [localError, setLocalError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const characterQuery = useSignupCharacters(step === 'character');
  const characters = characterQuery.data ?? [];
  const characterError = characterQuery.isError;
  const charactersReady = characterQuery.isSuccess;
  const [keyboardInset, setKeyboardInset] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const emailFeedbackId = useId();
  const emailFeedback = emailDraft && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailDraft.trim())
    ? '유효한 이메일 형식이 아닙니다.'
    : emailDraft === values.email ? errors?.email || '' : '';
  const sendIntent = useRef(false);
  const awaitingCode = useRef(false);
  const initialized = useRef(false);
  const flowId = useRef<string | null>(null);
  const restoringSnapshot = useRef(!isEmailVerified && !initialEmailDraft && !resumeProgress);
  const editing = useRef<EditingState | null>(resumeProgress?.editing ?? null);
  const historySteps = useRef<Step[]>(resumeProgress?.historySteps ?? [step]);
  const historyIndex = useRef(resumeProgress?.historyIndex ?? 0);
  const recovering = useRef(false);
  const stepRef = useRef(step);
  stepRef.current = step;

  useEffect(() => {
    // 완료 복귀 판정에 필요한 흐름 ID와 목적지는 부모가 읽을 때까지 보존한다.
    const state = window.history.state;
    const previousFlow = state?.pikumeSignupFlow as string | undefined;
    let completedFlow = false;
    try { completedFlow = Boolean(previousFlow && sessionStorage.getItem('pikume:signup-completed-flow:v1') === previousFlow); } catch { /* Storage is optional. */ }
    if (state?.pikumeSignupDestination === '/feed' || state?.pikumeSignupDestination === '/login' || completedFlow) {
      flowId.current = previousFlow ?? null;
      return;
    }
    // 미완료 새로고침은 이전 문서의 단계 이력을 상속하지 않는다.
    const existing = resumeProgress ? previousFlow : undefined;
    const id = existing || window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
    flowId.current = id;
    window.history.replaceState({ ...window.history.state, pikumeSignupFlow: id,
      pikumeSignupStep: stepRef.current, pikumeSignupIndex: historyIndex.current }, '', window.location.href);
  }, []);

  const navigate = (target: Step, replace = false, preserveMessage = false) => {
    restoringSnapshot.current = false;
    setLocalError('');
    setShowPassword(false);
    if (!preserveMessage) onClearMessage();
    const destination = safeStep(target);
    if (destination === 'email') setEmailDraft(values.email);
    setStep(destination);
    if (typeof window !== 'undefined') {
      const earlier = replace ? historySteps.current.lastIndexOf(destination, historyIndex.current - 1) : -1;
      if (earlier >= 0 && !recovering.current) {
        recovering.current = true;
        window.history.go(earlier - historyIndex.current);
        return;
      }
      if (replace) historySteps.current[historyIndex.current] = destination;
      else {
        historyIndex.current++;
        historySteps.current = [...historySteps.current.slice(0, historyIndex.current), destination];
      }
      const state = { ...window.history.state, pikumeSignupStep: destination, pikumeSignupIndex: historyIndex.current };
      if (replace) window.history.replaceState(state, '', window.location.href);
      else window.history.pushState(state, '', window.location.href);
    }
  };

  const cancelEdit = () => {
    const previous = editing.current;
    if (!previous) return false;
    editing.current = null;
    if (previous.target === 'email') setEmailDraft(previous.value);
    if (previous.target === 'password') handleChange('mobilePassword')({ target: { value: previous.value } });
    if (previous.target === 'nickname') {
      handleChange('nickname')({ target: { value: previous.value } });
      restoreNicknameReservation(previous.value);
    }
    if (previous.target === 'agreements') {
      for (const name of ['terms', 'privacy'] as const) {
        handleAgreementChange({ target: { name, checked: previous.agreements[name] } } as React.ChangeEvent<HTMLInputElement>);
      }
    }
    setCompleted(previous.completed);
    setLocalError('');
    setShowPassword(false);
    setStep(safeStep(previous.returnStep, previous));
    onClearMessage();
    return true;
  };

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      if (event.state?.pikumeSignupFlow && event.state.pikumeSignupFlow !== flowId.current) {
        // 이전 문서의 가입 단계는 현재 문서의 뒤로가기 대상으로 사용하지 않는다.
        recovering.current = false;
        editing.current = null;
        historySteps.current = ['email'];
        historyIndex.current = 0;
        window.history.replaceState({ ...event.state, pikumeSignupFlow: flowId.current,
          pikumeSignupStep: 'email', pikumeSignupIndex: 0 }, '', window.location.href);
        setEmailDraft(values.email);
        setStep('email');
        onProgress({ step: 'email', completed, editing: null, historySteps: ['email'], historyIndex: 0 });
        return;
      }
      const index = event.state?.pikumeSignupIndex;
      if (Number.isInteger(index) && index >= 0) historyIndex.current = index;
      const automaticRecovery = recovering.current;
      recovering.current = false;
      if (isSubmitting || isReservingNickname) {
        window.history.pushState({ ...event.state, pikumeSignupFlow: flowId.current, pikumeSignupStep: stepRef.current }, '', window.location.href);
        return;
      }
      if (cancelEdit()) return;
      const target = event.state?.pikumeSignupStep as Step | undefined;
      const next = target && order.includes(target) ? target : 'email';
      const destination = safeStep(next);
      if (destination === 'email') setEmailDraft(values.email);
      setStep(destination);
      setLocalError('');
      setShowPassword(false);
      if (!automaticRecovery) onClearMessage();
      onProgress({ step: destination, completed, editing: editing.current,
        historySteps: historySteps.current, historyIndex: historyIndex.current });
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [isEmailVerified, isSubmitting, isReservingNickname, onClearMessage, values, mobilePasswordError, agreements, isReservationUncertain, nicknameReservationError, isVerificationSent]);

  useEffect(() => { onProgress({ step, completed, editing: editing.current, historySteps: historySteps.current, historyIndex: historyIndex.current }); }, [step, completed, onProgress]);

  useEffect(() => {
    const viewport = window.visualViewport;
    const revealInput = () => {
      const inset = viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
      setKeyboardInset(inset);
      if (document.activeElement === inputRef.current) inputRef.current?.scrollIntoView?.({ block: 'nearest' });
    };
    viewport?.addEventListener('resize', revealInput);
    viewport?.addEventListener('scroll', revealInput);
    window.addEventListener('resize', revealInput);
    return () => {
      viewport?.removeEventListener('resize', revealInput);
      viewport?.removeEventListener('scroll', revealInput);
      window.removeEventListener('resize', revealInput);
    };
  }, []);

  useEffect(() => {
    if (step === 'email' || step === 'code' || step === 'password' || step === 'nickname') {
      const input = inputRef.current;
      if (input) {
        input.focus({ preventScroll: true });
        input.scrollIntoView?.({ block: 'nearest' });
      }
    }
  }, [step]);

  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true;
      return;
    }
    if (isEmailVerified) {
      setCompleted(previous => previous.includes('email') ? previous : [...previous, 'email']);
      if (stepRef.current === 'email' && restoringSnapshot.current) navigate('password', true);
      if (stepRef.current === 'code') {
        const next = order.find(item => item !== 'email' && item !== 'code' && !completed.includes(item as AnswerStep));
        navigate(safeStep(next ?? 'character'));
      }
    } else if (!['email', 'code'].includes(stepRef.current)) {
      editing.current = null;
      setCompleted(previous => previous.filter(item => item !== 'email'));
      navigate('email', true, true);
    }
  // Authentication changes can also result from expiry or a rejected signup.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEmailVerified]);

  useEffect(() => {
    if (step === 'character' && nicknameReservationError) {
      setCompleted(previous => previous.filter(item => item !== 'nickname'));
      navigate('nickname', true, true);
    } else if (step === 'character' && (errors?.terms || errors?.privacy)) {
      setCompleted(previous => previous.filter(item => item !== 'agreements'));
      navigate('agreements', true, true);
    } else if ((step === 'character' || step === 'code' || step === 'nickname') && errors?.email) {
      editing.current = null;
      setEmailDraft(values.email);
      navigate('email', true, true);
    }
  // Recover the relevant field after a server rejection.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nicknameReservationError, errors?.email, errors?.terms, errors?.privacy, step]);

  useEffect(() => {
    if (sendIntent.current && values.email === emailDraft) {
      sendIntent.current = false;
      handleSendVerification();
    }
  }, [values.email, emailDraft, handleSendVerification]);

  useEffect(() => {
    if (awaitingCode.current && isVerificationSent && !isSendingVerification) {
      awaitingCode.current = false;
      navigate('code');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVerificationSent, isSendingVerification]);

  const finish = (finished: AnswerStep) => {
    if (editing.current?.target === finished) {
      const previous = editing.current;
      editing.current = null;
      setCompleted(previous.completed);
      if (window.history.state?.pikumeSignupStep === step) {
        window.history.back();
      } else {
        navigate(safeStep(previous.returnStep), true);
      }
      return;
    }
    const nextCompleted = [...new Set([...completed, finished])];
    setCompleted(nextCompleted);
    const next = order.slice(order.indexOf(finished) + 1).find(item => item !== 'code' && !nextCompleted.includes(item as AnswerStep))
      ?? order.find(item => item !== 'code' && !nextCompleted.includes(item as AnswerStep));
    navigate(safeStep(next ?? 'character'));
  };
  const submitEmail = () => {
    const email = emailDraft.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setLocalError('유효한 이메일 형식이 아닙니다.');
      return;
    }
    if (email === values.email && isEmailVerified && !errors?.email) {
      if (editing.current?.target === 'email') { finish('email'); return; }
      const nextCompleted = [...new Set([...completed, 'email' as const])];
      setCompleted(nextCompleted);
      navigate(safeStep(order.find(item => item !== 'code' && !nextCompleted.includes(item as AnswerStep)) ?? 'character'));
      return;
    }
    setEmailDraft(email);
    if (email === values.email && isVerificationSent && !errors?.email) {
      editing.current = null;
      navigate('code');
      return;
    }
    editing.current = null;
    awaitingCode.current = true;
    if (email !== values.email || errors?.email) {
      setCompleted(previous => previous.filter(item => item !== 'email'));
      sendIntent.current = true;
      handleChange('email')({ target: { value: email } });
    } else {
      handleSendVerification();
    }
  };
  const canChangePendingEmail = step === 'email' && emailDraft.trim() !== values.email
    && isVerifyingCode;
  const verificationCode = values.verificationCode ?? '';
  const canSubmitCode = isVerificationSent && !isEmailVerified && /^\d{6}$/.test(verificationCode);
  const submitCurrent = () => {
    if (disabled) return;
    if (step === 'email') submitEmail();
    if (step === 'code' && canSubmitCode) {
      onCodeComplete(verificationCode);
    }
    if (step === 'password') {
      if (!values.password || mobilePasswordError) {
        setLocalError(mobilePasswordError || '비밀번호를 입력해주세요.');
        return;
      }
      finish('password');
    }
    if (step === 'nickname') {
      if (!values.nickname.trim()) { setLocalError('닉네임을 입력해주세요.'); return; }
      if (!isNicknameReservedNow()) return;
      finish('nickname');
    }
    if (step === 'agreements' && agreements.terms && agreements.privacy) finish('agreements');
    if (step === 'character') {
      const destination = safeStep('character');
      if (destination !== 'character') { navigate(destination, true, true); return; }
      if (canSubmit && selected) onMobileSubmit(selected);
    }
  };
  const back = () => {
    if (step === 'email' && !editing.current) return;
    if (!window.history.state?.pikumeSignupStep && cancelEdit()) return;
    if (historyIndex.current > 0 && window.history.state?.pikumeSignupFlow === flowId.current &&
        window.history.state?.pikumeSignupStep === step) window.history.back();
    else navigate(order[Math.max(0, order.indexOf(step as AnswerStep) - 1)] ?? 'email', true);
  };
  const edit = (target: AnswerStep) => {
    if (isSubmitting || editing.current) return;
    editing.current = {
      target, returnStep: step, completed: [...completed], agreements: { ...agreements },
      value: target === 'email' ? values.email : target === 'password' ? values.password : values.nickname,
    };
    if (target === 'email') setEmailDraft(values.email);
    setCompleted(previous => previous.filter(item => item !== target));
    navigate(target);
  };
  const answer = (item: AnswerStep) => {
    if (item === 'email') return values.email;
    if (item === 'password') return '••••••••';
    if (item === 'nickname') return values.nickname;
    if (item === 'agreements') return '동의 완료';
    return '';
  };
  const selected = characters.find(character => String(character.id) === values.character);
  const canSubmit = safeStep('character') === 'character' && charactersReady && Boolean(selected);
  useEffect(() => {
    if (step !== 'character') return;
    const destination = safeStep('character');
    if (destination !== 'character') navigate(destination, true, true);
  // Recheck prerequisites when answers change through history or the desktop form.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, isEmailVerified, values.password, values.nickname, agreements, isReservationUncertain, nicknameReservationError, errors?.email]);
  useEffect(() => {
    if ((step === 'agreements' || step === 'character') && !isNicknameReserved) {
      editing.current = null;
      setCompleted(previous => previous.filter(item => item !== 'nickname'));
      navigate('nickname', true, true);
    }
  // A reservation can expire while a later step or the agreement sheet is open.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, isNicknameReserved]);
  const disabled = Boolean(isLoading && !canChangePendingEmail
    || (step === 'email' && (!emailDraft.trim() || resendSeconds > 0 && emailDraft.trim() === values.email && !isEmailVerified && !isVerificationSent))
    || (step === 'password' && (!values.password || !!mobilePasswordError))
    || (step === 'nickname' && (!values.nickname.trim() || !isNicknameReserved || !!isReservationUncertain || !!nicknameReservationError))
    || (step === 'agreements' && (!agreements.terms || !agreements.privacy))
    || (step === 'character' && !canSubmit));

  return (
    <section className="mx-auto flex min-h-[100dvh] w-full max-w-[420px] flex-col px-6 max-[359px]:px-5 pt-[max(12px,env(safe-area-inset-top))] pb-[max(16px,env(safe-area-inset-bottom))] text-gray-950 dark:text-white">
      <header className="mb-6 flex h-11 shrink-0 items-center">
        {step === 'email' && !editing.current ? (
          <Link href="/" aria-label="뒤로 가기" className="-ml-2 flex h-11 w-11 items-center justify-center"><ChevronLeft size={24} /></Link>
        ) : (
          <button type="button" aria-label="뒤로 가기" disabled={isSubmitting || isReservingNickname} onClick={back} className="-ml-2 flex h-11 w-11 items-center justify-center"><ChevronLeft size={24} /></button>
        )}
      </header>
      <div className="min-w-0 flex-1">
        {(
          <>
            <h1 className="text-[24px] font-bold leading-8">{step === 'agreements' ? '가입 정보' : titles[step]}</h1>
            <form className="mt-6" onSubmit={event => { event.preventDefault(); submitCurrent(); }}>
              {step === 'email' && <input ref={inputRef} aria-label="이메일" aria-invalid={Boolean(emailFeedback)} aria-describedby={emailFeedback ? emailFeedbackId : undefined} type="email" disabled={isSendingVerification || isReservingNickname || isSubmitting} autoComplete="email" inputMode="email" className={inputClass} value={emailDraft}
                onChange={event => { restoringSnapshot.current = false; setEmailDraft(event.target.value); setLocalError(''); onClearMessage(); }} />}
              {step === 'code' && <>
                <input ref={inputRef} aria-label="인증번호" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} disabled={isVerifyingCode || isSendingVerification} className={inputClass}
                  value={values.verificationCode || ''} onChange={event => {
                    const code = event.target.value.replace(/\D/g, '').slice(0, 6);
                    handleChange('verificationCode')({ target: { value: code } });
                    if (code.length === 6 && !isVerifyingCode) onCodeComplete(code);
                  }} />
                <button type="button" aria-label="이메일 수정" className="mt-4 flex min-h-12 w-full items-center justify-between gap-3 text-left" onClick={() => edit('email')}>
                  <span className="min-w-0"><span className="block text-xs text-gray-500">이메일</span><span className="block break-all">{values.email}</span></span>
                  <ChevronRight size={16} className="shrink-0 text-gray-400" />
                </button>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  {typeof codeSeconds === 'number' && <span className="text-sm text-gray-600 dark:text-gray-400">{Math.floor(codeSeconds / 60)}:{String(codeSeconds % 60).padStart(2, '0')}</span>}
                  <button type="button" className={secondaryClass} disabled={isLoading || resendSeconds > 0} onClick={() => {
                    awaitingCode.current = false; handleSendVerification();
                  }}>{resendSeconds > 0 ? `재전송 (${resendSeconds}초)` : '인증번호 재전송'}</button>
                </div>
                {!isVerificationSent && <button type="button" className={secondaryClass} disabled={isLoading || resendSeconds > 0} onClick={handleSendVerification}>인증번호 받기</button>}
                {canSubmitCode &&
                  <button type="button" className={secondaryClass} disabled={isLoading}
                    onClick={() => onCodeComplete(verificationCode)}>{verificationMessage ? '다시 인증하기' : '인증하기'}</button>}
              </>}
              {step === 'password' && <><div className="relative">
                <input ref={inputRef} aria-label="비밀번호" type={showPassword ? 'text' : 'password'} autoComplete="new-password"
                  className={`${inputClass} pr-12`} value={values.password} onChange={handleChange('mobilePassword')} />
                <button type="button" aria-label={showPassword ? '비밀번호 숨기기' : '비밀번호 보기'} className="absolute right-0 top-1 flex h-11 w-11 items-center justify-center"
                  onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={20} /> : <Eye size={20} />}</button>
              </div><p className="mt-2 text-sm text-gray-600 dark:text-gray-400">8자 이상, 영문 소문자·숫자·특수문자 !@#$%^&* 포함</p></>}
              {step === 'nickname' && <>
                <div className="flex min-w-0 items-center gap-3">
                  <input ref={inputRef} aria-label="닉네임" disabled={isReservingNickname || isSubmitting} type="text" autoComplete="nickname" maxLength={20}
                    className={`${inputClass} flex-1`} value={values.nickname} onChange={handleChange('nickname')} />
                  <button type="button" className="min-h-11 min-w-[92px] shrink-0 rounded-[10px] border border-[#111] bg-[#111] px-3 text-center text-sm font-semibold text-white active:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-700 disabled:border-gray-300 disabled:bg-gray-100 disabled:text-gray-600 dark:border-white dark:bg-white dark:text-black dark:active:bg-gray-300 dark:focus-visible:outline-white dark:disabled:border-gray-600 dark:disabled:bg-gray-800 dark:disabled:text-gray-300"
                    disabled={isLoading || !values.nickname.trim() || isNicknameReserved} onClick={handleReserveNickname}>
                    {isReservingNickname ? '확인 중...' : isNicknameReserved ? '확인 완료' : '중복 확인'}
                  </button>
                </div>
                {!isNicknameReserved && !nicknameReservationError && <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">닉네임 중복을 확인해 주세요.</p>}
              </>}
              {step === 'character' && <>
                {characterError ? <button type="button" className={secondaryClass} onClick={() => characterQuery.refetch()}>캐릭터 다시 불러오기</button> :
                  <div className="grid grid-cols-2 gap-3">
                    {characters.map(character => <button type="button" key={character.id} disabled={isSubmitting} aria-pressed={values.character === String(character.id)}
                      onClick={() => {
                        handleChange('character')({ target: { value: String(character.id) } });
                        onCharacterSelected(character);
                      }}
                      className={`flex min-h-[116px] flex-col items-center justify-center gap-2 rounded-xl border p-3 ${values.character === String(character.id) ? 'border-2 border-black dark:border-white' : 'border-transparent dark:border-transparent'}`}>
                      <Image src={character.displayImageUrl} alt="" width={80} height={80} className="h-20 w-20 object-contain" />
                      <span className="text-sm font-medium">{characterName(character)}</span>
                    </button>)}
                  </div>}
              </>}
              <button type="submit" hidden>다음</button>
            </form>
            {(localError || (step === 'email' && emailFeedback) || (step === 'password' && mobilePasswordError)
              || (step === 'code' && verificationMessage) || (step === 'nickname' && nicknameReservationError) || message) &&
              <p id={step === 'email' ? emailFeedbackId : undefined} role="alert" className="mt-3 break-words whitespace-pre-line text-sm text-red-600 dark:text-red-400">
                {localError || (step === 'email' && emailFeedback) || (step === 'password' && mobilePasswordError)
                  || (step === 'code' && verificationMessage) || (step === 'nickname' && nicknameReservationError) || message}
              </p>}
            <div className="mt-6">
            {answerOrder.filter(item => step !== 'code' && completed.includes(item)
              && order.indexOf(item) < order.indexOf(step) && validAnswer(item)).reverse().map(item => <button type="button" key={item}
              aria-label={`${labels[item]} 수정`} disabled={isSubmitting || isReservingNickname || Boolean(editing.current)} onClick={() => edit(item)} className="flex min-h-12 w-full items-center justify-between gap-3 border-b border-gray-200 py-2 text-left dark:border-gray-800">
              <span className="min-w-0"><span className="block text-xs text-gray-500 dark:text-gray-400">{labels[item]}</span>
                <span className="block break-all text-base">{answer(item)}</span></span><ChevronRight size={16} className="shrink-0 text-gray-400" />
            </button>)}
            </div>
          </>
        )}
      </div>
      <footer className="sticky z-10 mt-8 shrink-0 bg-white pt-2 pb-[max(8px,env(safe-area-inset-bottom))] dark:bg-black" style={{ bottom: keyboardInset }}>
        {
          step !== 'code' && step !== 'agreements' && <button type="button" className={primaryClass} disabled={disabled} onClick={submitCurrent}>
            {isSendingVerification ? '전송 중...' : isLoading && step === 'character' ? '가입 중...' : step === 'character' ? '가입하기' : step === 'email' && (emailDraft.trim() !== values.email || (!isEmailVerified && !isVerificationSent)) ? '인증번호 받기' : '다음'}
          </button>}
      </footer>
      {step === 'agreements' && <AgreementsSheet agreements={agreements} errors={errors} isSubmitting={isSubmitting} onChange={handleAgreementChange} onChangeAll={handleAgreeAllChange} onClose={back} onNext={() => finish('agreements')} />}
    </section>
  );
}

export default MobileView;
