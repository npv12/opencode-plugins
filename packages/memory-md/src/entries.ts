/** The format of a memory file: entries marked with `<!-- YYYY-MM-DD HH:MM:SS -->`, split further at headings. */

const MARKER = /^<!--\s*(\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}:\d{2})?)\s*-->[ \t]*$/gm;
const HEADING = /^#{1,3}\s+(.+)$/;

export interface Section {
  /** When the entry was written; missing for text without a marker. */
  timestamp?: string;
  heading: string;
  /** The section as written, heading included. */
  text: string;
}

/** Where each entry starts and ends. Text before the first marker is an entry without a timestamp. */
function entries(content: string): Array<{ timestamp?: string; start: number; body: number; end: number }> {
  const markers = [...content.matchAll(MARKER)];
  const first = markers[0]?.index ?? content.length;
  return [
    { start: 0, body: 0, end: first },
    ...markers.map((marker, i) => ({
      timestamp: marker[1],
      start: marker.index,
      body: marker.index + marker[0].length,
      end: markers[i + 1]?.index ?? content.length,
    })),
  ];
}

export function sections(content: string): Section[] {
  return entries(content).flatMap(({ timestamp, body, end }) =>
    content
      .slice(body, end)
      .split(/^(?=#{2,3}\s)/m)
      .map((part) => part.trim())
      .filter(Boolean)
      .map((text) => ({
        timestamp,
        heading: HEADING.exec(text.split("\n", 1)[0]!)?.[1]?.trim() ?? "",
        text,
      })),
  );
}

/** Cuts text into passages of at most `limit` characters, at a line or word where possible. */
export function passages(text: string, limit: number): string[] {
  const result: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const line = rest.lastIndexOf("\n", limit);
    const space = rest.lastIndexOf(" ", limit);
    const end = line > limit / 2 ? line : space > limit / 2 ? space : limit;
    result.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  return rest ? [...result, rest] : result;
}
