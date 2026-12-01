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
      type: 'stepBegin';
      testId: string;
      stepId: string;
      title: string;
      category?: string;
      location?: { file: string; line: number };
      /** The step this one runs inside; none for a step at the top of the test. */
      parentStepId?: string;
      /** The hook or fixture the step runs in; none for a step of the test. */
      hook?: StepHook;
    }
  | {
      type: 'stepEnd';
      testId: string;
      stepId: string;
      durationMs: number;
      error?: string;
      errorDetail?: TerminalErrorDetail;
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

/** `before` and `after` are fixtures and Playwright's Before and After Hooks steps. */
export type StepHook =
  | 'before'
  | 'beforeAll'
  | 'beforeEach'
  | 'afterEach'
  | 'afterAll'
  | 'after';

export type TestEndStatus =
  | 'passed'
  | 'failed'
  | 'flaky'
  | 'skipped'
  | 'timedOut';
export type RunEndStatus = 'passed' | 'failed' | 'cancelled' | 'timedOut';
