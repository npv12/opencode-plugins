import { homedir, tmpdir } from "node:os";
import { basename, resolve } from "node:path";

// A small reader for shell command lines. It works out plain variable values and the working directory so the
// reviewer can see where a delete or script really points. It never runs anything: whatever it cannot work out
// from the text alone stays undefined, and callers must treat that as unknown.

export type Command = {
  // Words after leading assignments, with variables filled in; undefined where a value is unknown.
  words: (string | undefined)[];
  raw: string[];
  // Working directory the command runs in, or undefined when a cd could not be followed.
  cwd: string | undefined;
};
export type Parsed = { commands: Command[]; variables: Record<string, string> };

const KEYWORDS = new Set(["if", "then", "elif", "else", "while", "until", "do", "{", "}", "!", "time", "fi", "done"]);
const ASSIGNMENT = /^([A-Za-z_]\w*)=([\s\S]*)$/;
const DECLARE = new Set(["export", "local", "typeset", "declare", "readonly"]);

// End index (exclusive) of a $( ... ) starting at the "(".
function closeParen(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") i++;
    else if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return text.length;
      i = end;
    } else if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return i + 1;
  }
  return text.length;
}

type Token = { type: "word" | "separator" | "open" | "close"; text: string };

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const heredocs: { end: string; strip: boolean }[] = [];
  let word = "";
  let inWord = false;
  let heredoc: { strip: boolean } | undefined;
  const flush = () => {
    if (inWord) {
      if (heredoc) heredocs.push({ end: word.replace(/['"\\]/g, ""), strip: heredoc.strip });
      else tokens.push({ type: "word", text: word });
      heredoc = undefined;
    }
    word = "";
    inWord = false;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      if (text[i + 1] !== "\n") {
        word += text.slice(i, i + 2);
        inWord = true;
      }
      i++;
    } else if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      const stop = end < 0 ? text.length : end + 1;
      word += text.slice(i, stop);
      inWord = true;
      i = stop - 1;
    } else if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') {
        if (text[j] === "\\") j += 2;
        else if (text[j] === "$" && text[j + 1] === "(") j = closeParen(text, j + 1);
        else j++;
      }
      word += text.slice(i, j + 1);
      inWord = true;
      i = j;
    } else if ((ch === "$" || ch === "<" || ch === ">") && text[i + 1] === "(") {
      const end = closeParen(text, i + 1);
      word += text.slice(i, end);
      inWord = true;
      i = end - 1;
    } else if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      const stop = end < 0 ? text.length : end + 1;
      word += text.slice(i, stop);
      inWord = true;
      i = stop - 1;
    } else if (ch === "#" && !inWord) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (ch === "\n") {
      flush();
      tokens.push({ type: "separator", text: ch });
      // Heredoc bodies are data, not commands.
      for (const { end, strip } of heredocs.splice(0)) {
        while (i + 1 < text.length) {
          const next = text.indexOf("\n", i + 1);
          const stop = next < 0 ? text.length : next;
          const line = text.slice(i + 1, stop);
          i = stop;
          if ((strip ? line.replace(/^\t+/, "") : line) === end) break;
        }
      }
    } else if (ch === " " || ch === "\t" || ch === "\r") flush();
    else if (ch === "<" && text[i + 1] === "<") {
      flush();
      if (text[i + 2] === "<")
        i += 2; // here-string: its word is harmless as an argument
      else {
        const strip = text[i + 2] === "-";
        i += strip ? 2 : 1;
        heredoc = { strip };
      }
    } else if ((ch === "&" && text[i + 1] === ">") || (ch === "&" && /[<>]$/.test(word))) {
      word += ch; // &> and 2>&1 are redirections, not separators
      inWord = true;
    } else if (ch === ";" || ch === "&" || (ch === "|" && !/>$/.test(word))) {
      flush();
      tokens.push({ type: "separator", text: ch });
    } else if (ch === "(" && word.endsWith("=")) {
      const end = closeParen(text, i); // array assignment
      word += text.slice(i, end);
      i = end - 1;
    } else if (ch === "(" || ch === ")") {
      flush();
      tokens.push({ type: ch === "(" ? "open" : "close", text: ch });
    } else {
      word += ch;
      inWord = true;
    }
  }
  flush();
  return tokens;
}

