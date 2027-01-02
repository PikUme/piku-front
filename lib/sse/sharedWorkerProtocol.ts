import type { AuthSession } from '@/lib/auth/sessionCoordinator';

export type SseTabToWorkerMessage =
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
      session?: AuthSession;
      clientId: string;
      token: string;
    }
  | {
      type: 'TOKEN_REFRESH_FAILED';
      session?: AuthSession;
      clientId: string;
      hasAccessToken: boolean;
    }
  | {
      type: 'UNREAD_COUNT_CHANGED';
      clientId: string;
      sessionId: string;
      count: number;
    }
  | {
      type: 'DISCONNECT';
      clientId: string;
    }
  | {
      type: 'LOGOUT';
      clientId: string;
    };

export type SseWorkerToTabMessage =
  | {
      type: 'SET_UNREAD_COUNT';
      count: number;
    }
  | {
      type: 'INCREMENT_UNREAD_COUNT';
    }
  | {
      type: 'REQUEST_TOKEN_REFRESH';
      session?: AuthSession;
    }
  | {
      type: 'AUTH_FAILED';
    };
