/**
 * Server text without control characters, so that it cannot move the cursor
 * or rewrite earlier lines of the terminal. Line breaks and tabs stay.
 */
export const printable = (text: string) =>
  text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