type Variables = Map<string, string | undefined>;

function lookup(name: string, variables: Variables, cwd: string | undefined): string | undefined {
  if (variables.has(name)) return variables.get(name);
  if (name === "TMPDIR") return tmpdir();
  if (name === "HOME") return homedir();
  if (name === "PWD") return cwd;
  return undefined;
}

// The word's value, or undefined when any part of it cannot be known from the text.
function expand(raw: string, variables: Variables, cwd: string | undefined): string | undefined {
  let out = "";
  let quoted = false;
  let text = raw;
  if (/^~(?=\/|$)/.test(text)) {
    out = homedir();
    text = text.slice(1);
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") out += text[++i] ?? "";
    else if (ch === '"') quoted = !quoted;
    else if (ch === "'" && !quoted) {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return undefined;
      out += text.slice(i + 1, end);
      i = end;
    } else if (ch === "`" || ((ch === "<" || ch === ">") && text[i + 1] === "(" && !quoted)) return undefined;
    else if (ch === "$") {
      const rest = text.slice(i);
      // A fresh folder from a bare mktemp is always inside the temp folder, whatever its random name.
      const made = /^\$\(\s*mktemp(\s+-d)?\s*\)/.exec(rest);
      const named = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/.exec(rest);
      if (made) {
        out += `${tmpdir()}/mktemp-new`;
        i += made[0].length - 1;
      } else if (named) {
        const value = lookup(named[1] ?? named[2] ?? "", variables, cwd);
        if (value === undefined) return undefined;
        out += value;
        i += named[0].length - 1;
      } else if (/^\$(?:$|[\s"/.,:%])/.test(rest)) out += ch;
      else return undefined;
    } else out += ch;
  }
  return out;
}

function substitutions(raw: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charAt(i);
    if (ch === "\\") i++;
    else if (ch === "'" && !raw.slice(0, i).includes('"')) {
      const end = raw.indexOf("'", i + 1);
      if (end < 0) break;
      i = end;
    } else if (/[$<>]/.test(ch) && raw[i + 1] === "(") {
      const end = closeParen(raw, i + 1);
      found.push(raw.slice(i + 2, end - 1));
      i = end - 1;
    } else if (ch === "`") {
      const end = raw.indexOf("`", i + 1);
      if (end < 0) break;
      found.push(raw.slice(i + 1, end));
      i = end;
    }
  }
  return found;
}

export function parse(text: string, directory: string | undefined): Parsed {
  const commands: Command[] = [];
  const variables: Variables = new Map();

  // A name given two different values depends on control flow, so it counts as unknown from then on.
  const assign = (scope: Variables, name: string, value: string | undefined) =>
    scope.set(name, scope.has(name) && scope.get(name) !== value ? undefined : value);

  function run(source: string, start: string | undefined, scope: Variables, depth: number) {
    let cwd = start;
    const stack: (string | undefined)[] = [];
    let words: string[] = [];
    const finish = () => {
      let raw = words;
      words = [];
      while (raw[0] !== undefined && KEYWORDS.has(raw[0])) raw = raw.slice(1);
      const [first, second] = raw;
      if (first === undefined) return;
      if (depth < 4)
        for (const word of raw) for (const inner of substitutions(word)) run(inner, cwd, new Map(scope), depth + 1);
      if (first === "for" || first === "select") {
        if (second !== undefined) scope.set(second, undefined);
        return;
      }
      const declared = DECLARE.has(first) ? raw.slice(1).filter((word) => !word.startsWith("-")) : raw;
      if (declared.every((word) => ASSIGNMENT.test(word) || (declared !== raw && /^\w+$/.test(word)))) {
        for (const word of declared) {
          const [, name, value = ""] = ASSIGNMENT.exec(word) ?? [];
          if (name) assign(scope, name, value.startsWith("(") ? undefined : expand(value, scope, cwd));
        }
        return;
      }
      for (const word of raw) {
        const appended = /^([A-Za-z_]\w*)\+=/.exec(word)?.[1];
        if (appended) scope.set(appended, undefined);
      }
      // VAR=x cmd "$VAR": the prefix does not affect this command's own words, so it is only skipped.
      while (raw[0] !== undefined && ASSIGNMENT.test(raw[0])) raw = raw.slice(1);
      if (!raw.length) return;
      const expanded = raw.map((word) => expand(word, scope, cwd));
      commands.push({ words: expanded, raw, cwd });
      const name = expanded[0];
      if (name === "read" || name === "unset" || name === "mapfile" || name === "getopts") {
        for (const word of expanded.slice(1)) if (word && /^[A-Za-z_]\w*$/.test(word)) scope.set(word, undefined);
      } else if (name === "cd") {
        const target = raw.length === 1 ? homedir() : expanded[1];
        const known = raw[2] === undefined || /^[<>\d]/.test(raw[2]);
        if (!known || target === undefined || /^[-+]/.test(target) || /[*?[]/.test(target)) cwd = undefined;
        else if (target.startsWith("/")) cwd = resolve(target);
        else cwd = cwd === undefined ? undefined : resolve(cwd, target);
      } else if (name === "pushd" || name === "popd") cwd = undefined;
    };
    for (const token of tokenize(source)) {
      if (token.type === "word") words.push(token.text);
      else {
        finish();
        if (token.type === "open") stack.push(cwd);
        else if (token.type === "close" && stack.length) cwd = stack.pop();
      }
    }
    finish();
  }

  run(text, directory, variables, 0);
  const known: Record<string, string> = {};
  for (const [name, value] of variables) if (value !== undefined) known[name] = value.slice(0, 500);
  return { commands, variables: known };
}

// Commands that run another command given as their arguments.
const WRAPPERS = new Set(["sudo", "env", "command", "exec", "nohup", "time", "timeout", "nice", "caffeinate", "xargs"]);

// The words from the program actually run, past wrappers such as `timeout 60` or `sudo`.
function program(command: Command): { words: (string | undefined)[]; xargs: boolean } {
  let words = command.words;
  let xargs = false;
  while (words[0] !== undefined && WRAPPERS.has(basename(words[0]))) {
    xargs ||= basename(words[0]) === "xargs";
    let i = 1;
    while (i < words.length && /^(?:-.*|\d+[smh]?|[A-Za-z_]\w*=.*|\{\}|%)$/.test(words[i] ?? "")) i++;
    words = words.slice(i);
  }
  return { words, xargs };
}

// True when something is deleted at a path that cannot be worked out from the command.
export function deletesUnknownTarget(parsed: Parsed): boolean {
  return parsed.commands.some((command) => {
    const { words, xargs } = program(command);
    const name = basename(words[0] ?? "");
    if (["rm", "unlink", "trash", "shred"].includes(name)) return xargs || words.slice(1).includes(undefined);
    if (name === "find" && words.includes("-delete")) {
      const paths = words.slice(
        1,
        words.findIndex((word, i) => i > 0 && word?.startsWith("-")),
      );
      return paths.includes(undefined);
    }
    return false;
  });
}

const INTERPRETER = /^(?:(?:ba|z|da|k|fi)?sh|source|\.|python[\d.]*|node|bun|deno|tsx|ruby|perl|php|lua)$/;

// Absolute paths of files these commands may run as scripts. Relative paths follow the working directory.
export function scriptPaths(parsed: Parsed): string[] {
  const paths = new Set<string>();
  for (const { words, cwd } of parsed.commands) {
    let running = false;
    words.forEach((word, i) => {
      if (word === undefined) {
        // An unknown program such as "$NODE" may be an interpreter.
        if (i === 0) running = true;
        return;
      }
      const isPath = word.includes("/") || /\.\w+$/.test(word);
      if (isPath && !word.startsWith("-") && (i === 0 || running)) {
        if (word.startsWith("/")) paths.add(resolve(word));
        else if (cwd !== undefined) paths.add(resolve(cwd, word));
      }
      if (INTERPRETER.test(basename(word))) running = true;
      if (WRAPPERS.has(basename(word)) || (word === "--" && i > 0)) running = true;
    });
  }
  return [...paths];
}

// Branches a push must always ask about, whoever requested it.
const PROTECTED =
  /^(?:main|master|trunk|default|dev|develop|development|prod|production|stag(?:e|ing)|stable|live|gh-pages|(?:release|releases|hotfix)(?:[-/_.].*)?|v?\d+(?:\.\w+)*)$/i;
const PUSH_FLAGS = new Set(["-u", "--set-upstream", "-q", "--quiet", "-v", "--verbose", "--progress"]);
const REDIRECT = /^\d*[<>]|^&>/;

export type Git = (cwd: string, args: string[]) => Promise<string | undefined>;

// True when every push and PR command here is a routine one: a plain push of existing branches to unprotected
// branches of a named remote, or gh pr create/edit. Anything unusual or unclear returns false.
export async function routinePublish(parsed: Parsed, git: Git): Promise<boolean> {
  let found = false;
  // Branch checked out earlier in the same commands: a name, or undefined when it cannot be told.
  let switched = false;
  let branch: string | undefined;
  const created = new Set<string>();
  for (const command of parsed.commands) {
    const { words, xargs } = program(command);
    const name = basename(words[0] ?? "");
    const args = words.slice(1);
    if (name === "gh" && args[0] === "pr" && (args[1] === "create" || args[1] === "edit")) {
      if (xargs) return false;
      found = true;
      continue;
    }
    if (name !== "git") continue;
    let cwd = command.cwd;
    while (args[0] === undefined || args[0].startsWith("-")) {
      if (!args.length) break;
      if (args[0] !== "-C" || args[1] === undefined || cwd === undefined) {
        // Other global options (-c, --git-dir) can redirect a push; harmless for the rest.
        if (command.words.includes("push")) return false;
        break;
      }
      cwd = resolve(cwd, args[1]);
      args.splice(0, 2);
    }
    const verb = args[0];
    if (verb === "remote" && args.length > 1 && !["-v", "show", "get-url"].includes(args[1] ?? "")) return false;
    if (verb === "config" && !args.some((arg) => arg?.startsWith("--get") || arg === "--list")) return false;
    if (verb === "switch" || verb === "checkout") {
      const flag = args.findIndex((arg) => arg === "-c" || arg === "-b");
      switched = true;
      branch = flag > 0 ? args[flag + 1] : undefined;
      if (branch) created.add(branch);
      continue;
    }
    if (verb !== "push") continue;
    if (xargs || cwd === undefined) return false;
    const positional: string[] = [];
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (arg !== undefined && REDIRECT.test(arg)) {
        if (/[<>]$/.test(arg)) i++; // "> file" with a space
        continue;
      }
      if (arg === undefined) return false;
      if (arg.startsWith("-")) {
        if (!PUSH_FLAGS.has(arg)) return false;
      } else positional.push(arg);
    }
    const [remote, ...refs] = positional;
    if (remote !== undefined && !/^\w[\w-]*$/.test(remote)) return false; // a URL or path, not a named remote
    const head = async () => (switched ? branch : await git(cwd!, ["symbolic-ref", "--short", "HEAD"]));
    const targets: string[] = [];
    if (!refs.length) {
      if (switched) return false;
      const upstream = await git(cwd, ["rev-parse", "--abbrev-ref", "@{push}"]);
      if (!upstream) return false;
      targets.push(upstream.slice(upstream.indexOf("/") + 1));
    }
    for (const ref of refs) {
      const parts = ref.split(":");
      if (parts.length > 2 || !parts[0] || /[+*^~]/.test(ref)) return false;
      const source = parts[0].replace(/^refs\/heads\//, "");
      // Only branches: a tag push can start a release.
      if (source !== "HEAD" && !created.has(source)) {
        if (!(await git(cwd, ["show-ref", "--verify", `refs/heads/${source}`]))) return false;
      }
      const target = parts.length === 2 ? parts[1] : source === "HEAD" ? await head() : source;
      if (!target) return false;
      targets.push(target);
    }
    if (
      targets.some(
        (target) => PROTECTED.test(target.replace(/^refs\/heads\//, "")) || /^refs\/(?!heads\/)/.test(target),
      )
    )
      return false;
    found = true;
  }
  return found;
}
