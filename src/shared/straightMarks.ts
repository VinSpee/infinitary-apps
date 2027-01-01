/** Text with its curly quotation marks and apostrophes written straight, each still one character at its place. */
export const straightMarks = (text: string): string =>
  text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');
