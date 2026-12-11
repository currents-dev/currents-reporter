import { hostname } from 'os';
import { debug as _debug } from './debug';
import { appendElement, createElement, toXml, XmlElement } from './junitXml';

const debug = _debug.extend('lib');

import { Summary, TestFile, TestNode, TestState } from './types';

const HOSTNAME = hostname();

export function createTestFileEntry(file: string): TestFile {
  return {
    name: file,
    timestamp: new Date().toISOString(),
    children: [],
    hostname: HOSTNAME,
    stats: {
      failures: 0,
      skipped: 0,
      time: 0,
    },
  };
}

export function createJUnitXML(state: TestState): string {
  debug('Creating JUnit XML');
  const testsuites = createElement('testsuites', {
    name: 'root',
    ...(state.summary ? getSummaryAttrs(state.summary) : {}),
  });

  Object.values(state.testFiles).forEach((file) => {
    debug('Creating test suite element for file', file.name);
    createTestSuiteElement({
      file,
      summary: state.fileSummaries[file.name],
      parentElement: testsuites,
    });
  });

  debug('Ending XML document');
  return toXml(testsuites);
}

export function convertToMs(time: number): number {
  return Number((time / 1000).toFixed(6));
}

function flattenTests(tests: TestNode[], parentElement: XmlElement) {
  for (const test of tests) {
    debug('Flattening test', test.name, test.status);
    const isSkippedOrTodo = test.status === 'skipped' || test.status === 'todo';

    const shouldRenderAsSuite = test.isSuite && isSkippedOrTodo;
    const shouldRenderAsCase = !test.isSuite;

    // create one testcase per skipped suite
    if (shouldRenderAsSuite) {
      const testcase = appendElement(parentElement, 'testcase', {
        name: test.name,
        time: test.time,
        testNumber: test.testNumber,
      });

      appendElement(testcase, 'skipped', getSkippedAttrs(test));
    } else if (shouldRenderAsCase) {
      const testcase = appendElement(parentElement, 'testcase', {
        name: test.name,
        time: test.time,
      });

      if (test.status === 'failed') {
        const formattedMessage = `${test.failure?.message}\n${formatError(test.failure?.stack)}`;
        const failureElement = appendElement(testcase, 'failure', {
          type: test.failure?.name,
          message: formattedMessage,
        });

        const stack = test.failure?.stack;
        if (typeof stack === 'object') {
          failureElement.content = { type: 'cdata', value: formatError(stack) };
        } else if (stack !== undefined) {
          failureElement.content = { type: 'text', value: String(stack) };
        }
      } else if (isSkippedOrTodo) {
        appendElement(testcase, 'skipped', getSkippedAttrs(test));
      }
    }

    if (test.children?.length) {
      flattenTests(test.children, parentElement);
    }
  }
}

function getSkippedAttrs(test: TestNode) {
  return {
    type: test.status === 'todo' ? 'todo' : undefined,
  };
}

function createTestSuiteElement({
  file,
  summary,
  parentElement,
}: {
  file: TestFile;
  summary?: Summary;
  parentElement: XmlElement;
}) {
  const summaryAtts = summary ? getSummaryAttrs(summary) : undefined;
  const time = summaryAtts?.time ?? file.stats.time;
  const testsuite = appendElement(parentElement, 'testsuite', {
    name: getSuiteName(file.name),
    timestamp: file.timestamp,
    hostname: file.hostname,
    ...summaryAtts,
    ...file.stats,
    time,
  });
  flattenTests(file.children, testsuite);
}

function getSummaryAttrs(summary: Summary) {
  return {
    success: summary.success,
    time: convertToMs(summary.duration_ms || 0),
  };
}

function formatError(error: unknown): string {
  if (!error) return '';
  return `${JSON.stringify(error, null, 2)}\n`;
}

function getSuiteName(file: string): string {
  return file
    .replace(process.cwd(), '')
    .replace(/"/g, '&quot;')
    .replace(/^\//, '');
}
