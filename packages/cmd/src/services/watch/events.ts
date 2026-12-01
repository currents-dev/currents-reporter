/**
 * The event stream of a run that `currents watch` produces and a terminal
 * view consumes. The Playwright reporter will produce the same events locally,
 * so the shape is shared: change it only together with that reporter.
 */
export type TerminalRunEvent =
  | { type: 'runBegin'; totalTests: number; startedAt: number; runUrl?: string }
  | {
      type: 'testBegin';
      testId: string;
      title: string[];
      file: string;
      project?: string;
      worker: string;
      retry: number;
    }
  | {
      type: 'testEnd';
      testId: string;
      status: TestEndStatus;
      durationMs: number;
      retry: number;
      error?: string;
      errorDetail?: TerminalErrorDetail;
      testUrl?: string;
    }
  | {
      type: 'runEnd';
      /** None for a run recorded before Currents stored the status of runs. */
      status?: RunEndStatus;
    };

/** Where an error was thrown, and the code around it as the reporter formatted it. */
export type TerminalErrorDetail = {
  location?: { file: string; line: number };
  snippet?: string;
};

export type TestEndStatus =
  | 'passed'
  | 'failed'
  | 'flaky'
  | 'skipped'
  | 'timedOut';
export type RunEndStatus = 'passed' | 'failed' | 'cancelled' | 'timedOut';
