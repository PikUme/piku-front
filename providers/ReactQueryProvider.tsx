'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { useState } from 'react';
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
  const accountId = useAuthStore(state => state.isLoggedIn ? state.user?.id ?? null : null);
  return <AccountQueryProvider key={accountId === null ? 'anonymous' : `user:${accountId}`}>{children}</AccountQueryProvider>;
}

export default ReactQueryProvider;
