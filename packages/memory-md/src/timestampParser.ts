const TIMESTAMP_REGEX = /<!--\s*(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2}:\d{2})?)\s*-->/g;

export function extractTimestamps(content: string): string[] {
  return [...content.matchAll(TIMESTAMP_REGEX)].flatMap((match) => match[1] ?? []);
}

export function removeTimestampEntries(content: string, timestamp: string): { content: string; count: number } {
  const markers = [...content.matchAll(TIMESTAMP_REGEX)];
  let updated = content;
  let count = 0;

  for (const [i, marker] of [...markers.entries()].reverse()) {
    if (marker[1] !== timestamp) continue;
    const end = markers[i + 1]?.index ?? content.length;
    updated = updated.slice(0, marker.index) + updated.slice(end);
    count++;
  }

  return { content: updated, count };
}
