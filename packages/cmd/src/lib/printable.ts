import { stripVTControlCharacters } from 'util';

/**
 * Server text without control characters, so that it cannot move the cursor
 * or rewrite earlier lines of the terminal. Line breaks and tabs stay.
 */
export const printable = (text: string) =>
  text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');

/**
 * Like `printable`, but removes whole escape sequences, so that the color
 * codes in Playwright errors do not leave text such as `[31m` behind.
 */
export const terminalText = (text: string) =>
  printable(stripVTControlCharacters(text));
