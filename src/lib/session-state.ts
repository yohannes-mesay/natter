/** What the browser knows about the two security levels. */
export type SessionState =
  | { authenticated: false }
  | {
      authenticated: true;
      /** Level 2: the 20-minute lock is closed. */
      locked: boolean;
      /** When the lock will close if you stop doing anything (null while locked). */
      unlockedUntil: string | null;
      /** The server's clock, so the browser can correct for a wrong device clock. */
      serverNow: string;
      idleMs: number;
      pinLength: number;
      username: string;
    };

export type AuthedState = Extract<SessionState, { authenticated: true }>;
