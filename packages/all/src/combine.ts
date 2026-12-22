type Cleanup = () => Promise<void> | void;
type Part<Context> = { setup: (context: Context) => Promise<Cleanup | void> | Cleanup | void };

// Runs several plugins as one. Each is configured by its name in this plugin's options: `false` turns it off, and an
// object becomes its own options.
export function combine<Context extends { readonly options?: Readonly<Record<string, unknown>> }>(
  parts: Record<string, Part<Context>>,
) {
  return async (context: Context): Promise<Cleanup> => {
    const enabled = Object.entries(parts).filter(([name]) => context.options?.[name] !== false);
    // Started without waiting in between: a terminal plugin's setup must begin inside the host's reactive scope.
    const cleanups = await Promise.all(
      enabled.map(async ([name, part]) => {
        try {
          return await part.setup(withOptions(context, context.options?.[name]));
        } catch (error) {
          // One broken plugin must not take the others down.
          console.error(`[opencode-all] ${name} failed to start:`, error);
        }
      }),
    );
    return async () => {
      await Promise.allSettled(cleanups.map(async (cleanup) => cleanup?.()));
    };
  };
}

// The same live context with other options. Reads go to the original, so reactive values such as the theme stay live.
function withOptions<Context extends object>(context: Context, value: unknown): Context {
  const options = typeof value === "object" && value !== null ? value : {};
  return new Proxy({} as Context, {
    get: (_, key) => (key === "options" ? options : Reflect.get(context, key, context)),
    has: (_, key) => Reflect.has(context, key),
  });
}
