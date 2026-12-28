import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DiaryCreateForm from '../DiaryCreateForm';
import {
  createDiary,
  generateAiPhotos,
  getMonthlyDiaries,
  getRemainingAiRequests,
} from '@/lib/api/diary';
import { getFixedCharacters } from '@/lib/api/character';
import imageCompression from 'browser-image-compression';
import { getCurrentUser } from '@/lib/api/auth';
import { DiaryAccountChangedError } from '@/lib/api/api';
import { diaryDraftKey, readDiaryDraft, saveDiaryDraft } from '@/lib/utils/diaryDraft';

const mockPush = vi.fn();
const mockBack = vi.fn();
const mockReplace = vi.fn();
const mockAuthState = vi.hoisted(() => ({
  authStatus: 'authenticated',
  isLoggedIn: true,
  user: { id: 'user-1', nickname: 'tester', avatar: '/avatar.png' },
}));
const mockHeaderVisibility = vi.hoisted(() => ({
  isVisible: true,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    back: mockBack,
    replace: mockReplace,
  }),
}));

vi.mock('@/hooks/useHeaderVisibility', () => ({
  useHeaderVisibility: () => mockHeaderVisibility.isVisible,
}));

vi.mock('@/lib/api/diary', () => ({
  createDiary: vi.fn(),
  generateAiPhotos: vi.fn(),
  getMonthlyDiaries: vi.fn(),
  getRemainingAiRequests: vi.fn(),
}));

vi.mock('@/lib/api/character', () => ({
  getFixedCharacters: vi.fn(),
}));

vi.mock('@/lib/utils/date', async () => {
  const actual = await vi.importActual<typeof import('@/lib/utils/date')>(
    '@/lib/utils/date',
  );

  return {
    ...actual,
    getSeoulDate: () => new Date('2026-03-19T12:00:00+09:00'),
  };
});

vi.mock('../../store/authStore', () => ({
  default: Object.assign(() => mockAuthState, { getState: () => mockAuthState }),
}));
vi.mock('@/lib/api/auth', () => ({
  getCurrentUser: vi.fn(async () => mockAuthState.user),
}));
vi.mock('@/lib/auth/tokenManager', () => ({
  getAccessToken: () => 'token-1',
}));

vi.mock('react-textarea-autosize', () => ({
  default: ({
    minRows: _minRows,
    ...props
  }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { minRows?: number }) => (
    <textarea {...props} />
  ),
}));

vi.mock('../common/ImagePreviewModal', () => ({
  default: () => null,
}));

vi.mock('browser-image-compression', () => ({
  default: vi.fn(async (file: File) => file),
}));

vi.mock('framer-motion', async () => {
  const React = await import('react');

  const createMockComponent = (tag: keyof React.JSX.IntrinsicElements) =>
    React.forwardRef<HTMLElement, Record<string, unknown>>(
      (
        {
          children,
          initial: _initial,
          animate: _animate,
          exit: _exit,
          transition: _transition,
          whileDrag: _whileDrag,
          dragTransition: _dragTransition,
          dragElastic: _dragElastic,
          dragListener: _dragListener,
          dragControls: _dragControls,
          onReorder: _onReorder,
          onTap,
          ...props
        },
        ref,
      ) =>
        React.createElement(tag, {
          ...props,
          ref,
          onClick: onTap ?? props.onClick,
          children,
        }),
    );

  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    motion: {
      div: createMockComponent('div'),
    },
    Reorder: {
      Group: createMockComponent('div'),
      Item: createMockComponent('div'),
    },
    useDragControls: () => ({
      start: vi.fn(),
    }),
  };
});

const mockGetMonthlyDiaries = vi.mocked(getMonthlyDiaries);
const mockGetRemainingAiRequests = vi.mocked(getRemainingAiRequests);
const mockCreateDiary = vi.mocked(createDiary);
const mockGenerateAiPhotos = vi.mocked(generateAiPhotos);
const mockGetFixedCharacters = vi.mocked(getFixedCharacters);
const mockImageCompression = vi.mocked(imageCompression);

