import { expect, test } from "bun:test";
import {
  buildBtwPrompt,
  buildSessionSnapshot,
  formatInjection,
  parseModelSelector,
  qaPairs,
  type BtwMessage,
} from "../src/thread";

test("parses provider/model#variant selectors", () => {
  expect(parseModelSelector("openai/gpt-6.3-astra#low")).toEqual({
    providerID: "openai",
    id: "gpt-6.3-astra",
    variant: "low",
  });
  expect(parseModelSelector("opencode-go/hy4-flash")).toEqual({
    providerID: "opencode-go",
    id: "hy4-flash",
  });
  expect(parseModelSelector("invalid")).toBeUndefined();
});

test("builds multi-turn follow-up prompt in context and tangent modes", () => {
  const history: BtwMessage[] = [
    { role: "user", text: "What does auth.ts export?", at: 1 },
    { role: "assistant", text: "It exports login() and verifyToken().", at: 2 },
  ];

  const ctxPrompt = buildBtwPrompt({
    mode: "context",
    history,
    question: "Does verifyToken check expiry?",
    sessionSnapshot: "User: refactor auth",
  });
  expect(ctxPrompt).toContain("<<<SESSION>>>");
  expect(ctxPrompt).toContain("<<<SIDE_THREAD>>>");
  expect(ctxPrompt).toContain("What does auth.ts export?");
  expect(ctxPrompt).toContain("Does verifyToken check expiry?");

  const tanPrompt = buildBtwPrompt({
    mode: "tangent",
    history,
    question: "How does JWT exp work?",
    sessionSnapshot: "User: refactor auth",
  });
  expect(tanPrompt).not.toContain("<<<SESSION>>>");
  expect(tanPrompt).toContain("<<<SIDE_THREAD>>>");
  expect(tanPrompt).toContain("How does JWT exp work?");
});

test("formats last answer and full thread injections", () => {
  const messages: BtwMessage[] = [
    { role: "user", text: "Q1", at: 1 },
    { role: "assistant", text: "A1", at: 2 },
    { role: "user", text: "Q2", at: 3 },
    { role: "assistant", text: "A2", at: 4 },
  ];
  expect(qaPairs(messages)).toHaveLength(2);
  expect(formatInjection(messages, "last")).toBe("From /btw side question:\n\nQ: Q2\n\nA: A2");
  expect(formatInjection(messages, "thread")).toContain("Q1: Q1\nA1: A1");
  expect(formatInjection(messages, "thread")).toContain("Q2: Q2\nA2: A2");
});

test("builds session snapshot from mixed message types", () => {
  const snap = buildSessionSnapshot([
    { type: "user", text: "Fix bug" },
    { type: "assistant", content: [{ type: "text", text: "Fixed in store.ts" }] },
  ]);
  expect(snap).toContain("User: Fix bug");
  expect(snap).toContain("Assistant: Fixed in store.ts");
});
