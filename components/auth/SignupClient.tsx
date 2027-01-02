'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useMediaQuery } from 'react-responsive';
import {
  signup,
  sendSignUpVerificationEmail,
  reserveSignupNickname,
  verifyCode,
  getAllowedEmailDomains,
} from '@/lib/api/auth';
import { getApiErrorMessage, getProblemDetail } from '@/lib/utils/apiError';
import { usePathname, useRouter } from 'next/navigation';
import type { FixedCharacter } from '@/lib/api/character';
import MobileView, { type MobileProgress } from './signup/MobileView';
import DesktopView from './signup/DesktopView';
import SignupCompletion from './signup/SignupCompletion';
import useAuthStore from '@/components/store/authStore';
import { SignupPrerequisiteError, SignupSessionChangedError } from '@/lib/api/auth';
import { getAuthSession } from '@/lib/auth/sessionCoordinator';
import {
  AuthValues,
  SignupNicknameReservation,
  SignupVerificationSentResponse,
} from '@/types/auth';
import {
  clearSignupVerificationSnapshot,
  parseSignupVerificationTime as parseEmailVerificationTime,
  restoreSignupVerificationSnapshot,
  saveSignupVerificationSnapshot,
} from '@/lib/auth/signupVerificationSnapshot';

const AUTH_EMAIL_ALREADY_EXISTS_TYPE = 'https://api.pikume.com/problems/auth/email-already-exists';
const AUTH_INVALID_EMAIL_TYPE = 'https://api.pikume.com/problems/auth/invalid-email';
const NICKNAME_CONFLICT_TYPE = 'https://api.pikume.com/problems/user/nickname-conflict';
const NICKNAME_CONFLICT_MESSAGE = '이미 사용 중인 닉네임입니다.';
const isNicknameConflict = (error: unknown) => {
  const problem = getProblemDetail(error);
  return problem?.code === 'NICKNAME_CONFLICT' || problem?.type === NICKNAME_CONFLICT_TYPE;
};
const isEmailAlreadyExists = (error: unknown) => {
  const problem = getProblemDetail(error);
  return problem?.code === 'EMAIL_ALREADY_EXISTS' || problem?.type === AUTH_EMAIL_ALREADY_EXISTS_TYPE;
};
const isInvalidEmail = (error: unknown) => {
  const problem = getProblemDetail(error);
  return problem?.code === 'INVALID_EMAIL' || problem?.type === AUTH_INVALID_EMAIL_TYPE;
};

const getSignupEmailError = (error: unknown): string | null => {
  if (isEmailAlreadyExists(error)) return '이미 가입된 이메일입니다. 로그인 페이지에서 로그인해주세요.';
  const fieldError = getProblemDetail(error)?.fieldErrors?.email;
  if (fieldError) return fieldError;
  return isInvalidEmail(error) ? getApiErrorMessage(error, '가입에 사용할 수 없는 이메일입니다.') : null;
};

const getHttpStatus = (error: unknown) =>
  (error as { response?: { status?: number } } | null)?.response?.status ?? getProblemDetail(error)?.status;

const getRetryAfterTime = (error: unknown, fallback: number | null): number | null => {
  const problem = getProblemDetail(error);
  if (problem?.resendAvailableAt) {
    const parsed = parseEmailVerificationTime(problem.resendAvailableAt);
    if (Number.isFinite(parsed) && parsed > Date.now()) return parsed;
  }

  const headers = (error as { response?: { headers?: Record<string, unknown> & { get?: (key: string) => unknown } } } | null)?.response?.headers;
  const raw = headers?.get?.('retry-after') ?? headers?.['retry-after'] ?? headers?.['Retry-After'];
  if (typeof raw === 'string' && raw.trim()) {
    const seconds = Number(raw);
    const parsed = Number.isFinite(seconds) ? Date.now() + Math.max(0, seconds) * 1000 : Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > Date.now()) return parsed;
  }
  return fallback !== null && fallback > Date.now() ? fallback : null;
};

