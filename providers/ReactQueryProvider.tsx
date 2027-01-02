'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { useState } from 'react';
import { usePathname } from 'next/navigation';
import useAuthStore from '@/components/store/authStore';

type Props = {
  children: React.ReactNode;
};

function AccountQueryProvider({ children }: Props) {
  const [client] = useState(
    new QueryClient({
      defaultOptions: {
        queries: {
          refetchOnWindowFocus: false,
          retry: false,
        },
      },
    }),
  );

  return (
    <QueryClientProvider client={client}>
      {children}
      {/* <ReactQueryDevtools initialIsOpen={false} /> */}
    </QueryClientProvider>
  );
}

// 계정이 바뀌면 화면 상태와 조회 캐시를 함께 새로 만든다.
function ReactQueryProvider({ children }: Props) {
  const pathname = usePathname();
  const accountId = useAuthStore(state => state.isLoggedIn ? state.user?.id ?? null : null);
  // 가입 화면에는 공개 조회만 있다. 완료 연출이 로그인 직후 해제되지 않도록 전용 캐시를 유지한다.
  const scope = pathname === '/signup' ? 'signup' : accountId === null ? 'anonymous' : `user:${accountId}`;
  return <AccountQueryProvider key={scope}>{children}</AccountQueryProvider>;
}

export default ReactQueryProvider;
