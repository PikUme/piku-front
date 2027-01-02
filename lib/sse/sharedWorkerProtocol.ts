import type { AuthSession } from '@/lib/auth/sessionCoordinator';

export type SseTabToWorkerMessage =
  | { type: 'PING'; clientId: string }
  | {
      type: 'CONNECT';
      clientId: string;
      token: string;
      serverUrl: string;
      session?: AuthSession;
    }
  | {
      type: 'VISIBILITY_VISIBLE';
      session?: AuthSession;
      clientId: string;
      token: string | null;
    }
  | {
      type: 'SESSION_CHANGED';
      clientId: string;
      session: AuthSession;
    }
  | {
      type: 'TOKEN_REFRESHED';
      requestId?: number;
      session?: AuthSession;
      clientId: string;
      token: string;
    }
  | {
      type: 'TOKEN_REFRESH_FAILED';
      requestId?: number;
      session?: AuthSession;
      clientId: string;
      hasAccessToken: boolean;
    }
  | {
      type: 'UNREAD_COUNT_CHANGED';
      clientId: string;
      sessionId: string;
      count: number;
      expectedCount?: number;
      changeId?: string;
    }
  | { type: 'SUSPEND_SESSION'; clientId: string; session: AuthSession }
  | { type: 'REFRESH_UNREAD_COUNT'; clientId: string; sessionId: string }
  | {
      type: 'DISCONNECT';
      clientId: string;
    }
  | {
      type: 'LOGOUT';
      clientId: string;
    };

export type SseWorkerToTabMessage =
  | { type: 'PORT_EXPIRED' }
  | { type: 'PORT_REJECTED' }
  | { type: 'READY' }
  | {
      type: 'SET_UNREAD_COUNT';
      count: number;
      snapshot?: boolean;
      changeId?: string;
    }
  | {
      type: 'INCREMENT_UNREAD_COUNT';
    }
  | {
      type: 'REQUEST_TOKEN_REFRESH';
      requestId?: number;
      session?: AuthSession;
    }
  | {
      type: 'AUTH_FAILED';
    };