const validateMobilePassword = (password: string) => {
  if (password.length < 8) return '비밀번호는 8자 이상이어야 합니다.';
  if (!/[a-z]/.test(password)) return '비밀번호는 소문자를 포함해야 합니다.';
  if (!/\d/.test(password)) return '비밀번호는 숫자를 포함해야 합니다.';
  if (!/^[A-Za-z0-9!@#$%^&*]+$/.test(password)) return '영문, 숫자, 특수문자 !@#$%^&*만 사용할 수 있습니다.';
  if (!/[!@#$%^&*]/.test(password)) return '특수문자 !@#$%^&* 중 하나를 포함해주세요.';
  return '';
};

const SignupClient = () => {
  const [values, setValues] = useState<AuthValues>({
    email: '',
    password: '',
    passwordConfirm: '',
    nickname: '',
    character: '',
    verificationCode: '',
  });
  const [errors, setErrors] = useState({ email: '', password: '', passwordConfirm: '', terms: '', privacy: '' });
  const [emailDomains, setEmailDomains] = useState<string[]>([]);
  const [isHydrated, setIsHydrated] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [signupComplete, setSignupComplete] = useState<{ characterDetails?: FixedCharacter; requiresLogin: boolean } | null>(null);
  const selectedCharacter = useRef<FixedCharacter | undefined>(undefined);
  const isLoggedIn = useAuthStore(state => state.isLoggedIn);
  const authStatus = useAuthStore(state => state.authStatus);
  const mobileProgress = useRef<MobileProgress | null>(null);
  const mobileEmailDraft = useRef<string | null>(null);
  const [isVerifyingCode, setIsVerifyingCode] = useState(false);
  const [isSendingVerification, setIsSendingVerification] = useState(false);
  const [isReservingNickname, setIsReservingNickname] = useState(false);
  const [message, setMessage] = useState('');
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const pathname = usePathname();
  const [sentVerification, setSentVerification] = useState<SignupVerificationSentResponse | null>(null);
  const [emailVerification, setEmailVerification] = useState<{ token: string; expiresAt: number; email: string } | null>(null);
  const [nicknameReservation, setNicknameReservation] = useState<{ email: string; nickname: string; expiresAt: number } | null>(null);
  const [isReservationUncertain, setIsReservationUncertain] = useState(false);
  const [isNicknameReservationDirty, setIsNicknameReservationDirty] = useState(false);
  const [nicknameReservationError, setNicknameReservationError] = useState('');
  const [retryAvailableAt, setRetryAvailableAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now);
  const emailRequestVersion = useRef(0);
  const emailRequestPending = useRef(false);
  const signupPending = useRef(false);
  const reservationRequestSequence = useRef(0);
  const activeReservationRequestId = useRef<number | null>(null);
  const reservationContextVersion = useRef(0);
  const nicknameReservationPending = useRef(false);
  const isEmailVerified = emailVerification !== null && emailVerification.email === values.email && emailVerification.expiresAt > now;
  const sentExpiresAt = sentVerification?.expiresAt ? parseEmailVerificationTime(sentVerification.expiresAt) : Number.NaN;
  const isVerificationSent = sentVerification !== null && (!sentVerification.expiresAt || (Number.isFinite(sentExpiresAt) && sentExpiresAt > now));
  const codeSeconds = isVerificationSent && Number.isFinite(sentExpiresAt) ? Math.max(0, Math.ceil((sentExpiresAt - now) / 1000)) : undefined;
  const resendSeconds = retryAvailableAt !== null ? Math.max(0, Math.ceil((retryAvailableAt - now) / 1000)) : 0;
  const isNicknameReserved = !isNicknameReservationDirty && !isReservationUncertain && !nicknameReservationError
    && isEmailVerified && nicknameReservation !== null
    && nicknameReservation.email === values.email
    && nicknameReservation.expiresAt > now
    && nicknameReservation.nickname === values.nickname;
  const isEmailVerifiedNow = () => Boolean(emailVerification && emailVerification.email === values.email
    && emailVerification.expiresAt > Date.now());
  const isNicknameReservedFor = (nickname: string) => !isReservationUncertain && !nicknameReservationError
    && isEmailVerifiedNow() && nicknameReservation !== null && nicknameReservation.email === values.email
    && nicknameReservation.expiresAt > Date.now() && nicknameReservation.nickname === nickname;
  const isNicknameReservedNow = () => !isNicknameReservationDirty && isNicknameReservedFor(values.nickname);
  const nicknameError = nicknameReservationError || (isReservationUncertain
    ? '예약 상태를 확인하지 못했습니다. 다시 확인해 주세요.'
    : '');
  const isLoading = isSubmitting || isSendingVerification || isVerifyingCode || isReservingNickname;
  const [verificationMessage, setVerificationMessage] = useState('');
  const [agreements, setAgreements] = useState({
    terms: false,
    privacy: false,
  });

  const invalidateNicknameReservationRequest = () => {
    reservationContextVersion.current += 1;
    reservationRequestSequence.current += 1;
    activeReservationRequestId.current = null;
    nicknameReservationPending.current = false;
    setIsReservingNickname(false);
  };

  const clearNicknameReservation = () => {
    invalidateNicknameReservationRequest();
    setNicknameReservation(null);
    setIsNicknameReservationDirty(false);
    setIsReservationUncertain(false);
    setNicknameReservationError('');
  };

  useEffect(() => () => {
    emailRequestVersion.current += 1;
    reservationContextVersion.current += 1;
  }, []);

  useEffect(() => {
    setIsHydrated(true);
    const fetchEmailDomains = async () => {
      try {
        const domains = await getAllowedEmailDomains();
        setEmailDomains(domains);
      } catch (error) {
        console.error('Failed to fetch email domains:', error);
        // 기본 도메인 목록 설정 또는 에러 처리
        setEmailDomains(['gmail.com', 'naver.com', 'kakao.com']);
      }
    };
    fetchEmailDomains();
  }, []);

  useEffect(() => {
    const snapshot = restoreSignupVerificationSnapshot();
    if (!snapshot) return;

    const expiresAt = parseEmailVerificationTime(snapshot.expiresAt);
    setValues(previous => ({ ...previous, email: snapshot.email }));
    setEmailVerification({
      email: snapshot.email,
      token: snapshot.emailVerificationToken,
      expiresAt,
    });
    setNow(Date.now());
  }, []);

  useEffect(() => {
    if (!sentVerification?.expiresAt && !emailVerification && !nicknameReservation && (retryAvailableAt === null || retryAvailableAt <= Date.now())) return;
    const timer = setInterval(() => {
      const currentTime = Date.now();
      setNow(currentTime);
      const codeActive = sentVerification?.expiresAt && parseEmailVerificationTime(sentVerification.expiresAt) > currentTime;
      const tokenActive = emailVerification && emailVerification.expiresAt > currentTime;
      const reservationActive = nicknameReservation && nicknameReservation.expiresAt > currentTime;
      const cooldownActive = retryAvailableAt !== null && retryAvailableAt > currentTime;
      if (!codeActive && !tokenActive && !reservationActive && !cooldownActive) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [sentVerification, emailVerification, nicknameReservation, retryAvailableAt]);

  useEffect(() => {
    if (emailVerification && emailVerification.expiresAt <= now) {
      clearSignupVerificationSnapshot();
      clearNicknameReservation();
      setEmailVerification(null);
      setMessage('이메일 인증이 만료되었습니다. 다시 인증해주세요.');
    } else if (sentVerification?.expiresAt && parseEmailVerificationTime(sentVerification.expiresAt) <= now) {
      setSentVerification(null);
      setValues(previous => ({ ...previous, verificationCode: '' }));
      setMessage('인증코드가 만료되었습니다. 다시 전송해주세요.');
    }
  }, [now, emailVerification, sentVerification]);

  useEffect(() => {
    const resetAuthFlow = () => {
      clearSignupVerificationSnapshot();
      emailRequestVersion.current += 1;
      clearNicknameReservation();
      emailRequestPending.current = false;
      signupPending.current = false;
      setIsSubmitting(false);
      setIsSendingVerification(false);
      setIsVerifyingCode(false);
      setNicknameReservationError('');
      setSentVerification(null);
      setEmailVerification(null);
      setRetryAvailableAt(null);
      setValues(previous => ({ ...previous, verificationCode: '' }));
      setNow(Date.now());
      mobileProgress.current = null;
      mobileEmailDraft.current = null;
      setMessage('');
      setVerificationMessage('');
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      const destination = window.history.state?.pikumeSignupDestination;
      if (destination === '/feed' || destination === '/login') {
        setSignupComplete(null);
        routerRef.current.replace(destination);
      } else resetAuthFlow();
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  useEffect(() => {
    if (pathname === '/signup') return;
    clearSignupVerificationSnapshot();
    mobileProgress.current = null;
    mobileEmailDraft.current = null;
    emailRequestVersion.current += 1;
    clearNicknameReservation();
    emailRequestPending.current = false;
    signupPending.current = false;
    setSentVerification(null);
    setEmailVerification(null);
    setRetryAvailableAt(null);
    setValues(previous => ({ ...previous, verificationCode: '' }));
    setIsSubmitting(false);
    setIsSendingVerification(false);
    setIsVerifyingCode(false);
    setMessage('');
    setVerificationMessage('');
  }, [pathname]);

  useEffect(() => () => {
    emailRequestVersion.current += 1;
    emailRequestPending.current = false;
    signupPending.current = false;
  }, []);

  const isDesktop = useMediaQuery({ query: '(min-width: 768px)' });

  const validateEmail = (email: string) => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
  }


  const handleChange = (input: string) => (e: { target: { value: string } }) => {
    if (signupPending.current || (input === 'nickname' && nicknameReservationPending.current)) return;
    const { value } = e.target;
    if (input === 'nickname' && value !== values.nickname) setIsNicknameReservationDirty(true);
    if (input === 'mobilePassword') {
      setMessage('');
      setValues(previous => ({ ...previous, password: value }));
      setErrors(previous => ({ ...previous, password: validateMobilePassword(value) }));
      return;
    }
    setMessage('');
    if (input === 'verificationCode') {
      setVerificationMessage('');
    }
    if (input === 'nickname') setNicknameReservationError('');
    setValues(previous => ({ ...previous, [input]: value }));

    if (input === 'email') {
      mobileEmailDraft.current = value;
      clearSignupVerificationSnapshot();
      emailRequestVersion.current += 1;
      clearNicknameReservation();
      emailRequestPending.current = false;
      setEmailVerification(null);
      setSentVerification(null);
      setRetryAvailableAt(null);
      setIsSendingVerification(false);
      setIsVerifyingCode(false);
      setVerificationMessage('');
      setValues(previous => ({ ...previous, verificationCode: '' }));
      if (!validateEmail(value)) {
        setErrors(prev => ({ ...prev, email: '유효한 이메일 형식이 아닙니다.' }));
      } else {
        setErrors(prev => ({ ...prev, email: '' }));
      }
    }

    if (input === 'password') {
      const passwordError = validateMobilePassword(value);
      setErrors(prev => ({ ...prev, password: passwordError }));
      
      // 비밀번호 확인과 일치하는지 체크 (비밀번호 확인이 이미 입력된 경우)
      if (values.passwordConfirm && value !== values.passwordConfirm) {
        setErrors(prev => ({ ...prev, passwordConfirm: '비밀번호가 일치하지 않습니다.' }));
      } else if (values.passwordConfirm && value === values.passwordConfirm) {
        setErrors(prev => ({ ...prev, passwordConfirm: '' }));
      }
    }

    if (input === 'passwordConfirm') {
      if (value !== values.password) {
        setErrors(prev => ({ ...prev, passwordConfirm: '비밀번호가 일치하지 않습니다.' }));
      } else {
        setErrors(prev => ({ ...prev, passwordConfirm: '' }));
      }
    }
  };
  
  const handleAgreeAllChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (signupPending.current) return;
    const { checked } = e.target;
    setAgreements({ terms: checked, privacy: checked });
    if (checked) setErrors(previous => ({ ...previous, terms: '', privacy: '' }));
  };

  const handleAgreementChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (signupPending.current) return;
    const { name, checked } = e.target;
    if (name !== 'terms' && name !== 'privacy') return;
    if (checked) setErrors(previous => ({ ...previous, [name]: '' }));
    setAgreements((prev) => ({
      ...prev,
      [name]: checked,
    }));
  };

  const handleSendVerification = async () => {
    if (!values.email) {
      setErrors(previous => ({ ...previous, email: '이메일을 입력해주세요.' }));
      return;
    }
    if (!validateEmail(values.email)) {
      setErrors(previous => ({ ...previous, email: '유효한 이메일 형식이 아닙니다.' }));
      return;
    }
    if (emailRequestPending.current || signupPending.current || nicknameReservationPending.current) return;
    const requestVersion = ++emailRequestVersion.current;
    emailRequestPending.current = true;
    setVerificationMessage('');
    setMessage('');
    setIsSendingVerification(true);
    try {
      const response = await sendSignUpVerificationEmail(values.email);
      if (requestVersion !== emailRequestVersion.current) return;
      const expiresAt = response?.expiresAt ? parseEmailVerificationTime(response.expiresAt) : Number.NaN;
      if (!response?.message || (response.expiresAt && (!Number.isFinite(expiresAt) || expiresAt <= Date.now()))) {
        clearSignupVerificationSnapshot();
        setEmailVerification(null);
        setSentVerification(null);
        setValues(previous => ({ ...previous, verificationCode: '' }));
        setMessage('인증코드 발송 결과를 확인할 수 없습니다. 잠시 후 다시 시도해주세요.');
        return;
      }
      setNow(Date.now());
      setSentVerification(response);
      clearSignupVerificationSnapshot();
      setEmailVerification(null);
      const retryAt = response.resendAvailableAt ? parseEmailVerificationTime(response.resendAvailableAt) : Number.NaN;
      setRetryAvailableAt(Number.isFinite(retryAt) && retryAt > Date.now() ? retryAt : null);
      setValues(previous => ({ ...previous, verificationCode: '' }));
      setMessage(response.message || '인증코드가 발송되었습니다.');
    } catch (error) {
      if (requestVersion === emailRequestVersion.current) {
        const problemCode = getProblemDetail(error)?.code;
        const isRateLimited = problemCode === 'RATE_LIMITED';
        const resendActivationInvalid = getHttpStatus(error) === 400
          && (problemCode === 'VERIFICATION_INVALID' || problemCode === 'CODE_EXPIRED');
        const emailError = getSignupEmailError(error);
        setRetryAvailableAt(getRetryAfterTime(error, retryAvailableAt));
        if (resendActivationInvalid) {
          clearSignupVerificationSnapshot();
          setEmailVerification(null);
          setSentVerification(null);
          setValues(previous => ({ ...previous, verificationCode: '' }));
          setMessage('잠시 후 다시 시도해 주세요.');
          window.alert('잠시 후 다시 시도해 주세요.');
        } else {
          if (!isRateLimited && !emailError && getHttpStatus(error) !== 400) {
            clearSignupVerificationSnapshot();
            setEmailVerification(null);
            setSentVerification(null);
            setValues(previous => ({ ...previous, verificationCode: '' }));
          }
          if (emailError) {
            setErrors(previous => ({ ...previous, email: emailError }));
          } else {
            setMessage(getApiErrorMessage(error, '인증코드 발송 결과를 확인하지 못했습니다. 잠시 후 다시 시도해주세요.'));
          }
        }
      }
    } finally {
      if (requestVersion === emailRequestVersion.current) {
        emailRequestPending.current = false;
        setIsSendingVerification(false);
      }
    }
  };

  const handleVerifyCode = async (submittedCode = values.verificationCode) => {
    if (emailRequestPending.current || signupPending.current || nicknameReservationPending.current) return;
    if (!sentVerification || (sentVerification.expiresAt && parseEmailVerificationTime(sentVerification.expiresAt) <= Date.now())) {
      setMessage('인증코드를 다시 전송해주세요.');
      return;
    }
    if (!submittedCode) {
      setVerificationMessage('인증코드를 입력해주세요.');
      return;
    }
    const requestVersion = ++emailRequestVersion.current;
    emailRequestPending.current = true;
    setIsVerifyingCode(true);
    setVerificationMessage('');
    try {
      const response = await verifyCode({ email: values.email, code: submittedCode, type: 'SIGN_UP' });
      if (requestVersion !== emailRequestVersion.current) return;
      const token = response?.emailVerificationToken;
      const serverExpiresAt = typeof response?.expiresAt === 'string' ? response.expiresAt : '';
      const expiresAt = serverExpiresAt ? parseEmailVerificationTime(serverExpiresAt) : Number.NaN;
      if (!response?.message || typeof token !== 'string' || !token.trim() || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        setVerificationMessage('인증 결과를 확인할 수 없습니다. 다시 전송해주세요.');
        return;
      }
      setNow(Date.now());
      setEmailVerification({ token, expiresAt, email: values.email });
      saveSignupVerificationSnapshot({
        email: values.email,
        emailVerificationToken: token,
        expiresAt: serverExpiresAt,
      });
      invalidateNicknameReservationRequest();
      setMessage('');
      setErrors(previous => ({ ...previous, email: '' }));
      setSentVerification(null);
      setValues(previous => ({ ...previous, verificationCode: '' }));
    } catch (error) {
      if (requestVersion === emailRequestVersion.current) {
        const problem = getProblemDetail(error);
        setRetryAvailableAt(getRetryAfterTime(error, retryAvailableAt));
        if (problem?.code === 'ATTEMPTS_EXHAUSTED') {
          setSentVerification(null);
          clearSignupVerificationSnapshot();
          setEmailVerification(null);
          setValues(previous => ({ ...previous, verificationCode: '' }));
          setMessage(getApiErrorMessage(error, '인증 시도 횟수가 끝났습니다. 다시 인증해주세요.'));
        } else {
          const emailError = getSignupEmailError(error);
          if (emailError) {
            setMessage('');
            setErrors(previous => ({ ...previous, email: emailError }));
          } else {
            setVerificationMessage(getApiErrorMessage(error, '인증코드가 올바르지 않습니다.'));
          }
        }
      }
    } finally {
      if (requestVersion === emailRequestVersion.current) {
        emailRequestPending.current = false;
        setIsVerifyingCode(false);
      }
    }
  };

  const handleReserveNickname = async () => {
    if (nicknameReservationPending.current || emailRequestPending.current || signupPending.current) return;
    if (!emailVerification || emailVerification.email !== values.email || emailVerification.expiresAt <= Date.now()) {
      setNicknameReservationError('이메일 인증을 먼저 완료해주세요.');
      return;
    }
    const nickname = values.nickname.trim();
    if (!nickname) {
      setNicknameReservationError('닉네임을 입력해주세요.');
      return;
    }

    const requestId = ++reservationRequestSequence.current;
    const requestContextVersion = reservationContextVersion.current;
    const requestEmail = emailVerification.email;
    const requestToken = emailVerification.token;
    activeReservationRequestId.current = requestId;
    nicknameReservationPending.current = true;
    setIsReservingNickname(true);
    setIsNicknameReservationDirty(true);
    setMessage('');
    setNicknameReservationError('');

    const isCurrentRequest = () =>
      activeReservationRequestId.current === requestId
      && reservationContextVersion.current === requestContextVersion;

    try {
      const reservation: SignupNicknameReservation = await reserveSignupNickname(
        requestEmail,
        requestToken,
        nickname,
      );
      if (!isCurrentRequest()) return;
      const expiresAt = typeof reservation?.expiresAt === 'string'
        ? parseEmailVerificationTime(reservation.expiresAt) : Number.NaN;
      if (typeof reservation?.nickname !== 'string' || !reservation.nickname.trim()
        || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        setNicknameReservation(null);
        setIsReservationUncertain(true);
        setNicknameReservationError('예약 상태를 확인하지 못했습니다. 다시 확인해 주세요.');
        return;
      }
      setNicknameReservation({ email: requestEmail, nickname: reservation.nickname, expiresAt });
      setIsNicknameReservationDirty(false);
      setIsReservationUncertain(false);
      setNicknameReservationError('');
      setValues(previous => ({ ...previous, nickname: reservation.nickname }));
      setNow(Date.now());
    } catch (error) {
      if (!isCurrentRequest()) return;
      setNicknameReservation(null);
      const problem = getProblemDetail(error);
      const code = problem?.code;
      const status = getHttpStatus(error);
      const emailError = getSignupEmailError(error);
      if ((code && ['TOKEN_INVALID', 'TOKEN_EXPIRED', 'TOKEN_ALREADY_USED'].includes(code))
        || (status === 400 && problem?.fieldErrors?.emailVerificationToken)) {
        clearNicknameReservation();
        clearSignupVerificationSnapshot();
        setEmailVerification(null);
        setMessage(getApiErrorMessage(error, '이메일 인증을 다시 완료해주세요.'));
      } else if (code === 'VERIFICATION_UNAVAILABLE') {
        setNicknameReservationError(getApiErrorMessage(error, '인증 상태를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.'));
      } else if (emailError) {
        setErrors(previous => ({ ...previous, email: emailError }));
      } else if (isNicknameConflict(error)) {
        setNicknameReservationError(NICKNAME_CONFLICT_MESSAGE);
      } else if (status === 503 || status === undefined || (status !== undefined && status >= 500)) {
        setIsReservationUncertain(true);
        setNicknameReservationError('');
      } else {
        setNicknameReservationError(getApiErrorMessage(error, '닉네임 예약에 실패했습니다.'));
      }
    } finally {
      if (activeReservationRequestId.current === requestId) {
        activeReservationRequestId.current = null;
        nicknameReservationPending.current = false;
        setIsReservingNickname(false);
      }
    }
  };

  const handleSubmit = async (mobile = false, characterDetails?: FixedCharacter) => {
    if (signupPending.current || emailRequestPending.current || nicknameReservationPending.current) return;
    if (isReservationUncertain) {
      setMessage('예약 상태를 확인하지 못했습니다. 닉네임 예약을 다시 확인해주세요.');
      return;
    }
    if (!emailVerification || emailVerification.email !== values.email || emailVerification.expiresAt <= Date.now()) {
      setMessage('이메일 인증을 완료해주세요.');
      return;
    }
    if (!nicknameReservation || nicknameReservation.email !== values.email
      || nicknameReservation.nickname !== values.nickname || nicknameReservation.expiresAt <= Date.now()
      || isNicknameReservationDirty || nicknameReservationError) {
      setNicknameReservationError('닉네임 중복을 확인해 주세요.');
      return;
    }
    if (!values.character) {
      setMessage('캐릭터를 선택해주세요.');
      return;
    }
    const passwordError = validateMobilePassword(values.password);
    if (passwordError) {
      setMessage(passwordError);
      return;
    }
    if (!mobile && values.password !== values.passwordConfirm) {
      setMessage('비밀번호가 일치하지 않습니다.');
      return;
    }
    if (!agreements.terms || !agreements.privacy) {
      setMessage('이용약관에 동의해주세요.');
      return;
    }
    setMessage('');
    setNicknameReservationError('');
    const requestVersion = ++emailRequestVersion.current;
    signupPending.current = true;
    emailRequestPending.current = true;
    setIsSubmitting(true);
    try {
      const { verificationCode, passwordConfirm, ...signupData } = values;
      const submittedCharacter = [characterDetails, selectedCharacter.current]
        .find(character => character && String(character.id) === signupData.character);
      const response = await signup({ ...signupData, emailVerificationToken: emailVerification.token, agreements }, () => requestVersion === emailRequestVersion.current, () => {
        if (emailVerification.expiresAt <= Date.now()) return 'email';
        if (nicknameReservation.expiresAt <= Date.now()) return 'nickname';
        return null;
      });
      if (requestVersion !== emailRequestVersion.current) return;
      if (!response.confirmed) {
        setMessage('가입 결과를 확인하지 못했습니다. 자동으로 다시 제출하지 않았습니다. 로그인 화면에서 가입 여부를 확인해주세요.');
        signupPending.current = false;
        emailRequestPending.current = false;
        return;
      }
      clearSignupVerificationSnapshot();
      clearNicknameReservation();
      setEmailVerification(null);
      setSentVerification(null);
      const sessionReady = response.sessionReady;
      const destination = sessionReady ? '/feed' : '/login';
      const flowId = window.history.state?.pikumeSignupFlow ?? window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
      window.history.replaceState({ ...window.history.state, pikumeSignupFlow: flowId, pikumeSignupDestination: destination }, '', window.location.href);
      try { sessionStorage.setItem('pikume:signup-completed-flow:v1', flowId); } catch { /* Storage is optional. */ }
      setSignupComplete({ characterDetails: submittedCharacter, requiresLogin: !sessionReady });
      emailRequestPending.current = false;
    } catch (error) {
      if (requestVersion !== emailRequestVersion.current) return;
      if (error instanceof SignupPrerequisiteError) {
        if (error.reason === 'email') {
          clearSignupVerificationSnapshot();
          clearNicknameReservation();
          setEmailVerification(null);
          setSentVerification(null);
          setMessage('이메일 인증이 만료되었습니다. 다시 인증해주세요.');
        } else {
          clearNicknameReservation();
          setNicknameReservationError('닉네임 중복을 다시 확인해 주세요.');
        }
        signupPending.current = false;
        emailRequestPending.current = false;
        return;
      }
      if (error instanceof SignupSessionChangedError) {
        signupPending.current = false;
        emailRequestPending.current = false;
        const session = getAuthSession();
        if (useAuthStore.getState().isLoggedIn && session.token && !session.loggingOut && !session.uncertain) {
          clearSignupVerificationSnapshot();
          clearNicknameReservation();
          routerRef.current.replace('/feed');
        } else setMessage('로그인 상태가 변경되었습니다. 가입 정보를 확인하고 다시 시도해 주세요.');
        return;
      }
      const errorMessage = getApiErrorMessage(error, '회원가입에 실패했습니다.');
      const code = getProblemDetail(error)?.code;
      const emailError = getSignupEmailError(error);
      if ((code && ['TOKEN_INVALID', 'TOKEN_EXPIRED', 'TOKEN_ALREADY_USED', 'VERIFICATION_INVALID'].includes(code)) ||
          getProblemDetail(error)?.type === 'https://api.pikume.com/problems/email-verification/verification-invalid') {
        clearSignupVerificationSnapshot();
        clearNicknameReservation();
        setEmailVerification(null);
        setSentVerification(null);
        setValues(previous => ({ ...previous, verificationCode: '' }));
        setMessage(errorMessage);
      } else if (getHttpStatus(error) === 400 && getProblemDetail(error)?.fieldErrors?.emailVerificationToken) {
        clearNicknameReservation();
        clearSignupVerificationSnapshot();
        setEmailVerification(null);
        setSentVerification(null);
        setValues(previous => ({ ...previous, verificationCode: '' }));
        setMessage(getApiErrorMessage(error, '이메일 인증이 필요합니다. 다시 인증해주세요.'));
      } else if (getHttpStatus(error) === 400 && (getProblemDetail(error)?.fieldErrors?.['agreements.terms'] || getProblemDetail(error)?.fieldErrors?.['agreements.privacy'])) {
        const fields = getProblemDetail(error)?.fieldErrors;
        setErrors(previous => ({ ...previous, terms: fields?.['agreements.terms'] ?? '', privacy: fields?.['agreements.privacy'] ?? '' }));
        setAgreements(previous => ({ ...previous,
          ...(fields?.['agreements.terms'] ? { terms: false } : {}),
          ...(fields?.['agreements.privacy'] ? { privacy: false } : {}) }));
      } else if (emailError) {
        setErrors(previous => ({ ...previous, email: emailError }));
      } else if (getHttpStatus(error) === 409 && (code === 'NICKNAME_RESERVATION_REQUIRED'
        || getProblemDetail(error)?.type === 'https://api.pikume.com/problems/user/nickname-reservation-required')) {
        clearNicknameReservation();
        setNicknameReservationError('닉네임 중복을 다시 확인해 주세요.');
      } else if (getHttpStatus(error) === 503 && (code === 'NICKNAME_RESERVATION_UNAVAILABLE'
        || getProblemDetail(error)?.type === 'https://api.pikume.com/problems/nickname-reservation/unavailable')) {
        clearNicknameReservation();
        setIsReservationUncertain(true);
      } else if (isNicknameConflict(error)) {
        setNicknameReservation(null);
        setNicknameReservationError(NICKNAME_CONFLICT_MESSAGE);
      } else if (getHttpStatus(error) === undefined) {
        setMessage('가입 결과를 확인하지 못했습니다. 자동으로 다시 제출하지 않았습니다. 로그인 화면에서 가입 여부를 확인해주세요.');
      } else {
        setMessage(errorMessage);
      }
      signupPending.current = false;
      emailRequestPending.current = false;
    } finally {
      if (requestVersion === emailRequestVersion.current) {
        setIsSubmitting(false);
        if (!signupPending.current) emailRequestPending.current = false;
      }
    }
  };

  useEffect(() => {
    if (!signupComplete || pathname !== '/signup') return;
    const timer = window.setTimeout(() => routerRef.current.replace(signupComplete.requiresLogin ? '/login' : '/feed'), 1800);
    const keepCompletionVisible = () => {
      window.history.pushState({ ...window.history.state, pikumeSignupDestination: signupComplete.requiresLogin ? '/login' : '/feed' }, '', window.location.href);
    };
    window.addEventListener('popstate', keepCompletionVisible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('popstate', keepCompletionVisible);
    };
  }, [signupComplete, pathname]);

  useEffect(() => {
    if (pathname !== '/signup') return;
    const destination = window.history.state?.pikumeSignupDestination;
    const flowId = window.history.state?.pikumeSignupFlow;
    let completedFlow = false;
    try { completedFlow = Boolean(flowId && sessionStorage.getItem('pikume:signup-completed-flow:v1') === flowId); } catch { /* Storage is optional. */ }
    if (!signupComplete && !signupPending.current && (destination === '/feed' || destination === '/login')) {
      routerRef.current.replace(destination);
    } else if (!signupComplete && !signupPending.current && completedFlow) {
      if (authStatus !== 'checking') routerRef.current.replace(isLoggedIn ? '/feed' : '/login');
    } else if (isLoggedIn && !signupComplete && !signupPending.current) {
      routerRef.current.replace('/');
    }
  }, [authStatus, isLoggedIn, signupComplete, pathname]);

  useEffect(() => {
    if (isHydrated && isDesktop && mobileProgress.current?.editing?.target !== 'email'
      && mobileEmailDraft.current !== null && mobileEmailDraft.current !== values.email) {
      handleChange('email')({ target: { value: mobileEmailDraft.current } });
    }
  // Apply the mobile draft when the desktop form takes over.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHydrated, isDesktop]);

  if (signupComplete) {
    return <section className="mx-auto flex min-h-[100dvh] w-full max-w-[420px] flex-col px-6 max-[359px]:px-5 text-gray-950 dark:text-white" >
      <SignupCompletion character={signupComplete.characterDetails} requiresLogin={signupComplete.requiresLogin} />
    </section>;
  }

  return (
    <div className={isDesktop && isHydrated ? "flex min-h-screen flex-col items-center justify-center bg-white dark:bg-black" : "min-h-[100dvh] bg-white dark:bg-black"}>
      <div className={isDesktop && isHydrated ? "w-full max-w-md md:max-w-4xl px-8 flex flex-col justify-center min-h-[80vh]" : "mx-auto w-full md:max-w-4xl"}>
        {isDesktop && isHydrated && <div className="w-full mb-10">
          <div className="relative text-center">
            <Link href="/" className="text-2xl font-bold absolute left-0 dark:text-white cursor-pointer xl:hidden">
              &lt;
            </Link>
            <h2 className="text-2xl font-bold inline-block dark:text-white">가입하기</h2>
          </div>
        </div>}

        <div className={`w-full ${isDesktop && isHydrated ? 'flex items-center' : 'flex'}`}>
          {isDesktop && isHydrated ? (
            <DesktopView 
              handleChange={handleChange} 
              values={values} 
              handleSubmit={() => handleSubmit(false, selectedCharacter.current)}
              onCharacterSelected={character => { selectedCharacter.current = character; }}
              isLoading={isLoading}
              isSubmitting={isSubmitting}
              isEmailVerified={isEmailVerified}
              isVerificationSent={isVerificationSent}
              handleSendVerification={handleSendVerification}
              handleVerifyCode={() => handleVerifyCode()}
              verificationMessage={verificationMessage}
              agreements={agreements}
              handleAgreementChange={handleAgreementChange}
              handleAgreeAllChange={handleAgreeAllChange}
              errors={{ ...errors, password: values.password ? validateMobilePassword(values.password) : '',
                passwordConfirm: values.passwordConfirm && values.passwordConfirm !== values.password ? '비밀번호가 일치하지 않습니다.' : '' }}
              emailDomains={emailDomains}
              isSendingVerification={isSendingVerification}
              isVerifyingCode={isVerifyingCode}
              resendSeconds={resendSeconds}
              codeSeconds={codeSeconds}
              canReserveNickname={isEmailVerified}
              handleReserveNickname={handleReserveNickname}
              isReservingNickname={isReservingNickname}
              isNicknameReserved={isNicknameReserved}
              nicknameReservationError={nicknameError}
              isReservationUncertain={isReservationUncertain}
            />
          ) : (
            <MobileView
              message={message}
              isSubmitting={isSubmitting}
              onCodeComplete={code => handleVerifyCode(code)}
              isNicknameReservedFor={isNicknameReservedFor}
              isNicknameReservedNow={isNicknameReservedNow}
              isEmailVerifiedNow={isEmailVerifiedNow}
              restoreNicknameReservation={nickname => { if (isNicknameReservedFor(nickname)) setIsNicknameReservationDirty(false); }}
              onMobileSubmit={character => handleSubmit(true, character)}
              onCharacterSelected={character => { selectedCharacter.current = character; }}
              resumeProgress={mobileProgress.current}
              initialEmailDraft={mobileEmailDraft.current ?? values.email}
              onEmailDraftChange={draft => { mobileEmailDraft.current = draft; }}
              onProgress={progress => { if (isHydrated && !isDesktop) mobileProgress.current = progress; }}
              mobilePasswordError={values.password ? validateMobilePassword(values.password) : ""}
              validateMobilePassword={validateMobilePassword}
              onClearMessage={() => setMessage('')}
              handleChange={handleChange}
              values={values}
              handleSubmit={() => handleSubmit(true)}
              isLoading={isLoading}
              isEmailVerified={isEmailVerified}
              isVerificationSent={isVerificationSent}
              handleSendVerification={handleSendVerification}
              handleVerifyCode={() => handleVerifyCode()}
              verificationMessage={verificationMessage}
              agreements={agreements}
              handleAgreementChange={handleAgreementChange}
              handleAgreeAllChange={handleAgreeAllChange}
              errors={errors}
              emailDomains={emailDomains}
              isSendingVerification={isSendingVerification}
              isVerifyingCode={isVerifyingCode}
              resendSeconds={resendSeconds}
              codeSeconds={codeSeconds}
              canReserveNickname={isEmailVerified}
              handleReserveNickname={handleReserveNickname}
              isReservingNickname={isReservingNickname}
              isNicknameReserved={isNicknameReserved}
              nicknameReservationError={nicknameError}
              isReservationUncertain={isReservationUncertain}
            />
          )}
        </div>
        {isDesktop && isHydrated && message && (
          <p
            className={`mt-4 whitespace-pre-line text-center ${
              message.includes('완료') || message.includes('발송') ? 'text-green-600' : 'text-red-600'
            }`}
          >
            {message}
          </p>
        )}
      </div>
    </div>
  );
};

export default SignupClient; 
