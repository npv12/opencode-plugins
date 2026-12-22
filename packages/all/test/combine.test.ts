import { expect, spyOn, test } from "bun:test";
import { combine } from "../src/combine";

type Context = { options?: Record<string, unknown>; theme: string };

test("passes each plugin its own options and a live view of the context", async () => {
  const seen: Record<string, Context> = {};
  const part = (name: string) => ({ setup: (context: Context) => void (seen[name] = context) });
  let theme = "dark";
  const context: Context = {
    options: { b: { model: "x" }, c: false, d: true },
    get theme() {
      return theme;
    },
  };
  await combine<Context>({ a: part("a"), b: part("b"), c: part("c"), d: part("d") })(context);
  expect(Object.keys(seen)).toEqual(["a", "b", "d"]);
  expect(seen.a?.options).toEqual({});
  expect(seen.b?.options).toEqual({ model: "x" });
  expect(seen.d?.options).toEqual({});
  theme = "light";
  expect(seen.a?.theme).toBe("light");
});

test("a plugin that fails to start or stop does not affect the others", async () => {
  const error = spyOn(console, "error").mockImplementation(() => {});
  const stopped: string[] = [];
  const stop = await combine<Context>({
    throws: {
      setup() {
        throw new Error("broken");
      },
    },
    rejects: { setup: () => Promise.reject(new Error("broken")) },
    badCleanup: {
      setup: () => () => {
        throw new Error("broken");
      },
    },
    good: { setup: () => () => void stopped.push("good") },
  })({ theme: "dark" });
  expect(error).toHaveBeenCalledTimes(2);
  await stop();
  expect(stopped).toEqual(["good"]);
  error.mockRestore();
});

test("every setup starts before anything is awaited", () => {
  const started: string[] = [];
  const part = (name: string) => ({ setup: async () => void started.push(name) });
  void combine<Context>({ a: part("a"), b: part("b") })({ theme: "dark" });
  expect(started).toEqual(["a", "b"]);
});
