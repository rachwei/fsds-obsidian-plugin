import type { Card as FsrsCard } from 'ts-fsrs';

/** How a card was captured. Manual/heuristic are reconciled with note text; AI persists. */
export type CardSource = 'manual' | 'heuristic' | 'ai';

/** A concept produced by an extractor (heuristic or AI), before it becomes a card. */
export interface ExtractedConcept {
	term: string;
	/** Context line — used to build a cloze prompt when there's no explicit Q/A. */
	sentence: string;
	question?: string;
	answer?: string;
	source: CardSource;
}

/**
 * A single thing to recall. The FSRS state lives in `fsrs`; everything else is
 * context we build the prompt from and metadata used for queue weighting.
 */
export interface RecallCard {
	/** Stable id: `${filePath}::${term.toLowerCase()}`. Survives text edits. */
	id: string;
	filePath: string;
	term: string;
	/** The line the term appears in — cloze source when there's no explicit Q/A. */
	sentence: string;
	/** Explicit question/answer (definition lines, AI concepts). */
	question?: string;
	answer?: string;
	source: CardSource;
	tags: string[];
	createdAt: number;
	/**
	 * True when the card came from a note edited that day (live edit or AI scan
	 * of changed blocks) — i.e. genuine "learned today". False for bulk-backfill
	 * captures of pre-existing notes, which are reviewable but not day-logged.
	 */
	fromEdit: boolean;
	priority: number;
	fsrs: FsrsCard;
}

/** A per-note digest — kept separate so summaries never blend across notes. */
export interface NoteDigest {
	note: string;
	theme: string;
	summary: string;
}

/** One day's overview, keyed by start-of-day epoch ms (as a string). */
export interface DailyEntry {
	/** One digest per note changed that day. */
	notes: NoteDigest[];
	/** The random "throwback" note surfaced that day (its display name). */
	throwback?: string;
}

/** Shape of the blob we hand to Obsidian's saveData / get back from loadData. */
export interface PersistedData {
	version: number;
	settings?: unknown;
	cards?: Record<string, RecallCard>;
	/** Ids the user "stopped reviewing" — never re-created. */
	ignored?: string[];
	/** Per-note block hashes last seen by the AI scan (for diffing). */
	blocks?: Record<string, string[]>;
	/** Per-day synthesized themes, keyed by start-of-day epoch ms string. */
	dailyLog?: Record<string, DailyEntry>;
	/** Token budget counter state. */
	budget?: { day: string; keyHash: string; input: number; output: number };
	/** Epoch ms of the last completed scan, for catch-up cap scaling. */
	lastScanAt?: number;
}
