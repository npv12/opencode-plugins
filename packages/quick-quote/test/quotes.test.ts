import { describe, expect, test } from "bun:test";

const { blockquote, filterParagraphs, paragraphs, quoteTrigger, truncateParagraph, readMaxQuoteChars } = (await import(
  new URL("./quotes.js", import.meta.resolve("@npv12/opencode-quick-quote/tui")).href
)) as typeof import("../dist/quotes.js");

describe("paragraphs", () => {
  test("preserves multiline paragraphs and individual list items", () => {
    expect(paragraphs("First line\nsecond line.\n\n- One\n- Two\n\nLast.")).toEqual([
      "First line\nsecond line.",
      "- One",
      "- Two",
      "Last.",
    ]);
  });

  test("keeps fenced code and tables intact, including internal blank lines", () => {
    const code = "```ts\nconst x = 1\n\nconsole.log(x)\n```";
    const table = "| a | b |\n| - | - |\n| 1 | 2 |";
    expect(paragraphs(`Intro.\n\n${code}\n\n${table}`)).toEqual(["Intro.", code, table]);
    expect(blockquote(code)).toBe("> ```ts\n> const x = 1\n>\n> console.log(x)\n> ```");
  });

  test("normalizes CRLF and ignores separators and link definitions", () => {
    expect(paragraphs("Hello.\r\n\r\n---\r\n\r\n[ref]: https://example.com\r\n\r\nBye.")).toEqual(["Hello.", "Bye."]);
  });
});

test("triggers at the start of any logical line", () => {
  expect(quoteTrigger(">")?.query).toBe("");
  expect(quoteTrigger("My reply 🙂\n\n>Saturday")?.query).toBe("Saturday");
  expect(quoteTrigger("My reply 🙂\n\n>Saturday")?.row).toBe(2);
  expect(quoteTrigger("a >Saturday")).toBeUndefined();
  expect(quoteTrigger("\\>Saturday")).toBeUndefined();
  expect(quoteTrigger(">>Saturday")).toBeUndefined();
});

test("suppresses completion inside fenced code, including longer fences", () => {
  expect(quoteTrigger("```sh\n>out")).toBeUndefined();
  expect(quoteTrigger("~~~~\n~~~\n>out")).toBeUndefined();
  expect(quoteTrigger("```sh\n>out\n```\n>Saturday")?.query).toBe("Saturday");
});

test("filters all search words case-insensitively, retaining message order", () => {
  const items = ["Call her on Saturday.", "Send her a message.", "Saturday: call again."];
  expect(filterParagraphs(items, "SAT call")).toEqual([items[0], items[2]]);
  expect(filterParagraphs(items, "")).toEqual(items);
  expect(filterParagraphs(items, "Sunday")).toEqual([]);
});

test("matches diacritic letters with plain ASCII search, both ways", () => {
  const items = ["Návrh A: Spočítaj celé číslo.", "Žiadny návrh neostal."];
  expect(filterParagraphs(items, "spocitaj")).toEqual([items[0]]);
  expect(filterParagraphs(items, "na")).toEqual(items);
  expect(filterParagraphs(items, "žiadny")).toEqual([items[1]]);
  expect(filterParagraphs([items[0]], "cé")).toEqual([items[0]]);
});

describe("truncateParagraph", () => {
  test("leaves short quotes intact", () => {
    expect(truncateParagraph("A short paragraph.", 500)).toBe("A short paragraph.");
  });

  test("cuts long quotes at a word boundary and appends ...", () => {
    const text = "word ".repeat(200);
    const result = truncateParagraph(text, 50);
    expect(result.length).toBeLessThanOrEqual(50);
    expect(result.endsWith("...")).toBe(true);
    expect(text.startsWith(result.slice(0, -3))).toBe(true);
  });

  test("hard-cuts when no word boundary fits", () => {
    expect(truncateParagraph("x".repeat(100), 10)).toBe("xxxxxxx...");
  });

  test("handles multiline quotes and tiny limits", () => {
    expect(truncateParagraph("line one\nline two\nline three", 15)).toBe("line one...");
    expect(truncateParagraph("hello", 2)).toBe("...");
  });
});

test("maxQuoteChars accepts positive finite numbers and defaults otherwise", () => {
  expect(readMaxQuoteChars({})).toBe(150);
  expect(readMaxQuoteChars({ maxQuoteChars: 12.9 })).toBe(12);
  for (const value of [0, -1, NaN, Infinity, "20", null]) {
    expect(readMaxQuoteChars({ maxQuoteChars: value })).toBe(150);
  }
});
