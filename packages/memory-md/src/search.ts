/**
 * Full-text search over daily logs and project files.
 *
 * The index lives in this process: building it from about 4 MB of Markdown takes well under a second,
 * so there is nothing to store, share between sessions or repair.
 */
import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { basename, join } from "node:path";
import { passages, sections } from "./entries";
import type { Store } from "./store";

const PASSAGE = 1200;
const DAY = 24 * 60 * 60 * 1000;
/** A new entry scores up to this much higher than an old one with the same words. */
const RECENT_BOOST = 0.5;
const RECENT_DAYS = 30;
/** Project files hold lasting facts without a date; they rank like an entry of this age. */
const UNDATED_AGE = 20;
const COMMON = new Set(
  "a an and are as at be by did do does for from has have how i in is it my of on or our that the this to was we were what when where which who with".split(
    " ",
  ),
);

export interface Match {
  file: string;
  timestamp?: string;
  heading: string;
  /** The passage that matched best. */
  text: string;
  /** The section has more text than the passage. */
  partial: boolean;
}

interface Row {
  file: string;
  section: number;
  timestamp: string | null;
  heading: string;
  body: string;
  partial: number;
  score: number;
}

/** Matches any word; bm25 puts passages with more and rarer ones first. A name like `user_id` must match as a whole. */
function matchAny(query: string): string {
  const words = query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  const telling = words.filter((word) => !COMMON.has(word));
  return [...new Set(telling.length ? telling : words)].map((word) => `"${word}"`).join(" OR ");
}

export class Search {
  private readonly store: Store;
  private readonly db = new Database(":memory:");
  /** Indexed files and the version of each that was read. */
  private readonly indexed = new Map<string, string>();

  constructor(store: Store) {
    this.store = store;
    this.db.exec(`CREATE VIRTUAL TABLE passage USING fts5(
      title, body, file UNINDEXED, section UNINDEXED, timestamp UNINDEXED, heading UNINDEXED, partial UNINDEXED,
      tokenize = 'unicode61'
    )`);
  }

  find(
    query: string,
    { limit, period = "", at = Date.now() }: { limit: number; period?: string; at?: number },
  ): Match[] {
    this.refresh();
    const words = matchAny(query);
    if (!words) return [];
    const rows = this.db
      .prepare(
        "SELECT file, section, timestamp, heading, body, partial, -bm25(passage) AS score FROM passage WHERE passage MATCH ? AND file GLOB ? ORDER BY score DESC LIMIT 400",
      )
      .all(words, period ? `daily/${period}*` : "*") as Row[];

    const seen = new Set<string>();
    return rows
      .map((row) => ({ row, score: row.score * (1 + RECENT_BOOST * Math.exp(-age(row, at) / RECENT_DAYS)) }))
      .sort((a, b) => b.score - a.score)
      .filter(({ row }) => {
        const section = `${row.file}:${row.section}`;
        if (seen.has(section) || seen.has(row.body)) return false;
        seen.add(section).add(row.body);
        return true;
      })
      .slice(0, limit)
      .map(({ row }) => ({
        file: row.file,
        timestamp: row.timestamp ?? undefined,
        heading: row.heading,
        text: row.body,
        partial: Boolean(row.partial),
      }));
  }

  /** Reads the files that changed since the last search, in this session or outside it. */
  private refresh(): void {
    const files = [...this.store.list("daily"), ...this.store.list("project")];
    const gone = new Set(this.indexed.keys());
    for (const file of files) {
      gone.delete(file);
      const { mtimeMs, size } = statSync(join(this.store.dir, file));
      const version = `${mtimeMs}:${size}`;
      if (this.indexed.get(file) === version) continue;
      this.forget(file);
      this.add(file);
      this.indexed.set(file, version);
    }
    for (const file of gone) this.forget(file);
  }

  private add(file: string): void {
    const insert = this.db.prepare(
      "INSERT INTO passage (title, body, file, section, timestamp, heading, partial) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const [section, { timestamp, heading, text }] of sections(this.store.read(file)).entries()) {
      const parts = passages(text, PASSAGE);
      for (const part of parts) {
        insert.run(
          `${basename(file, ".md")} ${heading}`,
          part,
          file,
          section,
          timestamp ?? null,
          heading,
          parts.length > 1 ? 1 : 0,
        );
      }
    }
  }

  private forget(file: string): void {
    if (this.indexed.delete(file)) this.db.prepare("DELETE FROM passage WHERE file = ?").run(file);
  }
}

function age({ timestamp, file }: Row, at: number): number {
  const day = timestamp?.slice(0, 10) ?? (file.startsWith("daily/") ? basename(file, ".md") : "");
  const written = Date.parse(day);
  return Number.isNaN(written) ? UNDATED_AGE : Math.max(0, (at - written) / DAY);
}