const renderReady = async () => {
  const result = render(<DiaryCreateForm date="2026-03-18" />);
  await waitFor(() => expect(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...')).toBeEnabled());
  return result;
};

describe('DiaryCreateForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/');
    localStorage.clear();
    mockHeaderVisibility.isVisible = true;
    mockGetMonthlyDiaries.mockResolvedValue([]);
    mockGetRemainingAiRequests.mockResolvedValue(3);
    mockGetFixedCharacters.mockResolvedValue([
      { id: 3, displayImageUrl: '/rabbit.png', type: 'RABBIT' },
    ]);
    mockImageCompression.mockImplementation(async file => file);
    vi.spyOn(window, 'alert').mockImplementation(() => {});
  });

  it('히스토리 복원 시 현재 작성 주소를 사용하고 이후 입력은 유지한다', async () => {
    window.history.replaceState({}, '', '/diary/new/2026-03-17');
    const { rerender } = await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    expect(screen.getByRole('button', { name: /3월 17일/ })).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '복원한 일기' } });
    window.history.replaceState({}, '', '/diary/new/2026-03-16');
    rerender(<DiaryCreateForm date="2026-03-18" />);
    expect(input).toHaveValue('복원한 일기');
    expect(screen.getByRole('button', { name: /3월 17일/ })).toBeInTheDocument();
  });

  it('모바일에서 작성 헤더를 피드 서브헤더처럼 스크롤 방향에 맞춰 노출한다', async () => {
    const { rerender } = await renderReady();

    const header = screen.getByTestId('diary-create-header');

    expect(header).toHaveClass('max-xl:fixed');
    expect(header).toHaveClass('max-xl:top-14');
    expect(header).toHaveClass('max-xl:translate-y-0');
    expect(screen.getByRole('button', { name: '완료' })).toBeInTheDocument();

    mockHeaderVisibility.isVisible = false;
    rerender(<DiaryCreateForm date="2026-03-18" />);

    expect(header).toHaveClass('max-xl:-translate-y-[calc(100%+3.5rem)]');
  });

  it('작성된 날짜는 비활성화되고 선택 가능한 날짜를 누르면 작성 날짜가 바뀐다', async () => {
    mockGetMonthlyDiaries.mockResolvedValue([
      {
        diaryId: 1,
        date: '2026-03-17',
        coverPhotoUrl: 'https://example.com/cover.png',
      },
    ]);

    const replaceStateSpy = vi.spyOn(window.history, 'replaceState');

    await renderReady();

    await waitFor(() => {
      expect(mockGetMonthlyDiaries).toHaveBeenCalledWith('user-1', 2026, 3, expect.objectContaining({ fresh: true }));
    });

    fireEvent.click(screen.getByRole('button', { name: /2026년 3월 18일/ }));

    expect(await screen.findByTestId('date-cell-2026-03-17')).toBeDisabled();
    await waitFor(() => {
      expect(screen.getByTestId('date-cell-2026-03-19')).toBeEnabled();
    });

    fireEvent.click(screen.getByTestId('date-cell-2026-03-19'));

    await waitFor(() => {
      expect(replaceStateSpy).toHaveBeenCalledWith(expect.objectContaining({ diaryDraftGuard: expect.any(String) }), '', '/diary/new/2026-03-19');
      expect(
        screen.getByRole('button', { name: /2026년 3월 19일/ }),
      ).toBeInTheDocument();
    });
  });

  it('작성된 날짜 조회에 실패하면 날짜 선택을 막고 재시도 안내를 보여준다', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderReady();
    mockGetMonthlyDiaries.mockRejectedValueOnce(new Error('network error'));

    fireEvent.click(screen.getByRole('button', { name: /2026년 3월 18일/ }));

    expect(await screen.findByRole('button', { name: '다시 불러오기' })).toBeInTheDocument();
    expect(screen.getByTestId('date-cell-2026-03-18')).toBeDisabled();

    consoleErrorSpy.mockRestore();
  });

  it('일기 작성 validation 실패 시 fieldErrors.content를 인라인으로 보여준다', async () => {
    mockCreateDiary.mockRejectedValue({
      response: {
        data: {
          type: 'https://api.pikume.com/problems/validation/invalid-request',
          title: 'Bad Request',
          status: 400,
          detail: '요청 값이 올바르지 않습니다.',
          instance: '/api/diary',
          fieldErrors: {
            content: '일기 내용은 비어 있을 수 없습니다.',
          },
        },
      },
    });

    const { container } = await renderReady();

    fireEvent.change(
      screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'),
      {
        target: { value: '테스트 일기' },
      },
    );

    const fileInput = container.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement | null;

    expect(fileInput).not.toBeNull();

    fireEvent.change(fileInput!, {
      target: {
        files: [new File(['image'], 'photo.png', { type: 'image/png' })],
      },
    });

    await screen.findByText('(1장)');

    fireEvent.click(screen.getByRole('button', { name: '완료' }));

    expect(
      await screen.findByText('일기 내용은 비어 있을 수 없습니다.'),
    ).toBeInTheDocument();
  });

  it('일기 작성 서버 오류 시 ProblemDetail.detail을 alert로 보여준다', async () => {
    mockCreateDiary.mockRejectedValue({
      response: {
        data: {
          type: 'https://api.pikume.com/problems/common/internal-server-error',
          title: 'Internal Server Error',
          status: 500,
          detail: '서버에 오류가 발생했습니다.',
          instance: '/api/diary',
        },
      },
    });

    const alertSpy = vi.spyOn(window, 'alert');
    const { container } = await renderReady();

    fireEvent.change(
      screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'),
      {
        target: { value: '테스트 일기' },
      },
    );

    const fileInput = container.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement | null;

    expect(fileInput).not.toBeNull();

    fireEvent.change(fileInput!, {
      target: {
        files: [new File(['image'], 'photo.png', { type: 'image/png' })],
      },
    });

    await screen.findByText('(1장)');

    fireEvent.click(screen.getByRole('button', { name: '완료' }));

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledWith('서버에 오류가 발생했습니다.');
    });
  });

  it('내용 validation 메시지와 글자 수를 textarea 아래 같은 줄 양끝에 보여준다', async () => {
    await renderReady();

    fireEvent.click(screen.getByRole('button', { name: '완료' }));

    const contentError = await screen.findByText('내용을 입력해주세요.');
    const assistRow = contentError.parentElement;

    expect(assistRow).toHaveClass('flex', 'items-center', 'justify-between');
    expect(assistRow).toHaveTextContent('내용을 입력해주세요.');
    expect(assistRow).toHaveTextContent('0/500');
  });

  it('AI 사진 버튼은 모달을 열고 선택 확정 후에만 생성 요청한다', async () => {
    mockGenerateAiPhotos.mockResolvedValue({
      id: 12,
      url: '/generated.png',
    });

    await renderReady();

    fireEvent.change(
      screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'),
      {
        target: { value: 'AI 생성 테스트' },
      },
    );

    const aiButton = screen.getByRole('button', { name: /AI 사진/ });
    await waitFor(() => {
      expect(aiButton).toBeEnabled();
    });

    fireEvent.click(aiButton);

    expect(mockGenerateAiPhotos).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole('button', { name: 'RABBIT 캐릭터 선택' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'AI 사진 생성' }));

    await waitFor(() => {
      expect(mockGenerateAiPhotos).toHaveBeenCalledWith('AI 생성 테스트', 3, 'user-1');
    });
    expect(await screen.findByAltText('selected photo')).toHaveAttribute(
      'src',
      '/generated.png',
    );
    expect(
      screen.queryByRole('dialog', { name: '캐릭터 선택' }),
    ).not.toBeInTheDocument();
  });

  it('생성 성공으로 AI 버튼이 비활성화되면 완료 버튼으로 포커스를 복구한다', async () => {
    mockGetRemainingAiRequests.mockResolvedValue(1);
    mockGenerateAiPhotos.mockResolvedValue({
      id: 14,
      url: '/last-generated.png',
    });

    await renderReady();

    fireEvent.change(
      screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'),
      {
        target: { value: '마지막 AI 생성 테스트' },
      },
    );

    const aiButton = screen.getByRole('button', { name: /AI 사진/ });
    await waitFor(() => {
      expect(aiButton).toBeEnabled();
    });
    fireEvent.click(aiButton);
    fireEvent.click(
      await screen.findByRole('button', { name: 'RABBIT 캐릭터 선택' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'AI 사진 생성' }));

    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: '캐릭터 선택' }),
      ).not.toBeInTheDocument();
    });
    expect(aiButton).toBeDisabled();
    expect(screen.getByRole('button', { name: '완료' })).toHaveFocus();
  });

  it('AI 캐릭터 선택을 취소하면 생성하지 않고 배경 스크롤을 복구한다', async () => {
    await renderReady();

    fireEvent.change(
      screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'),
      {
        target: { value: '취소 테스트' },
      },
    );

    const aiButton = screen.getByRole('button', { name: /AI 사진/ });
    await waitFor(() => {
      expect(aiButton).toBeEnabled();
    });
    fireEvent.click(aiButton);

    expect(
      await screen.findByRole('dialog', { name: '캐릭터 선택' }),
    ).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: '캐릭터 선택' }),
      ).not.toBeInTheDocument();
      expect(document.body.style.overflow).toBe('');
    });
    expect(mockGenerateAiPhotos).not.toHaveBeenCalled();
  });

  it('일기 내용이 비어 있으면 캐릭터를 조회하지 않는다', async () => {
    const alertSpy = vi.spyOn(window, 'alert');
    await renderReady();

    const aiButton = screen.getByRole('button', { name: /AI 사진/ });
    await waitFor(() => {
      expect(aiButton).toBeEnabled();
    });
    fireEvent.click(aiButton);

    expect(alertSpy).toHaveBeenCalledWith('일기 내용을 먼저 입력해주세요.');
    expect(mockGetFixedCharacters).not.toHaveBeenCalled();
    expect(mockGenerateAiPhotos).not.toHaveBeenCalled();
  });

  it('사진 업로드 중에는 AI 캐릭터 모달을 열 수 없다', async () => {
    let resolveCompression: ((file: File) => void) | undefined;
    mockImageCompression.mockImplementation(
      () =>
        new Promise(resolve => {
          resolveCompression = resolve;
        }),
    );
    const uploadFile = new File(['image'], 'pending.png', {
      type: 'image/png',
    });
    const { container } = await renderReady();

    fireEvent.change(
      screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'),
      {
        target: { value: '업로드 중 AI 생성 테스트' },
      },
    );
    const aiButton = screen.getByRole('button', { name: /AI 사진/ });
    await waitFor(() => {
      expect(aiButton).toBeEnabled();
    });
    const fileInput = container.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [uploadFile] },
    });

    expect(aiButton).toBeDisabled();
    fireEvent.click(aiButton);
    expect(
      screen.queryByRole('dialog', { name: '캐릭터 선택' }),
    ).not.toBeInTheDocument();

    resolveCompression?.(uploadFile);
    expect(await screen.findByText('(1장)')).toBeInTheDocument();
  });

  it('캐릭터 선택 중 사진이 최대 수량에 도달하면 생성 요청을 막는다', async () => {
    const alertSpy = vi.mocked(window.alert);
    mockGenerateAiPhotos.mockResolvedValue({
      id: 15,
      url: '/overflow-generated.png',
    });
    const { container } = await renderReady();

    fireEvent.change(
      screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'),
      {
        target: { value: '사진 제한 재검사 테스트' },
      },
    );
    const aiButton = screen.getByRole('button', { name: /AI 사진/ });
    await waitFor(() => {
      expect(aiButton).toBeEnabled();
    });
    fireEvent.click(aiButton);
    fireEvent.click(
      await screen.findByRole('button', { name: 'RABBIT 캐릭터 선택' }),
    );

    const files = Array.from(
      { length: 5 },
      (_, index) =>
        new File(['image'], `photo-${index}.png`, { type: 'image/png' }),
    );
    const fileInput = container.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files } });
    await waitFor(() => {
      expect(screen.getAllByAltText('selected photo')).toHaveLength(5);
    });

    fireEvent.click(screen.getByRole('button', { name: 'AI 사진 생성' }));

    expect(mockGenerateAiPhotos).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledWith(
      '사진은 최대 5장까지 추가할 수 있습니다.',
    );
  });

  it('AI 생성 실패 시 횟수를 복구하고 모달의 선택 상태를 유지한다', async () => {
    mockGenerateAiPhotos.mockRejectedValue({
      response: {
        data: {
          type: 'https://api.pikume.com/problems/common/rate-limit-exceeded',
          title: 'Too Many Requests',
          status: 429,
          detail: 'AI 생성 한도를 초과했습니다.',
          instance: '/api/diary/ai/generate',
        },
      },
    });

    const alertSpy = vi.spyOn(window, 'alert');

    await renderReady();

    fireEvent.change(
      screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'),
      {
        target: { value: 'AI 생성 테스트' },
      },
    );

    const aiButton = screen.getByRole('button', { name: /AI 사진/ });

    await waitFor(() => {
      expect(aiButton).toBeEnabled();
    });

    fireEvent.click(aiButton);

    const characterButton = await screen.findByRole('button', {
      name: 'RABBIT 캐릭터 선택',
    });
    fireEvent.click(characterButton);
    fireEvent.click(screen.getByRole('button', { name: 'AI 사진 생성' }));

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledWith('AI 생성 한도를 초과했습니다.');
    });
    expect(mockGenerateAiPhotos).toHaveBeenCalledWith('AI 생성 테스트', 3, 'user-1');
    expect(
      screen.getByRole('dialog', { name: '캐릭터 선택' }),
    ).toBeInTheDocument();
    expect(characterButton).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('(횟수: 3)')).toBeInTheDocument();
  });

  it('AI 생성 중에는 중복 요청과 모달 닫기를 막는다', async () => {
    let resolveGeneration:
      | ((photo: { id: number; url: string }) => void)
      | undefined;
    mockGenerateAiPhotos.mockImplementation(
      () =>
        new Promise(resolve => {
          resolveGeneration = resolve;
        }),
    );

    await renderReady();

    fireEvent.change(
      screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'),
      {
        target: { value: '중복 요청 테스트' },
      },
    );

    const aiButton = screen.getByRole('button', { name: /AI 사진/ });
    await waitFor(() => {
      expect(aiButton).toBeEnabled();
    });
    fireEvent.click(aiButton);
    fireEvent.click(
      await screen.findByRole('button', { name: 'RABBIT 캐릭터 선택' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'AI 사진 생성' }));

    expect(
      await screen.findByRole('button', { name: 'AI 사진 생성 중...' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: '취소' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(
      screen.getByRole('dialog', { name: '캐릭터 선택' }),
    ).toBeInTheDocument();
    expect(mockGenerateAiPhotos).toHaveBeenCalledTimes(1);

    resolveGeneration?.({ id: 13, url: '/generated-pending.png' });

    expect(await screen.findByAltText('selected photo')).toHaveAttribute(
      'src',
      '/generated-pending.png',
    );
  });

  it('최초 확인이 끝날 때까지 입력을 막고 계정과 날짜가 맞는 초안을 복원한다', async () => {
    localStorage.setItem('_pk_v', '0');
    saveDiaryDraft('user-1', '2026-03-18', '첫 줄\n둘째 줄', 'PRIVATE');
    saveDiaryDraft('user-2', '2026-03-18', '다른 계정', 'PUBLIC');
    let resolveMonth!: (value: []) => void;
    mockGetMonthlyDiaries.mockImplementationOnce(() => new Promise(resolve => { resolveMonth = resolve; }));
    render(<DiaryCreateForm date="2026-03-18" />);
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    expect(input).toBeDisabled();
    await waitFor(() => expect(resolveMonth).toBeDefined());
    expect(input).toHaveValue('');
    await act(async () => resolveMonth([]));
    expect(input).toHaveValue('첫 줄\n둘째 줄');
    expect(input).toBeEnabled();
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('사진은 다시 선택');
    expect(screen.getByRole('button', { name: '나만 보기' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '나만 보기' }));
    fireEvent.click(screen.getByRole('button', { name: /친구 공개/ }));
    expect(readDiaryDraft('user-1', '2026-03-18')).toMatchObject({ draft: { status: 'FRIENDS', content: '첫 줄\n둘째 줄' } });
    expect(readDiaryDraft('user-2', '2026-03-18')).toMatchObject({ ok: true, draft: { content: '다른 계정' } });
    fireEvent.change(input, { target: { value: '' } });
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
  });

  it('마지막 입력과 공개 범위를 즉시 저장하고 손상된 초안은 복원하지 않는다', async () => {
    localStorage.setItem(diaryDraftKey('user-1', '2026-03-18'), '{broken');
    await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    expect(input).toHaveValue('');
    fireEvent.change(input, { target: { value: '마지막 글자' } });
    expect(readDiaryDraft('user-1', '2026-03-18')).toMatchObject({ ok: true, draft: { content: '마지막 글자' } });
    fireEvent.change(input, { target: { value: '가'.repeat(501) } });
    expect(input).toHaveValue('가'.repeat(500));
  });

  it('이미 작성한 날짜의 초안만 삭제하고 다른 날짜로 이동하면 편집할 수 있다', async () => {
    saveDiaryDraft('user-1', '2026-03-18', '삭제할 내용', 'PRIVATE');
    saveDiaryDraft('user-1', '2026-03-19', '복원할 내용', 'FRIENDS');
    mockGetMonthlyDiaries.mockResolvedValue([{ diaryId: 1, date: '2026-03-18', coverPhotoUrl: '' }]);
    render(<DiaryCreateForm date="2026-03-18" />);
    expect(await screen.findByText('이미 작성한 날짜예요. 다른 날짜를 선택해 주세요.')).toBeInTheDocument();
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /2026년 3월 18일/ }));
    const target = await screen.findByTestId('date-cell-2026-03-19');
    await waitFor(() => expect(target).toBeEnabled());
    fireEvent.click(target);
    await waitFor(() => expect(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...')).toHaveValue('복원할 내용'));
    expect(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...')).toBeEnabled();
  });

  it('날짜 이동 시 대상 초안이 있으면 원래 날짜와 두 초안을 보존한다', async () => {
    saveDiaryDraft('user-1', '2026-03-19', '대상 내용', 'PRIVATE');
    await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '현재 내용' } });
    fireEvent.click(screen.getByRole('button', { name: /2026년 3월 18일/ }));
    const target = await screen.findByTestId('date-cell-2026-03-19');
    await waitFor(() => expect(target).toBeEnabled());
    fireEvent.click(target);
    expect(await screen.findByText('선택한 날짜에 임시저장된 내용이 있어요. 현재 내용을 보존했어요.')).toBeInTheDocument();
    expect(input).toHaveValue('현재 내용');
    expect(readDiaryDraft('user-1', '2026-03-18')).toMatchObject({ draft: { content: '현재 내용' } });
    expect(readDiaryDraft('user-1', '2026-03-19')).toMatchObject({ draft: { content: '대상 내용' } });
  });

  it('재확인 중 입력을 즉시 저장하고 작성 완료 응답은 현재 입력을 복원하지 않는다', async () => {
    await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '초기 내용' } });
    let resolveMonth!: (value: { diaryId: number; date: string; coverPhotoUrl: string }[]) => void;
    mockGetMonthlyDiaries.mockImplementationOnce(() => new Promise(resolve => { resolveMonth = resolve; }));
    fireEvent.focus(window);
    await waitFor(() => expect(resolveMonth).toBeDefined());
    fireEvent.change(input, { target: { value: '재확인 중 마지막 입력' } });
    expect(readDiaryDraft('user-1', '2026-03-18')).toMatchObject({ draft: { content: '재확인 중 마지막 입력' } });
    await act(async () => resolveMonth([{ diaryId: 1, date: '2026-03-18', coverPhotoUrl: '' }]));
    expect(input).toHaveValue('재확인 중 마지막 입력');
    expect(input).toBeDisabled();
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
  });

  it('저장소 오류가 있어도 입력과 등록을 막지 않는다', async () => {
    await renderReady();
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    try {
      fireEvent.change(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'), { target: { value: '내용' } });
      expect(await screen.findByText(/임시저장을 사용할 수 없어요/)).toBeInTheDocument();
      expect(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...')).toHaveValue('내용');
      expect(screen.getByRole('button', { name: '완료' })).toBeEnabled();
    } finally { setItem.mockRestore(); }
  });

  it('확인 제한시간 이후 재시도할 수 있고 늦은 이전 응답을 무시한다', async () => {
    vi.useFakeTimers();
    let resolveMonth!: (value: { diaryId: number; date: string; coverPhotoUrl: string }[]) => void;
    mockGetMonthlyDiaries.mockImplementationOnce(() => new Promise(resolve => { resolveMonth = resolve; }));
    try {
      render(<DiaryCreateForm date="2026-03-18" />);
      await act(async () => {});
      expect(resolveMonth).toBeDefined();
      await act(async () => { await vi.advanceTimersByTimeAsync(10001); });
      expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeInTheDocument();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' })); });
      expect(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...')).toBeEnabled();
      await act(async () => resolveMonth([{ diaryId: 1, date: '2026-03-18', coverPhotoUrl: '' }]));
      expect(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...')).toBeEnabled();
    } finally { vi.useRealTimers(); }
  });

  it('직접 로그아웃 이벤트는 화면과 이탈 경고를 비우고 초안은 호출자에게 맡긴다', async () => {
    await renderReady();
    fireEvent.change(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'), { target: { value: '내용' } });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent(window, new CustomEvent('diary-drafts-logout', { detail: { userId: 'user-1' } }));
    expect(screen.queryByPlaceholderText('오늘의 하루를 기록해보세요...')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('같은 계정 토큰 갱신은 입력을 유지하고 다른 계정 변경은 화면을 비운다', async () => {
    await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '현재 계정 내용' } });
    fireEvent(window, new StorageEvent('storage', { key: 'am', newValue: 'renewed-token' }));
    await waitFor(() => expect(input).toBeEnabled());
    expect(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...')).toHaveValue('현재 계정 내용');
    fireEvent(window, new StorageEvent('storage', {
      key: 'auth-storage', newValue: JSON.stringify({ state: { user: { id: 'user-2' } } }),
    }));
    expect(screen.queryByPlaceholderText('오늘의 하루를 기록해보세요...')).not.toBeInTheDocument();
    expect(readDiaryDraft('user-1', '2026-03-18')).toMatchObject({ draft: { content: '현재 계정 내용' } });
  });

  it('이탈 후 도착한 등록 성공은 초안만 정리하고 화면을 이동하지 않는다', async () => {
    let resolveCreate!: (value: unknown) => void;
    mockCreateDiary.mockImplementationOnce(() => new Promise(resolve => { resolveCreate = resolve; }));
    const { container } = await renderReady();
    fireEvent.change(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'), { target: { value: '제출 내용' } });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['image'], 'photo.png', { type: 'image/png' })] },
    });
    await screen.findByText('(1장)');
    fireEvent.click(screen.getByRole('button', { name: '완료' }));
    await waitFor(() => expect(resolveCreate).toBeDefined());
    expect(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...')).toBeDisabled();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    await act(async () => resolveCreate({}));
    expect(mockPush).not.toHaveBeenCalled();
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
    confirm.mockRestore();
  });

  it('일기 중복 유형의 409만 초안을 삭제하고 현재 입력은 유지한다', async () => {
    mockCreateDiary.mockRejectedValueOnce({ response: { status: 409, data: {
      type: 'https://api.pikume.com/problems/diary/conflict', title: 'Conflict',
      status: 409, detail: '이미 작성한 날짜', instance: '/api/diary',
    } } });
    const { container } = await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '옮길 내용' } });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['image'], 'photo.png', { type: 'image/png' })] },
    });
    await screen.findByText('(1장)');
    fireEvent.click(screen.getByRole('button', { name: '완료' }));
    expect(await screen.findByText('이미 작성한 날짜예요. 다른 날짜를 선택해 주세요.')).toBeInTheDocument();
    expect(input).toHaveValue('옮길 내용');
    expect(input).toBeDisabled();
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
  });

  it('문서를 떠나면 화면을 비우고 복원 시 재확인 이후에만 초안을 표시한다', async () => {
    await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '비공개 본문' } });
    const hide = new Event('pagehide');
    Object.defineProperty(hide, 'persisted', { value: true });
    fireEvent(window, hide);
    expect(screen.queryByDisplayValue('비공개 본문')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('오늘의 하루를 기록해보세요...')).not.toBeInTheDocument();
    expect(readDiaryDraft('user-1', '2026-03-18')).toMatchObject({ draft: { content: '비공개 본문' } });
    let resolveMonth!: (value: []) => void;
    mockGetMonthlyDiaries.mockImplementationOnce(() => new Promise(resolve => { resolveMonth = resolve; }));
    const show = new Event('pageshow');
    Object.defineProperty(show, 'persisted', { value: true });
    fireEvent(window, show);
    await waitFor(() => expect(resolveMonth).toBeDefined());
    expect(screen.queryByPlaceholderText('오늘의 하루를 기록해보세요...')).not.toBeInTheDocument();
    await act(async () => resolveMonth([]));
    expect(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...')).toHaveValue('비공개 본문');
  });

  it('이탈 후 도착한 일기 충돌은 원래 날짜 초안만 삭제한다', async () => {
    window.history.pushState({}, '', '/diary/new/2026-03-18');
    let rejectCreate!: (error: unknown) => void;
    mockCreateDiary.mockImplementationOnce(() => new Promise((_, reject) => { rejectCreate = reject; }));
    const { container } = await renderReady();
    fireEvent.change(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'), { target: { value: '제출 내용' } });
    saveDiaryDraft('user-1', '2026-03-17', '다른 날짜', 'PRIVATE');
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['image'], 'photo.png', { type: 'image/png' })] },
    });
    await screen.findByText('(1장)');
    fireEvent.click(screen.getByRole('button', { name: '완료' }));
    await waitFor(() => expect(rejectCreate).toBeDefined());
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(back).toHaveBeenCalledTimes(1);
    await act(async () => rejectCreate({ response: { status: 409, data: {
      type: 'https://api.pikume.com/problems/diary/conflict', title: 'Conflict', status: 409,
      detail: '이미 작성한 날짜', instance: '/api/diary',
    } } }));
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
    expect(readDiaryDraft('user-1', '2026-03-17')).toMatchObject({ draft: { content: '다른 날짜' } });
    expect(mockPush).not.toHaveBeenCalled();
    confirm.mockRestore();
    back.mockRestore();
  });

  it('확인된 전송 계정 불일치는 화면을 비우고 초안을 보존한다', async () => {
    mockCreateDiary.mockRejectedValueOnce(new DiaryAccountChangedError());
    const { container } = await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '보존할 내용' } });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['image'], 'photo.png', { type: 'image/png' })] },
    });
    await screen.findByText('(1장)');
    fireEvent.click(screen.getByRole('button', { name: '완료' }));
    await waitFor(() => expect(screen.queryByPlaceholderText('오늘의 하루를 기록해보세요...')).not.toBeInTheDocument());
    expect(readDiaryDraft('user-1', '2026-03-18')).toMatchObject({ draft: { content: '보존할 내용' } });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('AI 생성 중 뒤로가기는 선택 창을 유지하고 추가 업로드를 막는다', async () => {
    let resolveGeneration!: (value: { id: number; url: string }) => void;
    mockGenerateAiPhotos.mockImplementationOnce(() => new Promise(resolve => { resolveGeneration = resolve; }));
    await renderReady();
    fireEvent.change(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'), { target: { value: '내용' } });
    const ai = screen.getByRole('button', { name: /AI 사진/ });
    await waitFor(() => expect(ai).toBeEnabled());
    fireEvent.click(ai);
    fireEvent.click(await screen.findByRole('button', { name: 'RABBIT 캐릭터 선택' }));
    fireEvent.click(screen.getByRole('button', { name: 'AI 사진 생성' }));
    expect(screen.getByRole('button', { name: /사진 추가/ })).toBeDisabled();
    window.history.replaceState({}, '', window.location.href);
    fireEvent.popState(window);
    expect(screen.getByRole('dialog', { name: '캐릭터 선택' })).toBeInTheDocument();
    await act(async () => resolveGeneration({ id: 12, url: '/generated.png' }));
    expect(await screen.findByAltText('selected photo')).toBeInTheDocument();
  });

  it.each(['success', 'failure', 'account-change'] as const)('AI 응답(%s)은 계정 재확인 중에도 같은 세션에만 반영한다', async outcome => {
    let resolveAi!: (value: { id: number; url: string }) => void;
    let rejectAi!: (error: unknown) => void;
    mockGenerateAiPhotos.mockImplementationOnce(() => new Promise((resolve, reject) => {
      resolveAi = resolve;
      rejectAi = reject;
    }));
    await renderReady();
    fireEvent.change(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'), { target: { value: 'AI 내용' } });
    const ai = screen.getByRole('button', { name: /AI 사진/ });
    await waitFor(() => expect(ai).toBeEnabled());
    fireEvent.click(ai);
    fireEvent.click(await screen.findByRole('button', { name: 'RABBIT 캐릭터 선택' }));
    fireEvent.click(screen.getByRole('button', { name: 'AI 사진 생성' }));
    let resolveMe!: (value: Awaited<ReturnType<typeof getCurrentUser>>) => void;
    vi.mocked(getCurrentUser).mockImplementationOnce(() => new Promise(resolve => { resolveMe = resolve; }));
    fireEvent(window, new StorageEvent('storage', { key: 'am', newValue: 'renewed-token' }));
    await waitFor(() => expect(resolveMe).toBeDefined());
    if (outcome === 'account-change') {
      fireEvent(window, new StorageEvent('storage', {
        key: 'auth-storage', newValue: JSON.stringify({ state: { user: { id: 'user-2' } } }),
      }));
    }
    await act(async () => {
      if (outcome === 'failure') rejectAi(new Error('offline'));
      else resolveAi({ id: 12, url: '/generated.png' });
    });
    expect(screen.queryByAltText('selected photo')).not.toBeInTheDocument();
    expect(window.alert).not.toHaveBeenCalled();
    await act(async () => resolveMe({ ...mockAuthState.user, email: 'test@example.com' }));
    if (outcome === 'account-change') {
      expect(screen.queryByAltText('selected photo')).not.toBeInTheDocument();
    } else if (outcome === 'success') {
      expect(await screen.findByAltText('selected photo')).toHaveAttribute('src', '/generated.png');
    } else {
      await waitFor(() => expect(screen.getByText('(횟수: 3)')).toBeInTheDocument());
    }
  });

  it('500자 초과 입력을 알리고 길이를 제한한다', async () => {
    await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '가'.repeat(501) } });
    expect(window.alert).toHaveBeenCalledWith('일기는 500자까지만 입력 가능합니다.');
    expect(input).toHaveValue('가'.repeat(500));
  });

  it('날짜 선택기를 다시 열면 본인의 최신 월별 목록을 다시 조회한다', async () => {
    await renderReady();
    const dateButton = screen.getByRole('button', { name: /2026년 3월 18일/ });
    fireEvent.click(dateButton);
    const selected = await screen.findByTestId('date-cell-2026-03-18');
    await waitFor(() => expect(selected).toBeEnabled());
    fireEvent.click(selected);
    const calls = mockGetMonthlyDiaries.mock.calls.length;
    fireEvent.click(dateButton);
    await waitFor(() => expect(mockGetMonthlyDiaries.mock.calls.length).toBeGreaterThan(calls));
    expect(mockGetMonthlyDiaries).toHaveBeenLastCalledWith('user-1', 2026, 3, expect.objectContaining({ fresh: true }));
  });

  it('달력 최신 응답에 현재 날짜가 있으면 초안만 지우고 입력과 사진은 보존한다', async () => {
    const { container } = await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '옮길 내용' } });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['image'], 'photo.png', { type: 'image/png' })] },
    });
    await screen.findByText('(1장)');
    mockGetMonthlyDiaries.mockResolvedValueOnce([{ diaryId: 1, date: '2026-03-18', coverPhotoUrl: '' }]);
    fireEvent.click(screen.getByRole('button', { name: /2026년 3월 18일/ }));
    await waitFor(() => expect(input).toBeDisabled());
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
    fireEvent.click(screen.getByTestId('date-cell-2026-03-18'));
    expect(input).toHaveValue('옮길 내용');
    expect(screen.getByAltText('selected photo')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '완료' })).toBeDisabled();
    expect(mockCreateDiary).not.toHaveBeenCalled();
  });

  it('달력 응답이 초안 삭제 재확인보다 먼저 와도 날짜 이동 후 잠금이 남지 않는다', async () => {
    await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '옮길 내용' } });
    const calls = mockGetMonthlyDiaries.mock.calls.length;
    fireEvent(window, new StorageEvent('storage', {
      key: diaryDraftKey('user-1', '2026-03-18'), newValue: '{"content":"다른 입력"}',
    }));
    expect(mockGetMonthlyDiaries).toHaveBeenCalledTimes(calls);
    let resolveCalendar!: (value: { diaryId: number; date: string; coverPhotoUrl: string }[]) => void;
    let resolveOldCheck!: (value: []) => void;
    mockGetMonthlyDiaries.mockImplementationOnce(() => new Promise(resolve => { resolveCalendar = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: /2026년 3월 18일/ }));
    await waitFor(() => expect(resolveCalendar).toBeDefined());
    mockGetMonthlyDiaries.mockImplementationOnce(() => new Promise(resolve => { resolveOldCheck = resolve; }));
    fireEvent(window, new StorageEvent('storage', {
      key: diaryDraftKey('user-1', '2026-03-18'), newValue: null,
    }));
    await waitFor(() => expect(resolveOldCheck).toBeDefined());
    const written = [{ diaryId: 1, date: '2026-03-18', coverPhotoUrl: '' }];
    mockGetMonthlyDiaries.mockResolvedValueOnce(written);
    await act(async () => resolveCalendar(written));
    await waitFor(() => expect(mockGetMonthlyDiaries).toHaveBeenCalledTimes(calls + 3));
    await act(async () => resolveOldCheck([]));
    const next = await screen.findByTestId('date-cell-2026-03-19');
    await waitFor(() => expect(next).toBeEnabled());
    fireEvent.click(next);
    await waitFor(() => expect(screen.getByRole('button', { name: /2026년 3월 19일/ })).toBeInTheDocument());
    await waitFor(() => expect(input).toBeEnabled());
    expect(input).toHaveValue('옮길 내용');
    fireEvent.change(input, { target: { value: '이동 후 저장' } });
    expect(readDiaryDraft('user-1', '2026-03-19')).toMatchObject({ draft: { content: '이동 후 저장' } });
  });

  it.each(['saved', 'restored'] as const)('추가 저장 실패 후 이동하면 %s 출발 초안만 정리한다', async kind => {
    if (kind === 'restored') saveDiaryDraft('user-1', '2026-03-18', '이전 내용', 'PUBLIC');
    await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    if (kind === 'saved') fireEvent.change(input, { target: { value: '이전 내용' } });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
    fireEvent.change(input, { target: { value: '저장 실패한 새 내용' } });
    setItem.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: /2026년 3월 18일/ }));
    const target = await screen.findByTestId('date-cell-2026-03-19');
    await waitFor(() => expect(target).toBeEnabled());
    fireEvent.click(target);
    await waitFor(() => expect(screen.getByRole('button', { name: /2026년 3월 19일/ })).toBeInTheDocument());
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
    expect(readDiaryDraft('user-1', '2026-03-19')).toMatchObject({ draft: { content: '저장 실패한 새 내용' } });
  });

  it.each(['privacy', 'date'] as const)('열린 %s 모달 뒤에서 완료와 폼 제출을 막는다', async kind => {
    await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '작성 내용' } });
    fireEvent.click(kind === 'privacy' ? screen.getByRole('button', { name: '전체 공개' })
      : screen.getByRole('button', { name: /2026년 3월 18일/ }));
    if (kind === 'date') {
      await waitFor(() => expect(screen.getByTestId('date-cell-2026-03-19')).toBeEnabled());
    }
    expect(screen.getByRole('button', { name: '완료' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '완료' }));
    fireEvent.submit(input.closest('form')!);
    expect(mockCreateDiary).not.toHaveBeenCalled();
    if (kind === 'privacy') {
      fireEvent.click(screen.getByRole('button', { name: /나만 보기/ }));
      expect(readDiaryDraft('user-1', '2026-03-18')).toMatchObject({ draft: { status: 'PRIVATE' } });
    }
  });

  it.each(['storage', 'settled'] as const)('날짜 이동 중 대상의 %s 확정은 오래된 응답의 저장을 막는다', async kind => {
    await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '출발 내용' } });
    fireEvent.click(screen.getByRole('button', { name: /2026년 3월 18일/ }));
    const target = await screen.findByTestId('date-cell-2026-03-19');
    await waitFor(() => expect(target).toBeEnabled());
    let resolveMonth!: (value: []) => void;
    mockGetMonthlyDiaries.mockImplementationOnce(() => new Promise(resolve => { resolveMonth = resolve; }));
    fireEvent.click(target);
    await waitFor(() => expect(resolveMonth).toBeDefined());
    if (kind === 'storage') {
      fireEvent(window, new StorageEvent('storage', {
        key: diaryDraftKey('user-1', '2026-03-19'), newValue: null,
      }));
    } else {
      fireEvent(window, new CustomEvent('diary-draft-date-settled', {
        detail: { userId: 'user-1', date: '2026-03-19' },
      }));
    }
    await act(async () => resolveMonth([]));
    expect(screen.getByRole('button', { name: /2026년 3월 18일/ })).toBeInTheDocument();
    expect(screen.getAllByText('선택한 날짜의 상태가 바뀌었어요. 다시 확인해 주세요.').length).toBeGreaterThan(0);
    expect(readDiaryDraft('user-1', '2026-03-18')).toMatchObject({ draft: { content: '출발 내용' } });
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-19'))).toBeNull();
    fireEvent.click(screen.getByTestId('date-cell-2026-03-17'));
    await waitFor(() => expect(screen.getByRole('button', { name: /2026년 3월 17일/ })).toBeInTheDocument());
  });

  it('날짜 이동 중 다른 탭에서 갱신한 출발 초안은 지우지 않는다', async () => {
    await renderReady();
    fireEvent.change(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'), { target: { value: '이동할 내용' } });
    fireEvent.click(screen.getByRole('button', { name: /2026년 3월 18일/ }));
    const target = await screen.findByTestId('date-cell-2026-03-19');
    await waitFor(() => expect(target).toBeEnabled());
    let resolveMonth!: (value: []) => void;
    mockGetMonthlyDiaries.mockImplementationOnce(() => new Promise(resolve => { resolveMonth = resolve; }));
    fireEvent.click(target);
    await waitFor(() => expect(resolveMonth).toBeDefined());
    saveDiaryDraft('user-1', '2026-03-18', '다른 탭의 새 내용', 'PRIVATE');
    await act(async () => resolveMonth([]));
    await waitFor(() => expect(screen.getByRole('button', { name: /2026년 3월 19일/ })).toBeInTheDocument());
    expect(readDiaryDraft('user-1', '2026-03-18')).toMatchObject({ draft: { content: '다른 탭의 새 내용', status: 'PRIVATE' } });
    expect(readDiaryDraft('user-1', '2026-03-19')).toMatchObject({ draft: { content: '이동할 내용' } });
  });

  it.each(['draft', 'token'] as const)('날짜 이동 중 %s 변경은 새 날짜의 저장을 막지 않는다', async kind => {
    await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '현재 내용' } });
    fireEvent.click(screen.getByRole('button', { name: /2026년 3월 18일/ }));
    const target = await screen.findByTestId('date-cell-2026-03-19');
    await waitFor(() => expect(target).toBeEnabled());
    let resolveMonth!: (value: []) => void;
    mockGetMonthlyDiaries.mockImplementationOnce(() => new Promise(resolve => { resolveMonth = resolve; }));
    fireEvent.click(target);
    await waitFor(() => expect(resolveMonth).toBeDefined());
    if (kind === 'draft') {
      localStorage.removeItem(diaryDraftKey('user-1', '2026-03-18'));
      fireEvent(window, new StorageEvent('storage', { key: diaryDraftKey('user-1', '2026-03-18'), newValue: null }));
    } else {
      fireEvent(window, new StorageEvent('storage', { key: 'am', newValue: 'renewed-token' }));
    }
    await act(async () => resolveMonth([]));
    await waitFor(() => expect(screen.getByRole('button', { name: /2026년 3월 19일/ })).toBeInTheDocument());
    const currentInput = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    await waitFor(() => expect(currentInput).toBeEnabled());
    fireEvent.change(currentInput, { target: { value: '새 날짜 마지막 입력' } });
    expect(readDiaryDraft('user-1', '2026-03-19')).toMatchObject({ draft: { content: '새 날짜 마지막 입력' } });
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
  });

  it.each(['success', 'conflict'] as const)('토큰 재확인보다 확정 등록 결과(%s)를 우선한다', async outcome => {
    let resolveCreate!: (value: unknown) => void;
    let rejectCreate!: (error: unknown) => void;
    mockCreateDiary.mockImplementationOnce(() => new Promise((resolve, reject) => {
      resolveCreate = resolve;
      rejectCreate = reject;
    }));
    const { container } = await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '제출할 내용' } });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['image'], 'photo.png', { type: 'image/png' })] },
    });
    await screen.findByText('(1장)');
    fireEvent.click(screen.getByRole('button', { name: '완료' }));
    await waitFor(() => expect(resolveCreate).toBeDefined());
    let resolveMonth!: (value: []) => void;
    mockGetMonthlyDiaries.mockImplementationOnce(() => new Promise(resolve => { resolveMonth = resolve; }));
    fireEvent(window, new StorageEvent('storage', { key: 'am', newValue: 'renewed-token' }));
    await waitFor(() => expect(resolveMonth).toBeDefined());
    await act(async () => {
      if (outcome === 'success') resolveCreate({});
      else rejectCreate({ response: { status: 409, data: {
        type: 'https://api.pikume.com/problems/diary/conflict', title: 'Conflict', status: 409,
        detail: '이미 작성한 날짜', instance: '/api/diary',
      } } });
    });
    if (outcome === 'success') await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
    else await waitFor(() => expect(screen.getByText('이미 작성한 날짜예요. 다른 날짜를 선택해 주세요.')).toBeInTheDocument());
    await act(async () => resolveMonth([]));
    const currentInput = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    expect(currentInput).toBeDisabled();
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
    fireEvent.change(currentInput, { target: { value: '되살리기' } });
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
    expect(mockPush).toHaveBeenCalledTimes(outcome === 'success' ? 1 : 0);
    if (outcome === 'conflict') expect(currentInput).toHaveValue('제출할 내용');
  });

  it('빈 탭의 공개 범위 변경은 다른 탭에서 저장한 초안을 삭제하지 않는다', async () => {
    const first = await renderReady();
    const second = render(<DiaryCreateForm date="2026-03-18" />);
    await waitFor(() => expect(within(second.container).getByPlaceholderText('오늘의 하루를 기록해보세요...')).toBeEnabled());
    fireEvent.change(within(first.container).getByPlaceholderText('오늘의 하루를 기록해보세요...'), { target: { value: '첫 탭 내용' } });
    fireEvent.click(within(second.container).getByRole('button', { name: '전체 공개' }));
    fireEvent.click(within(second.container).getByRole('button', { name: /나만 보기/ }));
    expect(readDiaryDraft('user-1', '2026-03-18')).toMatchObject({ draft: { content: '첫 탭 내용', status: 'PUBLIC' } });
    fireEvent.change(within(first.container).getByPlaceholderText('오늘의 하루를 기록해보세요...'), { target: { value: '' } });
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
  });

  it('토큰 소유자 확인이 지연되거나 실패하면 본문과 사진을 숨기고 같은 계정 확인 후 복원한다', async () => {
    const { container } = await renderReady();
    fireEvent.change(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'), { target: { value: '보호할 내용' } });
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['image'], 'photo.png', { type: 'image/png' })] },
    });
    await screen.findByText('(1장)');
    let rejectMe!: (error: unknown) => void;
    vi.mocked(getCurrentUser).mockImplementationOnce(() => new Promise((_, reject) => { rejectMe = reject; }));
    fireEvent(window, new StorageEvent('storage', { key: 'am', newValue: 'new-token' }));
    await waitFor(() => expect(rejectMe).toBeDefined());
    expect(screen.queryByDisplayValue('보호할 내용')).not.toBeInTheDocument();
    expect(screen.queryByAltText('selected photo')).not.toBeInTheDocument();
    await act(async () => rejectMe(new Error('offline')));
    expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeInTheDocument();
    expect(screen.queryByAltText('selected photo')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...')).toHaveValue('보호할 내용'));
    expect(screen.getByAltText('selected photo')).toBeInTheDocument();
  });

  it.each(['success', 'conflict'] as const)('재진입한 날짜에 이전 등록 결과(%s)가 도착하면 현재 내용을 잠그고 보존한다', async outcome => {
    window.history.pushState({}, '', '/diary/new/2026-03-18');
    let resolveCreate!: (value: unknown) => void;
    let rejectCreate!: (error: unknown) => void;
    mockCreateDiary.mockImplementationOnce(() => new Promise((resolve, reject) => {
      resolveCreate = resolve;
      rejectCreate = reject;
    }));
    const first = await renderReady();
    fireEvent.change(screen.getByPlaceholderText('오늘의 하루를 기록해보세요...'), { target: { value: '이전 제출' } });
    fireEvent.change(first.container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['image'], 'first.png', { type: 'image/png' })] },
    });
    await screen.findByText('(1장)');
    fireEvent.click(screen.getByRole('button', { name: '완료' }));
    await waitFor(() => expect(resolveCreate).toBeDefined());
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(back).toHaveBeenCalledTimes(1);
    first.unmount();
    const second = await renderReady();
    const input = screen.getByPlaceholderText('오늘의 하루를 기록해보세요...');
    fireEvent.change(input, { target: { value: '새 화면의 내용' } });
    fireEvent.change(second.container.querySelector('input[type="file"]')!, {
      target: { files: [new File(['image'], 'second.png', { type: 'image/png' })] },
    });
    await screen.findByText('(1장)');
    await act(async () => {
      if (outcome === 'success') resolveCreate({});
      else rejectCreate({ response: { status: 409, data: {
        type: 'https://api.pikume.com/problems/diary/conflict', title: 'Conflict', status: 409,
        detail: '이미 작성한 날짜', instance: '/api/diary',
      } } });
    });
    expect(input).toHaveValue('새 화면의 내용');
    expect(input).toBeDisabled();
    expect(screen.getByAltText('selected photo')).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '다시 저장' } });
    expect(localStorage.getItem(diaryDraftKey('user-1', '2026-03-18'))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /2026년 3월 18일/ }));
    const next = await screen.findByTestId('date-cell-2026-03-19');
    await waitFor(() => expect(next).toBeEnabled());
    fireEvent.click(next);
    await waitFor(() => expect(input).toBeEnabled());
    expect(input).toHaveValue('새 화면의 내용');
    expect(screen.getByAltText('selected photo')).toBeInTheDocument();
    expect(readDiaryDraft('user-1', '2026-03-19')).toMatchObject({ draft: { content: '새 화면의 내용' } });
    confirm.mockRestore();
    back.mockRestore();
  });
});
