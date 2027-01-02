import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';

Object.defineProperty(window, 'scrollTo', {
  configurable: true,
  value: vi.fn(),
});

// jsdom에는 Web Locks가 없어 같은 프로세스의 테스트 요청을 직렬화한다.
const locks = new Map<string, Promise<unknown>>();
Object.defineProperty(navigator, 'locks', {
  configurable: true,
  value: {
    request: (name: string, callback: () => Promise<unknown>) => {
      const result = (locks.get(name) ?? Promise.resolve()).catch(() => {}).then(callback);
      locks.set(name, result);
      void result.finally(() => { if (locks.get(name) === result) locks.delete(name); }).catch(() => {});
      return result;
    },
  },
});
