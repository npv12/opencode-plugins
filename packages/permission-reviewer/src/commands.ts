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
  // True when it only runs if the command before it succeeded (&&).
  chained: boolean;
};
export type Parsed = {
  text: string;
  commands: Command[];
  variables: Record<string, string>;
  // Every name given a value anywhere, including VAR=x in front of a command.
  assigned: string[];
  // Part of the text could not be read, so commands may be missing.
  unclear: boolean;
  // Uses if, loops, blocks or !, so not every command necessarily runs, or runs once.
  compound: boolean;
};

const KEYWORDS = new Set(["if", "then", "elif", "else", "while", "until", "do", "{", "}", "!", "fi", "done"]);
const ASSIGNMENT = /^([A-Za-z_]\w*)=([\s\S]*)$/;
const REDIRECT = /^\d*[<>]|^&>/;
const DECLARE = new Set(["export", "local", "typeset", "declare", "readonly"]);

// Index just past the quote, escape or substitution starting at i; i itself when none starts there, -1 when it
// never ends.
function skipSpan(text: string, i: number): number {
  const ch = text[i];
  const next = text[i + 1];
  if (ch === "\\") return Math.min(i + 2, text.length);
  if (ch === "'") return text.indexOf("'", i + 1) + 1 || -1;
  if ((ch === "$" || ch === "<" || ch === ">") && next === "(") return closeParen(text, i + 1);
  const ansi = ch === "$" && next === "'";
  if (ch !== '"' && ch !== "`" && !ansi) return i;
  const quote = ansi ? "'" : ch;
  for (let j = ansi ? i + 2 : i + 1; j < text.length; ) {
    if (text[j] === quote) return j + 1;
    if (text[j] === "\\") j += 2;
    else if (ch === '"' && (text[j] === "`" || (text[j] === "$" && text[j + 1] === "("))) {
      j = skipSpan(text, j);
      if (j < 0) return -1;
    } else j++;
  }
  return -1;
}

type Heredoc = { end: string; strip: boolean; quoted: boolean };

