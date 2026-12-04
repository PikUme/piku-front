import { act, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ProfileRedirectPage from './page';

const { mockReplace } = vi.hoisted(() => ({
  mockReplace: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
}));

vi.mock('@/components/auth/RequireAuth', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/store/authStore', () => ({
  default: (selector: (state: { user: { id: string } }) => unknown) =>
    selector({ user: { id: 'user-1' } }),
}));

describe('ProfileRedirectPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('현재 사용자 프로필로 이동이 지연(200ms 이상)될 때만 스켈레톤을 표시한다', async () => {
    vi.useFakeTimers();
    try {
      render(<ProfileRedirectPage />);

      expect(mockReplace).toHaveBeenCalledWith('/profile/user-1');
      expect(screen.queryByRole('status')).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(200);
      });

      expect(screen.getByRole('status')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
