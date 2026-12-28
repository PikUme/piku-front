'use client';

import { useState, useRef, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { isDiaryAccountChangedError } from '@/lib/api/api';
import {
  createDiary,
  generateAiPhotos,
  getRemainingAiRequests,
} from '@/lib/api/diary';
import useAuthStore from '../store/authStore';
import imageCompression from 'browser-image-compression';
import TextareaAutosize from 'react-textarea-autosize';
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isAfter,
  isSameMonth,
  startOfDay,
  startOfMonth,
  startOfWeek,
  subMonths,
} from 'date-fns';
import {
  diarySchema,
  DiaryFormValues,
  UnifiedPhoto,
  PrivacyStatus,
} from '@/types/diary';
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock';
import { useHeaderVisibility } from '@/hooks/useHeaderVisibility';
import { useDiaryDraft } from './useDiaryDraft';
import { useDiaryLeaveGuard } from './useDiaryLeaveGuard';
import {
  getApiErrorMessage,
  getFieldError,
  getProblemDetail,
} from '@/lib/utils/apiError';
import { getPrivacyLabel, PRIVACY_OPTIONS } from '@/lib/utils/privacy';
import { getSeoulDate, isValidDate } from '@/lib/utils/date';
import {
  X,
  EyeOff,
  Globe,
  Lock,
  Users,
  Camera,
  Sparkles,
  XCircle,
  GripVertical,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { motion, AnimatePresence, Reorder, useDragControls } from 'framer-motion';
import ImagePreviewModal from '../common/ImagePreviewModal';
import AiCharacterSelectionModal from './AiCharacterSelectionModal';

const MAX_TOTAL_PHOTOS = 5;

const _PK = '_pk_v';
const _PM: Record<string, PrivacyStatus> = {
  '0': 'PUBLIC',
  '1': 'FRIENDS',
  '2': 'PRIVATE',
  '3': 'ANONYMOUS',
};
const _PR: Record<PrivacyStatus, string> = {
  PUBLIC: '0',
  FRIENDS: '1',
  PRIVATE: '2',
  ANONYMOUS: '3',
};

const getSavedPrivacy = (): PrivacyStatus => {
  if (typeof window === 'undefined') return 'PUBLIC';
  try {
    const v = localStorage.getItem(_PK);
    return v === null ? 'PUBLIC' : _PM[v] ?? 'PUBLIC';
  } catch {
    return 'PUBLIC';
  }
};

const getInitialRouteDate = (date: string) => {
  if (typeof window === 'undefined') return date;
  const match = window.location.pathname.match(/^\/diary\/new\/(\d{4}-\d{2}-\d{2})\/?$/);
  return match && isValidDate(match[1]) ? match[1] : date;
};

const parseRouteDate = (dateString: string) => new Date(`${dateString}T00:00:00`);
const getDateKey = (dateValue: Date) => format(dateValue, 'yyyy-MM-dd');
const getMonthKey = (dateValue: Date) => format(dateValue, 'yyyy-MM');
const dayNames = ['월', '화', '수', '목', '금', '토', '일'];
type MonthAvailabilityStatus = 'loading' | 'loaded' | 'error';

// PhotoItem 컴포넌트 분리
const PhotoItem = ({
  photo,
  isCover,
  onRemove,
  onClick,
  onDragStart,
  onDragEnd,
}: {
  photo: UnifiedPhoto;
  isCover: boolean;
  onRemove: (photo: UnifiedPhoto) => void;
  onClick: (url: string) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) => {
  const dragControls = useDragControls();
  const [isClicked, setIsClicked] = useState(false);

  return (
    <Reorder.Item
      key={photo.id}
      value={photo}
      as="div"
      className="relative group flex-shrink-0 w-16 h-16 sm:w-20 sm:h-20 md:w-24 md:h-24 rounded-md overflow-hidden cursor-pointer touch-pan-x mr-4"
      dragListener={false}
      dragControls={dragControls}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      dragTransition={{ bounceStiffness: 300, bounceDamping: 20 }}
      dragElastic={0.1}
      whileDrag={{ scale: 1.05, zIndex: 1000, rotate: 2 }}
      onTap={(e: React.MouseEvent<HTMLDivElement>) => {
        // GripVertical이나 XCircle 버튼을 클릭한 경우 이미지 확대 안함
        const target = e.target as Element;
        const isControlButton = target.closest('[data-drag-handle]') || target.closest('[data-remove-button]');
        
        if (!isClicked && !isControlButton) {
          onClick(photo.url);
        }
        setIsClicked(false);
      }}
    >
      <img
        src={photo.url}
        alt="selected photo"
        className="w-full h-full object-cover"
      />

      <div
        data-drag-handle
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragControls.start(e, { snapToCursor: false });
        }}
        className="absolute bottom-1 left-1 p-2 bg-black/70 rounded-full text-white cursor-grab active:cursor-grabbing z-10 touch-manipulation select-none"
        style={{ touchAction: 'none' }}
      >
        <GripVertical size={14} />
      </div>

      <div
        data-remove-button
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          // setIsClicked(true);
          onRemove(photo);
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onTouchStart={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        className="absolute top-1 right-1 p-1 bg-black/50 rounded-full text-white z-20 cursor-pointer"
      >
        <XCircle size={16} />
      </div>
      {isCover && (
        <div className="absolute bottom-0 w-full bg-blue-500 text-white text-xs text-center py-0.5 pointer-events-none">
          대표 사진
        </div>
      )}
    </Reorder.Item>
  );
};

interface DiaryCreateFormProps {
  date: string;
}

const DiaryCreateForm = ({ date }: DiaryCreateFormProps) => {
  const router = useRouter();
  // Next can restore an older route tree after a native history traversal.
  const [initialRoute] = useState(() => ({ propDate: date, date: getInitialRouteDate(date) }));
  const routeDate = date === initialRoute.propDate ? initialRoute.date : date;
  const [allPhotos, setAllPhotos] = useState<UnifiedPhoto[]>([]);
  const [defaultPrivacy] = useState<PrivacyStatus>(getSavedPrivacy);
  const draft = useDiaryDraft(routeDate, defaultPrivacy);
  const privacy = draft.privacy;
  const selectedDate = draft.date;
  const contentValue = draft.content;
  const setPrivacy = (value: PrivacyStatus) => {
    if (canEdit && !submitLock.current) draft.change({ privacy: value });
  };
  const [isPrivacyModalOpen, setIsPrivacyModalOpen] = useState(false);
  const [isAiCharacterModalOpen, setIsAiCharacterModalOpen] = useState(false);
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [displayMonth, setDisplayMonth] = useState(() =>
    startOfMonth(parseRouteDate(routeDate)),
  );
  const [occupiedDatesByMonth, setOccupiedDatesByMonth] = useState<
    Record<string, string[]>
  >({});
  const [monthAvailabilityStatusByMonth, setMonthAvailabilityStatusByMonth] = useState<
    Partial<Record<string, MonthAvailabilityStatus>>
  >({});
  const [isLoadingOccupiedDates, setIsLoadingOccupiedDates] = useState(false);
  const [monthRetry, setMonthRetry] = useState(0);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGeneratingAiPhotos, setIsGeneratingAiPhotos] = useState(false);
  const [isPreviewModalOpen, setIsPreviewModalOpen] = useState(false);
  const [selectedImageUrl, setSelectedImageUrl] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [remainingRequests, setRemainingRequests] = useState<number | null>(null);
  const { user, isLoggedIn } = useAuthStore();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const aiPhotoButtonRef = useRef<HTMLButtonElement>(null);
  const completeButtonRef = useRef<HTMLButtonElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const autoScrollIntervalRef = useRef<NodeJS.Timeout | null>(null);
  useBodyScrollLock(
    isDatePickerOpen || isPrivacyModalOpen || isAiCharacterModalOpen,
  );
  const isHeaderVisible = useHeaderVisibility();

  const [contentError, setContentError] = useState<string | null>(null);
  const submitLock = useRef(false);
  const navigationSent = useRef(false);
  const photoOperationLock = useRef(false);
  const sessionRef = useRef(draft.sessionVersion);
  sessionRef.current = draft.sessionVersion;
  const photosRef = useRef(allPhotos);
  photosRef.current = allPhotos;
  const mountedRef = useRef(true);
  const canEdit = draft.ownerMatches && draft.initialized && !draft.occupied &&
    !draft.identityLocked && !draft.moving && !isSubmitting;
  const modalOpen = isDatePickerOpen || isPrivacyModalOpen || isAiCharacterModalOpen || isPreviewModalOpen;
  const closeModal = () => {
    setIsDatePickerOpen(false);
    setIsPrivacyModalOpen(false);
    setIsAiCharacterModalOpen(false);
    setIsPreviewModalOpen(false);
  };
  const close = useDiaryLeaveGuard({
    date: selectedDate,
    dirty: !!contentValue || allPhotos.length > 0,
    hasPhotos: allPhotos.length > 0,
    modalOpen,
    modalLocked: isGeneratingAiPhotos,
    closeModal,
    onLeave: draft.depart,
    skipWarning: draft.skipWarning,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      photosRef.current.forEach(photo => {
        if (photo.type === 'user' && photo.url.startsWith('blob:')) URL.revokeObjectURL(photo.url);
      });
    };
  }, []);

  useEffect(() => {
    photosRef.current.forEach(photo => {
      if (photo.type === 'user' && photo.url.startsWith('blob:')) URL.revokeObjectURL(photo.url);
    });
    photosRef.current = [];
    setAllPhotos([]);
    setSelectedImageUrl(null);
    photoOperationLock.current = false;
    setIsSubmitting(false);
    submitLock.current = false;
    navigationSent.current = false;
    setIsUploading(false);
    setIsGeneratingAiPhotos(false);
    setContentError(null);
    setIsDatePickerOpen(false);
    setIsPrivacyModalOpen(false);
    setIsAiCharacterModalOpen(false);
    setIsPreviewModalOpen(false);
  }, [draft.sessionVersion]);

  useEffect(() => {
    if (!draft.completionReady || !draft.ownerMatches || draft.identityLocked || navigationSent.current) return;
    navigationSent.current = true;
    try { localStorage.setItem(_PK, _PR[privacy]); } catch { /* 등록 결과는 유지한다. */ }
    router.push('/');
  }, [draft.completionReady, draft.ownerMatches, draft.identityLocked, privacy, router]);

  // AI 사진 생성 가능 횟수 가져오기
  useEffect(() => {
    const fetchRemainingRequests = async () => {
      if (isLoggedIn) {
        try {
          const remaining = await getRemainingAiRequests();
          setRemainingRequests(remaining);
        } catch (error) {
          console.error('AI 사진 생성 가능 횟수 조회 실패:', error);
          setRemainingRequests(0);
        }
      }
    };
    fetchRemainingRequests();
  }, [isLoggedIn]);



  const monthKey = getMonthKey(displayMonth);
  const today = startOfDay(getSeoulDate());
  const currentMonthStart = startOfMonth(today);
  const monthAvailabilityStatus = monthAvailabilityStatusByMonth[monthKey];

  const loadMonth = draft.loadMonth;
  useEffect(() => {
    if (!isDatePickerOpen || !draft.ownerMatches) return;
    const controller = new AbortController();
    setIsLoadingOccupiedDates(true);
    setMonthAvailabilityStatusByMonth({ [monthKey]: 'loading' });
    const load = async () => {
      try {
        const diaries = await loadMonth(displayMonth.getFullYear(), displayMonth.getMonth() + 1, controller.signal);
        if (controller.signal.aborted) return;
        setOccupiedDatesByMonth({ [monthKey]: diaries.map(diary => diary.date) });
        setMonthAvailabilityStatusByMonth({ [monthKey]: 'loaded' });
      } catch {
        if (!controller.signal.aborted) setMonthAvailabilityStatusByMonth({ [monthKey]: 'error' });
      } finally {
        if (!controller.signal.aborted) setIsLoadingOccupiedDates(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [isDatePickerOpen, displayMonth, monthKey, draft.ownerMatches, draft.sessionVersion, loadMonth, monthRetry]);

  const handleDragStart = () => {
    setIsDragging(true);
  };

  const handleDragEnd = () => {
    setIsDragging(false);
    if (autoScrollIntervalRef.current) {
      clearInterval(autoScrollIntervalRef.current);
      autoScrollIntervalRef.current = null;
    }
  };

  // 자동 스크롤 기능
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent | TouchEvent) => {
      if (!isDragging || !scrollContainerRef.current) return;

      const container = scrollContainerRef.current;
      const rect = container.getBoundingClientRect();
      const scrollSpeed = 4;
      const edgeThreshold = 60;

      let clientX: number;
      if ('touches' in e && e.touches.length > 0) {
        clientX = e.touches[0].clientX;
      } else if ('clientX' in e) {
        clientX = e.clientX;
      } else {
        return;
      }

      // 왼쪽 경계 근처에서 왼쪽으로 스크롤
      if (clientX < rect.left + edgeThreshold && clientX > rect.left - 100) {
        if (!autoScrollIntervalRef.current) {
          autoScrollIntervalRef.current = setInterval(() => {
            if (scrollContainerRef.current) {
              scrollContainerRef.current.scrollLeft = Math.max(0, scrollContainerRef.current.scrollLeft - scrollSpeed);
            }
          }, 16);
        }
      }
      // 오른쪽 경계 근처에서 오른쪽으로 스크롤
      else if (clientX > rect.right - edgeThreshold && clientX < rect.right + 100) {
        if (!autoScrollIntervalRef.current) {
          autoScrollIntervalRef.current = setInterval(() => {
            if (scrollContainerRef.current) {
              scrollContainerRef.current.scrollLeft = Math.min(
                scrollContainerRef.current.scrollWidth - scrollContainerRef.current.clientWidth,
                scrollContainerRef.current.scrollLeft + scrollSpeed
              );
            }
          }, 16);
        }
      }
      // 경계를 벗어나면 자동 스크롤 중지
      else {
        if (autoScrollIntervalRef.current) {
          clearInterval(autoScrollIntervalRef.current);
          autoScrollIntervalRef.current = null;
        }
      }
    };

    if (isDragging) {
      document.addEventListener('pointermove', handlePointerMove);
      document.addEventListener('touchmove', handlePointerMove as any);
    }

    return () => {
      document.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('touchmove', handlePointerMove as any);
      if (autoScrollIntervalRef.current) {
        clearInterval(autoScrollIntervalRef.current);
        autoScrollIntervalRef.current = null;
      }
    };
  }, [isDragging]);

  const onSubmit = async (data: DiaryFormValues) => {
    const id = draft.userId;
    const submittedDate = selectedDate;
    if (!id || !canEdit || draft.availability !== 'ready' || submitLock.current ||
      modalOpen || isUploading || isGeneratingAiPhotos || !draft.isCurrent(id, submittedDate)) return;
    if (allPhotos.length === 0 || allPhotos.length > MAX_TOTAL_PHOTOS) {
      alert(allPhotos.length === 0 ? '사진을 1장 이상 등록해주세요.' : '사진은 최대 5장까지 추가할 수 있습니다.');
      return;
    }
    setContentError(null);
    submitLock.current = true;
    setIsSubmitting(true);

    const session = sessionRef.current;
    const userPhotoFiles: File[] = [];
    const imageInfos: {
      type: 'AI_IMAGE' | 'USER_IMAGE';
      order: number;
      aiPhotoId?: number;
      photoIndex?: number;
    }[] = [];

    allPhotos.forEach((photo, index) => {
      if (photo.type === 'ai') {
        imageInfos.push({
          type: 'AI_IMAGE',
          order: index,
          aiPhotoId: Number(photo.id),
        });
      } else if (photo.type === 'user' && photo.file) {
        imageInfos.push({
          type: 'USER_IMAGE',
          order: index,
          photoIndex: userPhotoFiles.length,
        });
        userPhotoFiles.push(photo.file);
      }
    });

    try {
      await createDiary({
        diary: {
          status: privacy,
          content: data.content,
          date: selectedDate,
          imageInfos,
        },
        photos: userPhotoFiles,
      }, id);
      const active = draft.finish(id, submittedDate, sessionRef.current === session);
      if (active) {
        navigationSent.current = true;
        try { localStorage.setItem(_PK, _PR[privacy]); } catch { /* 등록 결과는 유지한다. */ }
        router.push('/');
      }
    } catch (error) {
      if ((error as { response?: { status?: number } })?.response?.status === 409 &&
        getProblemDetail(error)?.type === 'https://api.pikume.com/problems/diary/conflict') {
        draft.markOccupied(id, submittedDate, sessionRef.current === session);
        return;
      }
      if (!draft.isCurrent(id, submittedDate) || sessionRef.current !== session) return;
      if (isDiaryAccountChangedError(error)) { draft.invalidateAccount(); return; }
      const contentFieldError = getFieldError(error, 'content');
      if (contentFieldError) { setContentError(contentFieldError); return; }
      alert(getApiErrorMessage(error, '일기 생성에 실패했습니다. 다시 시도해주세요.'));
    } finally {
      if (mountedRef.current && sessionRef.current === session) {
        submitLock.current = false;
        setIsSubmitting(false);
      }
    }
  };

  const submit = () => {
    if (modalOpen || submitLock.current || !canEdit) return;
    const result = diarySchema.safeParse({ content: contentValue });
    if (!result.success) { setContentError('내용을 입력해주세요.'); return; }
    void onSubmit(result.data);
  };

  const handleOpenAiCharacterModal = () => {
    if (allPhotos.length >= MAX_TOTAL_PHOTOS) {
      alert(`사진은 최대 ${MAX_TOTAL_PHOTOS}장까지 추가할 수 있습니다.`);
      return;
    }
    if (remainingRequests === null || remainingRequests <= 0) {
      alert('AI 사진 생성 가능 횟수를 모두 사용했습니다.');
      return;
    }
    
    const content = contentValue;
    if (!content || content.trim().length === 0) {
      alert('일기 내용을 먼저 입력해주세요.');
      return;
    }

    setIsAiCharacterModalOpen(true);
  };

  const handleGenerateAiPhotos = async (characterId: number) => {
    const id = draft.userId;
    const targetDate = selectedDate;
    const session = sessionRef.current;
    if (!id || !canEdit || isUploading || photoOperationLock.current ||
      draft.availability !== 'ready' || !draft.isCurrent(id, targetDate)) return;
    if (allPhotos.length >= MAX_TOTAL_PHOTOS) {
      alert(`사진은 최대 ${MAX_TOTAL_PHOTOS}장까지 추가할 수 있습니다.`);
      return;
    }

    const content = contentValue;

    photoOperationLock.current = true;
    setIsGeneratingAiPhotos(true);
    
    // 낙관적 업데이트: 요청 전에 횟수 감소
    const previousRemaining = remainingRequests;
    setRemainingRequests(prev => (prev !== null ? prev - 1 : 0));
    
    try {
      const newAiPhoto = await generateAiPhotos(content, characterId, id);
      if (!draft.isSameContext(id, targetDate) || sessionRef.current !== session) return;
      if (newAiPhoto) {
        const unifiedPhoto: UnifiedPhoto = { ...newAiPhoto, type: 'ai' };
        setAllPhotos(prev => prev.length < MAX_TOTAL_PHOTOS ? [...prev, unifiedPhoto] : prev);
        setIsAiCharacterModalOpen(false);
      }
    } catch (error) {
      if (!draft.isSameContext(id, targetDate) || sessionRef.current !== session) return;
      if (isDiaryAccountChangedError(error)) { draft.invalidateAccount(); return; }
      setRemainingRequests(previousRemaining);
      if (draft.isCurrent(id, targetDate)) alert(getApiErrorMessage(error, 'AI 사진 생성에 실패했습니다.'));
    } finally {
      if (mountedRef.current && sessionRef.current === session) {
        photoOperationLock.current = false;
        setIsGeneratingAiPhotos(false);
      }
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const session = sessionRef.current;
    if (!canEdit || photoOperationLock.current || isGeneratingAiPhotos) return;
    const availableSlots = MAX_TOTAL_PHOTOS - allPhotos.length;
    if (e.target.files && availableSlots > 0) {
      photoOperationLock.current = true;
      setIsUploading(true);
      try {
        const newFiles = Array.from(e.target.files).slice(0, availableSlots);

        const newUserPhotosPromises = newFiles.map(async file => {
          try {
            const options = {
              maxSizeMB: 1,
              useWebWorker: true,
            };
            const compressedBlob = await imageCompression(file, options);
            const compressedFile = new File([compressedBlob], file.name, {
              type: file.type,
              lastModified: Date.now(),
            });
            return {
              id: `${compressedFile.name}-${Date.now()}-${Math.random()}`,
              url: URL.createObjectURL(compressedFile),
              type: 'user' as const,
              file: compressedFile,
            };
          } catch (error) {
            console.error('Image compression failed:', error);
            // 압축 실패 시 원본 파일 사용
            return {
              id: `${file.name}-${file.lastModified}-${Math.random()}`,
              url: URL.createObjectURL(file),
              type: 'user' as const,
              file,
            };
          }
        });

        const newUserPhotos = await Promise.all(newUserPhotosPromises);
        if (!mountedRef.current || sessionRef.current !== session) {
          newUserPhotos.forEach(photo => URL.revokeObjectURL(photo.url));
          return;
        }
        setAllPhotos(prev => [...prev, ...newUserPhotos.slice(0, MAX_TOTAL_PHOTOS - prev.length)]);
      } finally {
        if (mountedRef.current && sessionRef.current === session) {
          photoOperationLock.current = false;
          setIsUploading(false);
        }
      }
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleImageClick = (imageUrl: string) => {
    setSelectedImageUrl(imageUrl);
    setIsPreviewModalOpen(true);
  };

  const handleSelectDate = async (nextDate: string) => {
    draft.setNotice(null);
    if (isSubmitting || isUploading || isGeneratingAiPhotos) return;
    if (nextDate === selectedDate) { setIsDatePickerOpen(false); return; }
    if (!await draft.changeDate(nextDate)) return;
    setDisplayMonth(startOfMonth(parseRouteDate(nextDate)));
    setIsDatePickerOpen(false);
    window.history.replaceState({ diaryDraftGuard: window.history.state?.diaryDraftGuard, diaryDraftHasPrevious: window.history.state?.diaryDraftHasPrevious, diaryDraftPreviousDocument: window.history.state?.diaryDraftPreviousDocument }, '', `/diary/new/${nextDate}`);
  };

  const removePhoto = (photoToRemove: UnifiedPhoto) => {
    if (photoToRemove.type === 'user' && photoToRemove.url.startsWith('blob:')) {
      URL.revokeObjectURL(photoToRemove.url);
    }
    setAllPhotos(allPhotos.filter(p => p.id !== photoToRemove.id));
  };
  
  const formattedDate = parseRouteDate(selectedDate).toLocaleDateString('ko-KR', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  });
  const monthStart = startOfMonth(displayMonth);
  const monthEnd = endOfMonth(displayMonth);
  const calendarDays = eachDayOfInterval({
    start: startOfWeek(monthStart, { weekStartsOn: 1 }),
    end: endOfWeek(monthEnd, { weekStartsOn: 1 }),
  });
  const occupiedDates = occupiedDatesByMonth[monthKey] ?? [];
  const isMonthAvailabilityReady = monthAvailabilityStatus === 'loaded';
  const hasMonthAvailabilityError = monthAvailabilityStatus === 'error';
  const canGoNextMonth = !isAfter(
    startOfMonth(addMonths(displayMonth, 1)),
    currentMonthStart,
  );

  const PrivacyIcon =
    {
      PUBLIC: <Globe size={16} />,
      FRIENDS: <Users size={16} />,
      PRIVATE: <Lock size={16} />,
      ANONYMOUS: <EyeOff size={16} />,
    }[privacy] || null;

  const privacyText = getPrivacyLabel(privacy);

  const userPhotosCount = allPhotos.filter(p => p.type === 'user').length;
  const totalPhotosCount = allPhotos.length;



  if (draft.pageSuspended || draft.accountUncertain) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 bg-white text-sm dark:bg-black dark:text-white">
        <p role="status">{draft.availability === 'error' ? '작성 여부를 확인하지 못했어요.' : '작성 여부를 확인하는 중이에요.'}</p>
        {draft.availability === 'error' && draft.ownerMatches && <button onClick={() => void draft.retry()}>다시 불러오기</button>}
        <button onClick={close}>닫기</button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-white dark:bg-black">
        <header
            data-testid="diary-create-header"
            className={`flex h-14 items-center justify-between border-b bg-white/95 px-4 backdrop-blur transition-transform duration-200 ease-out dark:border-gray-700 dark:bg-gray-900/95 max-xl:fixed max-xl:left-0 max-xl:right-0 max-xl:top-14 max-xl:z-20 xl:sticky xl:top-0 xl:z-20 ${
                isHeaderVisible ? 'max-xl:translate-y-0' : 'max-xl:-translate-y-[calc(100%+3.5rem)]'
            }`}
        >
            <button
                onClick={close}
                aria-label="닫기"
                className="cursor-pointer dark:text-white"
            >
                <X size={24} />
            </button>
            <h1 className="text-lg font-semibold dark:text-white">
                {'일기 작성'}
            </h1>
            <button
                ref={completeButtonRef}
                onClick={submit}
                disabled={!canEdit || modalOpen || draft.availability !== 'ready' || isUploading || isGeneratingAiPhotos}
                className="font-semibold text-blue-500 disabled:text-gray-400 dark:disabled:text-gray-600 cursor-pointer"
            >
                {'완료'}
            </button>
        </header>

        <main className="flex flex-grow flex-col overflow-y-auto px-4 pb-[calc(5.25rem_+_env(safe-area-inset-bottom))] pt-[4.5rem] text-black dark:text-white xl:p-4">
            {draft.availability === 'checking' && !draft.initialized && (
                <p role="status" className="my-3 text-sm text-gray-500">작성 여부를 확인하는 중이에요.</p>
            )}
            {draft.availability === 'error' && (
                <div role="alert" className="my-3 text-sm text-red-500">
                    <p>작성 여부를 확인하지 못했어요.</p>
                    {draft.ownerMatches && <button type="button" onClick={() => void draft.retry()}>다시 불러오기</button>}
                </div>
            )}
            {draft.availability === 'occupied' && (
                <p role="alert" className="my-3 text-sm text-gray-600 dark:text-gray-400">이미 작성한 날짜예요. 다른 날짜를 선택해 주세요.</p>
            )}
            {draft.notice && !isDatePickerOpen && <p role="alert" className="my-3 text-sm text-red-500">{draft.notice}</p>}
            {draft.restored && <p role="status" className="my-3 text-sm text-gray-500">임시저장한 내용을 불러왔어요. 사진은 다시 선택해 주세요.</p>}
            <div className="flex items-center space-x-3 pb-2">
                {/* 고정 버튼 영역 */}
                <button
                    ref={aiPhotoButtonRef}
                    onClick={handleOpenAiCharacterModal}
                    disabled={
                        !canEdit || draft.availability !== 'ready' ||
                        isGeneratingAiPhotos ||
                        isUploading ||
                        remainingRequests === null ||
                        remainingRequests <= 0 ||
                        totalPhotosCount >= MAX_TOTAL_PHOTOS
                    }
                    className="flex-shrink-0 w-16 h-16 sm:w-20 sm:h-20 md:w-24 md:h-24 border-2 border-dashed rounded-md flex flex-col justify-center items-center text-gray-400 hover:bg-gray-100 cursor-pointer disabled:cursor-not-allowed disabled:bg-gray-200 dark:text-gray-500 dark:hover:bg-gray-800 dark:disabled:bg-gray-700 dark:border-gray-600"
                >
                    {isGeneratingAiPhotos ? (
                        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500" />
                    ) : (
                        <>
                            <Sparkles className="w-5 h-5 sm:w-6 sm:h-6" />
                            <span className="text-xs sm:text-sm mt-1">AI 사진</span>
                            <span className="text-[11px] sm:text-xs">
                                (횟수: {remainingRequests ?? '...'})
                            </span>
                        </>
                    )}
                </button>

                <button
                    onClick={() => fileInputRef.current?.click()}
                    disabled={!canEdit || totalPhotosCount >= MAX_TOTAL_PHOTOS || isUploading || isGeneratingAiPhotos}
                    className="flex-shrink-0 w-16 h-16 sm:w-20 sm:h-20 md:w-24 md:h-24 border-2 border-dashed rounded-md flex flex-col justify-center items-center text-gray-400 hover:bg-gray-100 cursor-pointer disabled:cursor-not-allowed disabled:bg-gray-200 dark:text-gray-500 dark:hover:bg-gray-800 dark:disabled:bg-gray-700 dark:border-gray-600"
                >
                    {isUploading ? (
                        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500" />
                    ) : (
                        <>
                            <Camera className="w-5 h-5 sm:w-6 sm:h-6" />
                            <span className="text-xs sm:text-sm mt-1">사진 추가</span>
                            <span className="text-[11px] sm:text-xs">({userPhotosCount}장)</span>
                        </>
                    )}
                </button>
                <input
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/gif,image/webp,image/bmp,image/svg+xml"
                    ref={fileInputRef}
                    onChange={handlePhotoUpload}
                    disabled={!canEdit}
                    className="hidden"
                />

                {/* 스크롤 가능한 사진 목록 */}
                <div className="overflow-x-auto flex-grow" ref={scrollContainerRef}>
                    <Reorder.Group
                        as="div"
                        axis="x"
                        values={allPhotos}
                        onReorder={photos => { if (canEdit) setAllPhotos(photos); }}
                        className="flex"
                    >
                        {allPhotos.map((photo, index) => {
                            const isCover = index === 0;

                            return (
                                <PhotoItem
                                    key={photo.id}
                                    photo={photo}
                                    isCover={isCover}
                                    onRemove={photo => { if (canEdit) removePhoto(photo); }}
                                    onClick={handleImageClick}
                                    onDragStart={handleDragStart}
                                    onDragEnd={handleDragEnd}
                                />
                            );
                        })}
                    </Reorder.Group>
                </div>
            </div>

            <div className="flex items-center my-4">
                <img
                    src={user?.avatar || '/vercel.svg'}
                    alt="user avatar"
                    width={32}
                    height={32}
                    className="rounded-full mr-2 w-8 h-8"
                />
                <span className="font-semibold dark:text-white">
                    {user?.nickname || 'me'}
                </span>
                <div className="flex-grow" />
                <button
                    onClick={() => setIsPrivacyModalOpen(true)}
                    disabled={!canEdit}
                    className="flex items-center space-x-1 text-sm text-gray-600 dark:text-gray-400 cursor-pointer"
                >
                    {PrivacyIcon}
                    <span>{privacyText}</span>
                </button>
            </div>

            <div className="mb-4 flex items-center text-sm text-gray-500">
                <button
                    type="button"
                    onClick={() => {
                      setMonthAvailabilityStatusByMonth({});
                      setIsDatePickerOpen(true);
                    }}
                    disabled={!draft.ownerMatches || isSubmitting || isUploading || isGeneratingAiPhotos || draft.moving || draft.availability === 'checking' || draft.availability === 'error'}
                    aria-haspopup="dialog"
                    className="flex items-center gap-2 cursor-pointer rounded-md px-2 py-1 hover:bg-gray-100 dark:hover:bg-gray-800"
                >
                    <CalendarDays size={16} />
                    <span>{formattedDate}</span>
                    <ChevronDown size={16} />
                </button>
            </div>

            <form
                onSubmit={event => { event.preventDefault(); submit(); }}
                className="space-y-4 flex flex-col"
            >
                <TextareaAutosize
                    value={contentValue}
                    disabled={!canEdit}
                    onChange={event => {
                      setContentError(null);
                      if (event.target.value.length > 500) alert('일기는 500자까지만 입력 가능합니다.');
                      draft.change({ content: event.target.value });
                    }}
                    className="w-full p-2 border-2 border-gray-200 dark:border-gray-700 bg-transparent focus:ring-0 placeholder-gray-400 dark:placeholder-gray-500 text-black dark:text-white flex-grow rounded-md resize-none"
                    placeholder="오늘의 하루를 기록해보세요..."
                    minRows={5}
                />
                <div className="flex min-h-5 items-center justify-between gap-4 text-sm">
                    {contentError ? (
                        <p className="min-w-0 flex-1 text-red-500">
                            {contentError}
                        </p>
                    ) : (
                        <span className="min-w-0 flex-1" aria-hidden="true" />
                    )}
                    <div className="shrink-0 text-gray-500">
                      <span
                        className={
                          (contentValue?.length || 0) > 500 ? 'text-red-500' : ''
                        }
                      >
                        {contentValue?.length || 0}
                      </span>
                      /500
                    </div>
                </div>
            </form>
        </main>

        <AnimatePresence>
            {isDatePickerOpen && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="fixed inset-0 bg-black/50 flex items-end justify-center z-50"
                    onClick={() => setIsDatePickerOpen(false)}
                >
                    <motion.div
                        initial={{ y: '100%' }}
                        animate={{ y: 0 }}
                        exit={{ y: '100%' }}
                        transition={{ type: 'spring', stiffness: 300, damping: 30 }}
                        className="w-full max-w-lg bg-white dark:bg-gray-800 rounded-t-2xl p-4 z-50"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="w-12 h-1.5 bg-gray-200/50 dark:bg-gray-700/50 rounded-full mx-auto mb-4" />
                        <div className="flex items-center justify-between mb-6">
                            <button
                                type="button"
                                onClick={() => { setMonthAvailabilityStatusByMonth({}); setDisplayMonth(prev => subMonths(prev, 1)); }}
                                className="rounded-full p-2 hover:bg-gray-100 dark:hover:bg-gray-700 cursor-pointer"
                            >
                                <ChevronLeft size={20} />
                            </button>
                            <div className="text-center">
                                <p className="text-lg font-bold text-black dark:text-white">
                                    {format(displayMonth, 'yyyy년 M월')}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => { setMonthAvailabilityStatusByMonth({}); setDisplayMonth(prev => addMonths(prev, 1)); }}
                                disabled={!canGoNextMonth}
                                className="rounded-full p-2 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed dark:hover:bg-gray-700 cursor-pointer"
                            >
                                <ChevronRight size={20} />
                            </button>
                        </div>

                        <div className="grid grid-cols-7 text-center text-sm text-gray-500 mb-3">
                            {dayNames.map(dayName => (
                                <div key={dayName} className="py-2">
                                    {dayName}
                                </div>
                            ))}
                        </div>

                        <div className="grid grid-cols-7 gap-2">
                            {calendarDays.map(day => {
                                const dayKey = getDateKey(day);
                                const isCurrentMonth = isSameMonth(day, displayMonth);
                                const isSelected = dayKey === selectedDate;
                                const isFutureDate = isAfter(startOfDay(day), today);
                                const isOccupied =
                                    occupiedDates.includes(dayKey) && !isSelected;
                                const isDisabled =
                                    draft.moving ||
                                    !isCurrentMonth ||
                                    isFutureDate ||
                                    isOccupied ||
                                    !isMonthAvailabilityReady;

                                return (
                                    <button
                                        key={dayKey}
                                        type="button"
                                        aria-label={dayKey}
                                        data-testid={`date-cell-${dayKey}`}
                                        disabled={isDisabled}
                                        onClick={() => handleSelectDate(dayKey)}
                                        className={`relative h-11 rounded-lg text-sm transition-colors ${
                                            isSelected
                                                ? 'bg-blue-500 text-white font-semibold'
                                                : isDisabled
                                                    ? 'bg-gray-100 text-gray-300 dark:bg-gray-900 dark:text-gray-600 cursor-not-allowed'
                                                    : 'bg-gray-50 text-gray-800 hover:bg-gray-100 dark:bg-gray-700 dark:text-gray-100 dark:hover:bg-gray-600 cursor-pointer'
                                        }`}
                                    >
                                        {format(day, 'd')}
                                        {isOccupied && (
                                            <span className="absolute bottom-1 left-1/2 -translate-x-1/2 text-[10px]">
                                                작성됨
                                            </span>
                                        )}
                                    </button>
                                );
                            })}
                        </div>

                        {draft.notice && <p role="alert" className="mt-4 text-center text-sm text-red-500">{draft.notice}</p>}
                        {draft.moving && <p role="status" className="mt-4 text-center text-sm text-gray-500">작성된 날짜를 확인하는 중...</p>}
                        {isLoadingOccupiedDates && (
                            <p className="mt-4 text-center text-sm text-gray-500">
                                작성된 날짜를 확인하는 중...
                            </p>
                        )}
                        {hasMonthAvailabilityError && (
                            <div className="mt-4 text-center">
                                <p className="text-sm text-red-500">
                                    작성된 날짜를 확인하지 못했어요. 다시 시도해주세요.
                                </p>
                                <button
                                    type="button"
                                    onClick={() => {
                                      setMonthRetry(value => value + 1);
                                    }}
                                    className="mt-2 text-sm font-medium text-blue-500 cursor-pointer"
                                >
                                    다시 불러오기
                                </button>
                            </div>
                        )}
                    </motion.div>
                </motion.div>
            )}
            {isPrivacyModalOpen && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="fixed inset-0 bg-black/50 flex items-end justify-center z-50"
                    onClick={() => setIsPrivacyModalOpen(false)}
                >
                    <motion.div
                        initial={{ y: '100%' }}
                        animate={{ y: 0 }}
                        exit={{ y: '100%' }}
                        transition={{ type: 'spring', stiffness: 300, damping: 30 }}
                        className="w-full max-w-lg bg-white dark:bg-gray-800 rounded-t-2xl p-4 z-50"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="w-12 h-1.5 bg-gray-200/50 dark:bg-gray-700/50 rounded-full mx-auto mb-4" />
                        <h2 className="text-lg font-bold text-center mb-6 text-black dark:text-white">
                            공개 범위 설정
                        </h2>
                        <div className="space-y-3">
                            {PRIVACY_OPTIONS.map(option => (
                                <button
                                    key={option.value}
                                    type="button"
                                    disabled={!canEdit}
                                    onClick={() => {
                                        setPrivacy(option.value);
                                        setIsPrivacyModalOpen(false);
                                    }}
                                    className={`w-full text-left p-4 rounded-lg flex items-center space-x-4 transition-colors cursor-pointer ${
                                        privacy === option.value
                                            ? 'bg-black text-white dark:bg-white dark:text-black'
                                            : 'bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600'
                                    }`}
                                >
                                    <div
                                        className={
                                            privacy === option.value
                                                ? 'text-white dark:text-black'
                                                : 'text-gray-800 dark:text-gray-200'
                                        }
                                    >
                                        {
                                            {
                                                PUBLIC: <Globe size={24} />,
                                                FRIENDS: <Users size={24}/>,
                                                PRIVATE: <Lock size={24}/>,
                                                ANONYMOUS: <EyeOff size={24}/>,
                                            }[option.value]
                                        }
                                    </div>
                                    <div>
                                        <p className="font-semibold">
                                            {option.label}
                                        </p>
                                        <p
                                            className={`text-sm ${
                                                privacy === option.value
                                                    ? 'text-gray-300 dark:text-gray-500'
                                                    : 'text-gray-500 dark:text-gray-400'
                                            }`}
                                        >
                                            {option.description}
                                        </p>
                                    </div>
                                </button>
                            ))}
                        </div>

                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>
        <ImagePreviewModal
            isOpen={isPreviewModalOpen}
            onClose={() => setIsPreviewModalOpen(false)}
            imageUrl={selectedImageUrl}
        />
        <AiCharacterSelectionModal
            isOpen={isAiCharacterModalOpen}
            isGenerating={isGeneratingAiPhotos}
            returnFocusRef={aiPhotoButtonRef}
            fallbackFocusRef={completeButtonRef}
            onClose={() => setIsAiCharacterModalOpen(false)}
            onGenerate={handleGenerateAiPhotos}
        />
    </div>
  );
};

export default DiaryCreateForm;
