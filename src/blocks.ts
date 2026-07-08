/**
 * Splits a note into blocks (paragraphs) and hashes each one, so we can diff a
 * note against what we last scanned and send only the *new* blocks to the AI.
 * Cheap to store (a few hashes per note) and doubles as the dedup mechanism.
 */

export interface Block {
	hash: string;
	text: string;
}

export function splitBlocks(content: string): Block[] {
	const out: Block[] = [];
	for (const part of content.split(/\n\s*\n/)) {
		const text = part.trim();
		if (text.length > 0) out.push({ hash: hashString(text), text });
	}
	return out;
}

/** Blocks in `current` whose hash wasn't in the previously-seen set. */
export function newBlocks(current: Block[], seen: string[]): Block[] {
	const set = new Set(seen);
	return current.filter((b) => !set.has(b.hash));
}

/** djb2 string hash → base36. Stable and collision-resistant enough for blocks. */
function hashString(s: string): string {
	let h = 5381;
	for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
	return h.toString(36);
}