// The heredoc whose "<<" is at i, and the index just past its delimiter; undefined when it cannot be read.
function readHeredoc(text: string, i: number): { heredoc: Heredoc; next: number } | undefined {
  const strip = text[i + 2] === "-";
  let start = i + (strip ? 3 : 2);
  while (text[start] === " " || text[start] === "\t") start++;
  let next = start;
  while (next < text.length && !/[\s;&|<>()]/.test(text.charAt(next))) {
    const end = skipSpan(text, next);
    if (end < 0) return undefined;
    next = Math.max(end, next + 1);
  }
  const word = text.slice(start, next);
  if (!word || /[$`]/.test(word)) return undefined;
  return { heredoc: { end: word.replace(/['"\\]/g, ""), strip, quoted: /['"\\]/.test(word) }, next };
}

// Reads the bodies that follow the newline at i; next is the index of the last newline taken.
// Undefined when a body has no end, or joins lines with a backslash, which can hide its end.
function readBodies(text: string, i: number, heredocs: Heredoc[]): { bodies: string[]; next: number } | undefined {
  const bodies: string[] = [];
  for (const { end, strip, quoted } of heredocs) {
    const start = i + 1;
    let stop = start;
    let ended = false;
    while (!ended && i + 1 < text.length) {
      const newline = text.indexOf("\n", i + 1);
      const line = text.slice(i + 1, newline < 0 ? text.length : newline);
      stop = i + 1;
      i = newline < 0 ? text.length : newline;
      ended = (strip ? line.replace(/^\t+/, "") : line) === end;
      if (!ended && !quoted && line.endsWith("\\")) return undefined;
    }
    if (!ended) return undefined;
    // The shell still runs $( ) inside a body unless its delimiter was quoted.
    if (!quoted) bodies.push(text.slice(start, stop));
  }
  return { bodies, next: i };
}

// End index (exclusive) of a ( ... ) starting at the "(", or -1 when it never closes.
function closeParen(text: string, start: number): number {
  const arithmetic = text[start + 1] === "(";
  const heredocs: Heredoc[] = [];
  let depth = 0;
  for (let i = start; i < text.length; ) {
    const end = skipSpan(text, i);
    if (end < 0) return -1;
    if (end > i) {
      i = end;
      continue;
    }
    const ch = text[i];
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return i + 1;
    else if (ch === "#" && !arithmetic && /[\s;&|(]/.test(text.charAt(i - 1))) {
      const newline = text.indexOf("\n", i);
      if (newline < 0) return -1;
      i = newline;
      continue;
    } else if (ch === "<" && text[i + 1] === "<" && !arithmetic) {
      if (text[i + 2] === "<") i += 2;
      else {
        const read = readHeredoc(text, i);
        if (!read) return -1;
        heredocs.push(read.heredoc);
        i = read.next;
        continue;
      }
    } else if (ch === "\n") {
      const read = readBodies(text, i, heredocs.splice(0));
      if (!read) return -1;
      i = read.next;
    }
    i++;
  }
  return -1;
}

type Token = { type: "word" | "separator" | "open" | "close" | "body"; text: string };

function tokenize(text: string): { tokens: Token[]; unclear: boolean } {
  const tokens: Token[] = [];
  const heredocs: Heredoc[] = [];
  let word = "";
  let inWord = false;
  const flush = () => {
    if (inWord) tokens.push({ type: "word", text: word });
    word = "";
    inWord = false;
  };
  const stop = () => {
    flush();
    return { tokens, unclear: true };
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const array = ch === "(" && /\w\+?=$/.test(word);
    const end = array ? closeParen(text, i) : skipSpan(text, i);
    if (end < 0) return stop();
    if (end > i) {
      if (ch !== "\\" || text[i + 1] !== "\n") {
        word += text.slice(i, end);
        inWord = true;
      }
      i = end - 1;
    } else if (ch === "#" && !inWord) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (ch === "\n") {
      flush();
      // Heredoc bodies are data, not commands.
      const read = readBodies(text, i, heredocs.splice(0));
      if (!read) return stop();
      for (const body of read.bodies) tokens.push({ type: "body", text: body });
      tokens.push({ type: "separator", text: ch });
      i = read.next;
    } else if (ch === " " || ch === "\t" || ch === "\r") flush();
    else if (ch === "<" && text[i + 1] === "<") {
      flush();
      if (text[i + 2] === "<")
        i += 2; // here-string: its word is harmless as an argument
      else {
        const read = readHeredoc(text, i);
        if (!read) return stop();
        heredocs.push(read.heredoc);
        i = read.next - 1;
      }
    } else if ((ch === "&" && text[i + 1] === ">") || (ch === "&" && /[<>]$/.test(word))) {
      word += ch; // &> and 2>&1 are redirections, not separators
      inWord = true;
    } else if (ch === ";" || ch === "&" || (ch === "|" && !/>$/.test(word))) {
      flush();
      tokens.push({ type: "separator", text: ch });
    } else if (ch === "(" && text[i + 1] === "(") {
      return stop(); // (( arithmetic )) follows other rules
    } else if (ch === "(" || ch === ")") {
      flush();
      tokens.push({ type: ch === "(" ? "open" : "close", text: ch });
    } else {
      word += ch;
      inWord = true;
    }
  }
  flush();
  return { tokens, unclear: heredocs.length > 0 };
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

// The commands inside $( ), <( ), >( ) and backticks. Quotes mean nothing inside a heredoc body.
function substitutions(raw: string, body = false): string[] {
  const found: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charAt(i);
    const next = raw[i + 1];
    const quote = !body && (ch === "'" || (ch === "$" && next === "'")) && !raw.slice(0, i).includes('"');
    if (ch === "\\") i++;
    else if (quote || ch === "`" || (/[$<>]/.test(ch) && next === "(")) {
      const end = skipSpan(raw, i);
      if (end < 0) {
        found.push(raw.slice(i + 1)); // never ends, so reading it marks the whole command unclear
        break;
      }
      if (ch === "`") found.push(raw.slice(i + 1, end - 1).replace(/\\([`$\\])/g, "$1"));
      else if (!quote) found.push(raw.slice(i + 2, end - 1));
      i = end - 1;
    }
  }
  return found;
}

export function parse(text: string, directory: string | undefined): Parsed {
  const commands: Command[] = [];
  const variables: Variables = new Map();
  const assigned = new Set<string>();
  // ${ command; } runs a command in newer shells.
  let unclear = /\$\{[\s|]/.test(text);
  let compound = false;

  // A name given two different values depends on control flow, so it counts as unknown from then on.
  const assign = (scope: Variables, name: string, value: string | undefined) => {
    assigned.add(name);
    scope.set(name, scope.has(name) && scope.get(name) !== value ? undefined : value);
  };

  function run(source: string, start: string | undefined, scope: Variables, depth: number) {
    if (depth > 4) {
      unclear = true;
      return;
    }
    let cwd = start;
    let joined = "";
    // Set by an assignment after &&, which counts only for the rest of that chain.
    const tentative = new Set<string>();
    // Open ifs, loops, cases and subshells: what they set may not hold once they end.
    const blocks: { names: Set<string>; cwd: string | undefined }[] = [];
    const open = () => blocks.push({ names: new Set(), cwd });
    const forget = (block = blocks.at(-1)) => {
      for (const name of block?.names ?? []) scope.set(name, undefined);
      if (block && block.cwd !== cwd) cwd = undefined;
    };
    const stack: (string | undefined)[] = [];
    let words: string[] = [];
    const finish = () => {
      let raw = words;
      const chained = joined === "&&";
      const alternative = joined === "||";
      if (raw.length) {
        joined = "";
        if (!chained) {
          for (const name of tentative) scope.set(name, undefined);
          tentative.clear();
        }
      }
      words = [];
      for (; raw[0] !== undefined && KEYWORDS.has(raw[0]); raw = raw.slice(1)) {
        compound = true;
        if (/^(?:if|while|until)$/.test(raw[0])) open();
        else if (/^(?:fi|done)$/.test(raw[0])) forget(blocks.pop());
        else if (/^(?:else|elif)$/.test(raw[0])) forget();
      }
      for (const word of raw) for (const inner of substitutions(word)) run(inner, cwd, new Map(scope), depth + 1);
      // Redirections may come before the program: >/dev/null git push
      while (raw[0] !== undefined && REDIRECT.test(raw[0])) raw = raw.slice(/[<>]$/.test(raw[0]) ? 2 : 1);
      const [first, second] = raw;
      if (first === undefined) return;
      if (first === "for" || first === "select") {
        compound = true;
        open();
        if (second !== undefined) scope.set(second, undefined);
        return;
      }
      if (first === "case") open();
      else if (first === "esac") forget(blocks.pop());
      const declared = DECLARE.has(first) ? raw.slice(1).filter((word) => !word.startsWith("-")) : raw;
      if (declared.every((word) => ASSIGNMENT.test(word) || (declared !== raw && /^\w+$/.test(word)))) {
        for (const word of declared) {
          const [, name, value = ""] = ASSIGNMENT.exec(word) ?? [];
          if (!name) continue;
          assign(scope, name, alternative || value.startsWith("(") ? undefined : expand(value, scope, cwd));
          if (chained) tentative.add(name);
          blocks.at(-1)?.names.add(name);
        }
        return;
      }
      for (const word of raw) {
        const appended = /^([A-Za-z_]\w*)\+=/.exec(word)?.[1];
        if (appended) {
          assigned.add(appended);
          scope.set(appended, undefined);
        }
      }
      // VAR=x cmd "$VAR": the prefix does not affect this command's own words, so it is only skipped.
      for (let name; (name = ASSIGNMENT.exec(raw[0] ?? "")?.[1]); raw = raw.slice(1)) assigned.add(name);
      if (!raw.length) return;
      const expanded = raw.map((word) => expand(word, scope, cwd));
      const command = { words: expanded, raw, cwd, chained };
      commands.push(command);
      const name = expanded[0];
      const inner = nestedShell(command);
      if (inner && inner.code === undefined) unclear = true;
      else if (inner?.code) run(inner.code, cwd, inner.eval ? scope : new Map(), depth + 1);
      if (name === "printf" && expanded[1]?.startsWith("-v")) {
        scope.set(expanded[1].slice(2) || (expanded[2] ?? ""), undefined);
      } else if (name === "read" || name === "unset" || name === "mapfile" || name === "getopts") {
        for (const word of expanded.slice(1)) if (word && /^[A-Za-z_]\w*$/.test(word)) scope.set(word, undefined);
      } else if (name === "cd") {
        const target = raw.length === 1 ? homedir() : expanded[1];
        const known = raw[2] === undefined || /^[<>\d]/.test(raw[2]);
        if (!known || target === undefined || /^[-+]/.test(target) || /[*?[]/.test(target)) cwd = undefined;
        else if (target.startsWith("/")) cwd = resolve(target);
        else cwd = cwd === undefined ? undefined : resolve(cwd, target);
      } else if (name === "pushd" || name === "popd") cwd = undefined;
    };
    const read = tokenize(source);
    unclear ||= read.unclear;
    for (const token of read.tokens) {
      if (token.type === "word") words.push(token.text);
      else if (token.type === "body") {
        for (const inner of substitutions(token.text, true)) run(inner, cwd, new Map(scope), depth + 1);
      } else {
        finish();
        if (token.type === "separator") joined += token.text;
        if (token.type === "open") {
          stack.push(cwd);
          open();
        } else if (token.type === "close" && stack.length) {
          forget(blocks.pop());
          cwd = stack.pop();
        }
      }
    }
    finish();
  }

  run(text, directory, variables, 0);
  const known: Record<string, string> = {};
  for (const [name, value] of variables) if (value !== undefined) known[name] = value.slice(0, 500);
  return { text, commands, variables: known, assigned: [...assigned], unclear, compound };
}

// Commands that run another command given as their arguments, with their flags that take a separate value.
const WRAPPERS: Record<string, string> = {
  sudo: "-u -g -h -p -C -D -R -T -U -r -t --user --group",
  doas: "-u -C",
  env: "-u -C -P --unset --chdir",
  command: "",
  exec: "-a",
  nohup: "",
  setsid: "",
  time: "-o -f",
  timeout: "-s -k --signal --kill-after",
  gtimeout: "-s -k --signal --kill-after",
  nice: "-n",
  stdbuf: "-i -o -e",
  caffeinate: "-t -w",
  xargs: "-I -J -L -n -P -R -s -S -E -d -a",
};
const isWrapper = (word: string) => Object.hasOwn(WRAPPERS, basename(word));

// The words from the program actually run, past wrappers such as `timeout 60` or `sudo`, and those wrappers.
function program(command: Command): { words: (string | undefined)[]; wrappers: string[]; flags: boolean } {
  let words = command.words;
  let flags = false;
  const wrappers: string[] = [];
  while (words[0] !== undefined && isWrapper(words[0])) {
    const name = basename(words[0]);
    const valued = (WRAPPERS[name] ?? "").split(" ");
    wrappers.push(name);
    let i = 1;
    for (; i < words.length; i++) {
      const word = words[i] ?? "";
      if (word.startsWith("-")) {
        flags = true;
        if (valued.includes(word)) i++;
      } else if (!/^(?:[\d.]+[smhd]?|[A-Za-z_]\w*=[\s\S]*|[{}])$/.test(word)) break;
    }
    words = words.slice(i);
  }
  return { words, wrappers, flags };
}

// Code given to a shell, eval or trap; code is undefined when its text is not known.
function nestedShell(command: Command): { code: string | undefined; eval: boolean } | undefined {
  const { words, wrappers } = program(command);
  const name = basename(words[0] ?? "");
  const unknown = { code: undefined, eval: false };
  if (wrappers.includes("env") && command.words.some((word) => /^(?:-\w*S|--split)/.test(word ?? ""))) return unknown;
  // xargs puts its input into the code.
  if (wrappers.includes("xargs") && SHELL.test(name)) return unknown;
  if (name === "eval") {
    const rest = words.slice(1);
    return { code: rest.includes(undefined) ? undefined : rest.join(" "), eval: true };
  }
  if (name === "trap") return words.length > 1 ? { code: words[1], eval: true } : undefined;
  if (name === "find") {
    const runs = words.some((word, i) => FIND_EXEC.test(word ?? "") && SHELL.test(basename(words[i + 1] ?? "sh")));
    return runs ? unknown : undefined;
  }
  if (!SHELL.test(name)) return undefined;
  const flag = words.findIndex((word, i) => i > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(word ?? ""));
  if (flag > 0) return { code: words.slice(flag + 1).find((word) => !word?.startsWith("-")), eval: false };
  // Without a script file it reads its commands from a heredoc or a pipe.
  return words.slice(1).some((word) => !word || !/^(?:-|\d*[<>])/.test(word)) ? undefined : unknown;
}

const SHELL = /^(?:ba|z|da|k)?sh$/;
const FIND_EXEC = /^-(?:exec|ok)(?:dir)?$/;
const DELETERS = new Set(["rm", "unlink", "trash", "shred"]);

// True when something is deleted at a path that cannot be worked out from the command.
export function deletesUnknownTarget(parsed: Parsed): boolean {
  if (parsed.unclear && /\b(?:rm|unlink|trash|shred)\b|-delete\b/.test(parsed.text)) return true;
  return parsed.commands.some((command) => {
    // An unknown first word may be empty or a wrapper: $SUDO rm
    const start = command.words.findIndex((word) => word !== undefined);
    const { words, wrappers } = program({ ...command, words: command.words.slice(Math.max(start, 0)) });
    const name = basename(words[0] ?? "");
    const unknown = (path: string | undefined) =>
      path === undefined || (command.cwd === undefined && !path.startsWith("/"));
    if (DELETERS.has(name)) {
      const targets = words
        .slice(1)
        .filter((word) => word === undefined || !(word.startsWith("-") || REDIRECT.test(word)));
      return wrappers.includes("xargs") || targets.some(unknown);
    }
    if (name !== "find") return false;
    const exec = words.findIndex((word) => FIND_EXEC.test(word ?? ""));
    const runs = exec > 0 && DELETERS.has(basename(words[exec + 1] ?? ""));
    if (!runs && !words.includes("-delete")) return false;
    let first = 1;
    while (/^-[HLPEXdsx]+$/.test(words[first] ?? "")) first++;
    const length = words.slice(first).findIndex((word) => word !== undefined && /^[-(!]/.test(word));
    const paths = words.slice(first, first + length);
    return (paths.length ? paths : ["."]).some(unknown) || (runs && words.slice(exec).includes(undefined));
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
      if (isWrapper(word) || (word === "--" && i > 0)) running = true;
    });
  }
  return [...paths];
}

// Branches a push must always ask about, whoever requested it.
const PROTECTED =
  /^(?:main|master|trunk|default|dev|develop|development|prod|production|stag(?:e|ing)|stable|live|gh-pages|(?:release|releases|hotfix)(?:[-/_.].*)?|v?\d+(?:\.\w+)*)$/i;
const PUSH_FLAGS = new Set(["-u", "--set-upstream", "-q", "--quiet", "-v", "--verbose", "--progress"]);

export type Git = (cwd: string, args: string[]) => Promise<string | undefined>;

// Programs that may share a command line with a push: none of them can run another program or reach the network.
const HARMLESS = new Set(
  "cd echo printf cat head tail grep ls pwd true false : sleep jq wc tr cut mktemp date set".split(" "),
);
const PLAIN_WRAPPERS = new Set(["timeout", "gtimeout", "time", "command", "nohup"]);
const GIT_VERBS = new Set(
  "add commit status diff log show fetch pull merge rev-parse remote config branch switch checkout push".split(" "),
);
// Variables that change which program, repository, account or config a push uses.
const REDIRECTING =
  /^(?:GIT_(?!TERMINAL_PROMPT$)\w*|GH_\w*|GITHUB_\w*|SSH_\w*|LD_\w*|DYLD_\w*|XDG_\w*|PATH|HOME|ENV|BASH_ENV|ZDOTDIR|IFS|CDPATH)$/;
// Files that hold git's settings and hooks.
const GIT_FILES = /(?:^|\/)\.(?:git(?:\/|config|$)|husky(?:\/|$)|config\/git(?:\/|$))/;

// The word without its quoted and substituted parts.
function unquoted(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; ) {
    const end = skipSpan(raw, i);
    if (end < 0) break;
    if (end === i) out += raw[i++];
    else i = end;
  }
  return out;
}

// Files this command's redirections write to, undefined where the name is unknown.
function writes({ raw, words }: Command): (string | undefined)[] {
  return raw.flatMap((word, i) => {
    const bare = unquoted(word);
    if (!bare.includes(">") || /^\d*>&\d$/.test(word)) return [];
    // "> file" has its name in the next word; `>"$F"` is one word whose bare part is only the operator.
    return [/>[|&]?$/.test(word) ? words[i + 1] : words[i]?.replace(/^[\s\S]*>[|&]?/, "")];
  });
}

// Arguments without redirections.
function plainArguments(words: (string | undefined)[]): (string | undefined)[] {
  return words.filter((word, i) => {
    const before = words[i - 1];
    return !(word && REDIRECT.test(word)) && !(before && REDIRECT.test(before) && /[<>]$/.test(before));
  });
}

// True when this is a routine publish: a plain push of existing branches to unprotected branches of a named remote,
// or gh pr create/edit. Everything else on the command line must be known and harmless, so anything unusual,
// unclear or simply not recognised returns false.
export async function routinePublish(parsed: Parsed, git: Git): Promise<boolean> {
  if (parsed.unclear || parsed.compound || parsed.assigned.some((name) => REDIRECTING.test(name))) return false;
  let found = false;
  // The last branch switch: the branch is undefined when it cannot be told, or when the switch may have failed.
  let switched: { cwd: string | undefined; branch: string | undefined } | undefined;
  const created = new Set<string>();
  for (const command of parsed.commands) {
    const { words, wrappers, flags } = program(command);
    const [name, ...args] = words;
    if (name === undefined || flags || wrappers.some((wrapper) => !PLAIN_WRAPPERS.has(wrapper))) return false;
    // Writing git's own config or hooks could change what a push does.
    const isGitFile = (path: string | undefined) =>
      path === undefined || GIT_FILES.test(path) || GIT_FILES.test(`${command.cwd ?? ""}/${path}`);
    if (writes(command).some(isGitFile)) return false;
    if (name !== "git" && name !== "gh") {
      if (!HARMLESS.has(name)) return false;
      // Shells run $( ) found inside an array index, even a quoted one, and printf -v sets a variable.
      if (args.some((arg) => /\[[\s\S]*(?:\$\(|`)/.test(arg ?? "") || (name === "printf" && arg?.startsWith("-v"))))
        return false;
    }
    if (switched && !command.chained) switched.branch = undefined;
    if (name === "gh") {
      const action = args.slice(0, 2).join(" ");
      if (action === "pr create" || action === "pr edit") found = true;
      else if (!/^(?:pr (?:view|list|status|checks|diff)|repo view|auth status)$/.test(action)) return false;
      continue;
    }
    if (name !== "git") continue;
    let cwd = command.cwd;
    while (args[0] === "-C") {
      if (args[1] === undefined || cwd === undefined) return false;
      cwd = resolve(cwd, args[1]);
      args.splice(0, 2);
    }
    if (args[0] === "--no-pager") args.shift();
    // Also refuses aliases and other global options (-c, --git-dir), which can redirect a push.
    const [verb, ...rest] = plainArguments(args);
    if (verb === undefined || !GIT_VERBS.has(verb)) return false;
    if (verb === "remote" && !/^(?:|-v|(?:show|get-url) [^ ]*)$/.test(rest.join(" "))) return false;
    if (verb === "config" && !/^--(?:get|list)$/.test(rest[0] ?? "")) return false;
    if (verb === "branch" && !rest.every((arg) => /^(?:--show-current|--list|-a|-r|-vv?)$/.test(arg ?? "")))
      return false;
    // --upload-pack names a program to run and --output a file to write; git also accepts both shortened.
    if (!["add", "commit", "push"].includes(verb) && rest.includes(undefined)) return false;
    if (rest.some((arg) => /^--(?:up|ou)/.test(arg ?? ""))) return false;
    if (verb === "switch" || verb === "checkout") {
      const flag = rest.findIndex((arg) => arg === "-c" || arg === "-b");
      const branch = flag < 0 ? undefined : rest[flag + 1];
      switched = { cwd, branch };
      if (branch) created.add(branch);
    }
    if (verb !== "push") continue;
    if (cwd === undefined || (switched && switched.cwd !== cwd)) return false;
    const positional: string[] = [];
    for (const arg of rest) {
      if (arg === undefined) return false;
      if (!arg.startsWith("-")) positional.push(arg);
      else if (!PUSH_FLAGS.has(arg)) return false;
    }
    const [remote, ...refs] = positional;
    if (remote !== undefined && !/^\w[\w-]*$/.test(remote)) return false; // a URL or path, not a named remote
    const targets: string[] = [];
    if (!refs.length) {
      if (switched) return false;
      const upstream = await git(cwd, ["rev-parse", "--abbrev-ref", "@{push}"]);
      if (!upstream) return false;
      targets.push(upstream.slice(upstream.indexOf("/") + 1));
    }
    for (const ref of refs) {
      const [from = "", to, ...more] = ref.split(":");
      if (more.length || !from || to === "") return false;
      const source = from.replace(/^refs\/heads\//, "");
      // Only branches: a tag push can start a release.
      if (source !== "HEAD" && !created.has(source)) {
        if (!(await git(cwd, ["show-ref", "--verify", `refs/heads/${source}`]))) return false;
      }
      const head = switched ? switched.branch : await git(cwd, ["symbolic-ref", "--short", "HEAD"]);
      const target = to ?? (source === "HEAD" ? head : source);
      if (!target) return false;
      targets.push(target);
    }
    for (const target of targets) {
      const branch = target.replace(/^(?:refs\/)?heads\//, "");
      if (!/^[\w./#-]+$/.test(branch) || /^(?:refs|heads|tags|remotes)\//.test(branch) || PROTECTED.test(branch))
        return false;
    }
    found = true;
  }
  return found;
}
