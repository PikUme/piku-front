import { render, screen } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import ReactQueryProvider from '../ReactQueryProvider';
import useAuthStore from '@/components/store/authStore';

const route = vi.hoisted(() => ({ pathname: '/feed' }));
vi.mock('next/navigation', () => ({ usePathname: () => route.pathname }));

let mounts = 0;
function Probe() {
  const client = useQueryClient();
  useEffect(() => { mounts++; }, []);
  return <span>{String(client.getQueryData(['private']) ?? 'empty')}</span>;
}
const user = (id: string) => ({ id, email: id + '@example.test', nickname: id, avatar: '' });
beforeEach(() => {
  localStorage.clear();
  useAuthStore.setState({ isLoggedIn: false, authStatus: 'anonymous', user: null });
  route.pathname = '/feed';
  mounts = 0;
});

it('가입 완료 중 화면은 유지하고 이전 계정의 캐시는 가입과 새 피드에 전달하지 않는다', () => {
  const clients: ReturnType<typeof useQueryClient>[] = [];
  function Capture() {
    const client = useQueryClient();
    clients.push(client);
    return <Probe />;
  }
  useAuthStore.setState({ isLoggedIn: true, authStatus: 'authenticated', user: user('a') });
  const view = render(<ReactQueryProvider><Capture /></ReactQueryProvider>);
  clients.at(-1)!.setQueryData(['private'], 'a-data');
  route.pathname = '/signup';
  useAuthStore.setState({ isLoggedIn: false, authStatus: 'anonymous', user: null });
  view.rerender(<ReactQueryProvider><Capture /></ReactQueryProvider>);
  expect(screen.getByText('empty')).toBeInTheDocument();
  const signupClient = clients.at(-1);
  const signupMounts = mounts;
  useAuthStore.setState({ isLoggedIn: true, authStatus: 'authenticated', user: user('b') });
  view.rerender(<ReactQueryProvider><Capture /></ReactQueryProvider>);
  expect(clients.at(-1)).toBe(signupClient);
  expect(mounts).toBe(signupMounts);
  useAuthStore.setState({ isLoggedIn: true, authStatus: 'authenticated', user: user('c') });
  view.rerender(<ReactQueryProvider><Capture /></ReactQueryProvider>);
  expect(screen.getByText('empty')).toBeInTheDocument();
  route.pathname = '/feed';
  view.rerender(<ReactQueryProvider><Capture /></ReactQueryProvider>);
  expect(clients.at(-1)).not.toBe(signupClient);
  expect(screen.getByText('empty')).toBeInTheDocument();
});
