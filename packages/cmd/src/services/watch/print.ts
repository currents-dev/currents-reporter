import { dim, green, red, yellow } from '@logger';
import path from 'path';
import { terminalText } from '../../lib/printable';
import type {
  RunEndStatus,
  TerminalErrorDetail,
  TerminalRunEvent,
  TestEndStatus,
} from './events';

const RUN_END_LABELS: Record<RunEndStatus, string> = {
  passed: 'passed',
  failed: 'failed',
  cancelled: 'cancelled',
  timedOut: 'timed out',
};

const SYMBOLS: Record<TestEndStatus, string> = {
  passed: green('✓'),
  failed: red('✗'),
  timedOut: red('✗'),
  flaky: yellow('~'),
  skipped: dim('-'),
};

/** Step categories Playwright uses for setup; their steps are printed only when they fail. */
const SETUP_CATEGORIES = new Set(['hook', 'fixture']);

const DETAIL_INDENT = '      ';

type PrintedStep = {
  testId: string;
  title: string;
  depth: number;
  /** A setup step, a step in a hook, or a step inside one of them. */
  setup: boolean;
};

/**
 * Prints each test when it begins and ends, its steps as they begin, and the
 * details of an error when a step or a test fails. Tests that run at the same
 * time print their lines in between each other, so every step line starts
 * with its test's title. It stands in for a terminal view until there is one,
 * and reads the same events. Text from the server goes through `terminalText`.
 */
export function createLinePrinter(
  write: (line: string) => void,
  cwd = process.cwd()
) {
  const titles = new Map<string, string>();
  const shortTitles = new Map<string, string>();
  const steps = new Map<string, PrintedStep>();
  // The error messages already printed for the running attempt of each test:
  // a failed expect fails each step around it with the same error.
  const printedErrors = new Map<string, Set<string>>();
  // The last result of each test: a retry replaces the result before it.
  const results = new Map<string, TestEndStatus>();
  // `${testId}/${retry}` of the attempts already printed as ended.
  const endedAttempts = new Set<string>();
  let totalTests = 0;
  // The failed steps of the running attempt of each test, printed when the
  // attempt fails: a test can pass after a step fails, as with an expect
  // inside toPass or expect.poll.
  const failedSteps = new Map<string, (() => void)[]>();

  const writeError = (
    testId: string,
    error: string | undefined,
    detail: TerminalErrorDetail | undefined
  ) => {
    if (error?.trim()) {
      const printed = printedErrors.get(testId) ?? new Set<string>();
      printedErrors.set(testId, printed);
      if (printed.has(error)) return;
      printed.add(error);
      const lines = terminalText(error).split('\n');
      while (lines.length && !lines[0].trim()) lines.shift();
      lines.forEach((line) => write(`${DETAIL_INDENT}${line}`));
    }
    if (detail?.location) {
      // The path is from the machine that ran the test: shortened only when
      // it is inside the directory that `watch` runs in.
      const stored = detail.location.file;
      const relative = path.relative(cwd, stored);
      const file =
        path.isAbsolute(stored) && !relative.startsWith('..')
          ? relative
          : stored;
      write(
        dim(`${DETAIL_INDENT}at ${terminalText(file)}:${detail.location.line}`)
      );
    }
    if (detail?.snippet) {
      terminalText(detail.snippet)
        .split('\n')
        .forEach((line) => write(`${DETAIL_INDENT}${line}`));
    }
  };

  return (event: TerminalRunEvent) => {
    switch (event.type) {
      case 'runBegin':
        // The count is 0, or only part of the run, while an orchestrated run
        // is still being created.
        totalTests = event.totalTests;
        write(
          dim(
            totalTests > 0 ? `Watching ${totalTests} tests` : 'Watching the run'
          )
        );
        break;
      case 'testBegin': {
        const project = event.project
          ? `[${terminalText(event.project)}] `
          : '';
        const retry = event.retry > 0 ? ` (retry ${event.retry})` : '';
        const [file, ...title] = [event.file, ...event.title].map(terminalText);
        titles.set(event.testId, `${project}${[file, ...title].join(' › ')}`);
        // The same test can run in several projects at once.
        shortTitles.set(
          event.testId,
          `${project}${title[title.length - 1] ?? file}${retry}`
        );
        printedErrors.delete(event.testId);
        failedSteps.delete(event.testId);
        write(dim(`▸ ${titles.get(event.testId)}${retry}`));
        break;
      }
      case 'stepBegin': {
        const parent = event.parentStepId
          ? steps.get(event.parentStepId)
          : undefined;
        const step: PrintedStep = {
          testId: event.testId,
          title: terminalText(event.title),
          depth: parent ? parent.depth + 1 : 0,
          setup:
            !!parent?.setup ||
            !!event.hook ||
            SETUP_CATEGORIES.has(event.category ?? ''),
        };
        steps.set(event.stepId, step);
        if (!step.setup) write(stepLine(step, step.title));
        break;
      }
      case 'stepEnd': {
        const step = steps.get(event.stepId);
        if (!step || !event.error) break;
        const duration = dim(`${(event.durationMs / 1000).toFixed(1)}s`);
        const { testId, error, errorDetail } = event;
        failedSteps.set(testId, [
          ...(failedSteps.get(testId) ?? []),
          () => {
            write(stepLine(step, `${red('✗')} ${step.title} ${duration}`));
            writeError(testId, error, errorDetail);
          },
        ]);
        break;
      }
      case 'testEnd': {
        results.set(event.testId, event.status);
        // `RecordEvents` reports an attempt again when the result of its test
        // arrives after it, such as flaky: only the summary counts it.
        const attempt = `${event.testId}/${event.retry}`;
        if (endedAttempts.has(attempt)) break;
        endedAttempts.add(attempt);
        if (event.status === 'failed' || event.status === 'timedOut') {
          failedSteps.get(event.testId)?.forEach((print) => print());
        }
        failedSteps.delete(event.testId);
        const retry = event.retry > 0 ? ` (retry ${event.retry})` : '';
        const duration = dim(`${(event.durationMs / 1000).toFixed(1)}s`);
        write(
          `${SYMBOLS[event.status]} ${titles.get(event.testId) ?? terminalText(event.testId)}${retry} ${duration}`
        );
        if (event.status === 'failed' || event.status === 'timedOut') {
          writeError(event.testId, event.error, event.errorDetail);
        }
        break;
      }
      case 'runEnd': {
        const counts: Record<TestEndStatus, number> = {
          passed: 0,
          failed: 0,
          timedOut: 0,
          flaky: 0,
          skipped: 0,
        };
        results.forEach((status) => (counts[status] += 1));
        const result = event.status
          ? (event.status === 'passed' ? green : red)(
              `Run ${RUN_END_LABELS[event.status]}`
            )
          : 'Run ended';
        write('');
        // A run with tests but no test records, such as a Cypress run with no
        // framework in its metadata. The stream sends no count of tests, so
        // this is the count from when watch started.
        if (results.size === 0 && totalTests > 0) {
          write(`${result}. No test results were found for this run.`);
          break;
        }
        write(
          `${result}: ${counts.passed} passed, ${
            counts.failed + counts.timedOut
          } failed, ${counts.flaky} flaky, ${counts.skipped} skipped`
        );
        break;
      }
    }
  };

  function stepLine(step: PrintedStep, text: string) {
    const test = shortTitles.get(step.testId) ?? terminalText(step.testId);
    return `  ${dim(`${test} ›`)} ${'  '.repeat(step.depth)}${text}`;
  }
}
