import { App, TFile } from 'obsidian';
import { RecallCard, ExtractedConcept } from './types';
import { Scheduler, ReviewGrade } from './scheduler';

const WORK_CENTERED_BOOST = 100;
const RECENCY_BOOST = 50;
const RECENCY_MAX_REPS = 2;

/**
 * The persistent card deck + FSRS scheduling. Capture now happens entirely in
 * the daily AI scan (see scanner.ts), which calls addConcept; the store keeps
 * the cards, schedules them, and groups them for the daily overview.
 */
export class CardStore {
	private cards = new Map<string, RecallCard>();
	private ignored = new Set<string>();

	constructor(
		private app: App,
		private scheduler: Scheduler,
		private persist: () => Promise<void>,
	) {}

	setScheduler(scheduler: Scheduler): void {
		this.scheduler = scheduler;
	}

	get all(): RecallCard[] {
		return [...this.cards.values()];
	}

	get size(): number {
		return this.cards.size;
	}

	private static idFor(filePath: string, term: string): string {
		return `${filePath}::${term.toLowerCase()}`;
	}

	// --- persistence ---------------------------------------------------------

	load(record: Record<string, RecallCard> | undefined, ignored?: string[]): void {
		this.cards.clear();
		this.ignored = new Set(ignored ?? []);
		if (!record) return;
		for (const [id, c] of Object.entries(record)) this.cards.set(id, reviveCard(c));
	}

	serialize(): Record<string, RecallCard> {
		const out: Record<string, RecallCard> = {};
		for (const [id, c] of this.cards) out[id] = c;
		return out;
	}

	ignoredList(): string[] {
		return [...this.ignored];
	}

	/** Migration: wipe the deck for a clean start under the new daily-scan model. */
	resetDeck(): void {
		this.cards.clear();
	}

	/** How many cards were created since `startOfDay` (for the daily cap). */
	createdTodayCount(startOfDay: number): number {
		let n = 0;
		for (const c of this.cards.values()) if (c.createdAt >= startOfDay) n++;
		return n;
	}

	// --- capture (from the daily scan) ---------------------------------------

	/** Create an AI-captured concept card, or refresh an existing one. */
	async addConcept(
		filePath: string,
		c: ExtractedConcept,
		tags: string[],
		fromEdit: boolean,
	): Promise<boolean> {
		const id = CardStore.idFor(filePath, c.term);
		if (this.ignored.has(id)) return false;
		const now = new Date();
		const existing = this.cards.get(id);
		if (existing) {
			existing.tags = tags;
			if (c.question) existing.question = c.question;
			if (c.answer) existing.answer = c.answer;
			return false;
		}
		this.cards.set(id, {
			id,
			filePath,
			term: c.term,
			sentence: c.sentence,
			question: c.question,
			answer: c.answer,
			source: c.source,
			tags,
			createdAt: now.getTime(),
			fromEdit,
			priority: 0,
			fsrs: this.scheduler.newCard(now),
		});
		await this.persist();
		return true;
	}

	async removeFile(path: string): Promise<void> {
		let removed = 0;
		for (const [id, c] of this.cards) {
			if (c.filePath === path) {
				this.cards.delete(id);
				removed++;
			}
		}
		if (removed) await this.persist();
	}

	async renameFile(oldPath: string, file: TFile): Promise<void> {
		let changed = false;
		for (const c of [...this.cards.values()]) {
			if (c.filePath !== oldPath) continue;
			this.cards.delete(c.id);
			c.filePath = file.path;
			c.id = CardStore.idFor(file.path, c.term);
			this.cards.set(c.id, c);
			changed = true;
		}
		if (changed) await this.persist();
	}

	async ignore(id: string): Promise<void> {
		this.cards.delete(id);
		this.ignored.add(id);
		await this.persist();
	}

	// --- review --------------------------------------------------------------

	private weight(card: RecallCard, todayPaths: Set<string>): number {
		let w = card.priority;
		if (todayPaths.has(card.filePath)) w += WORK_CENTERED_BOOST;
		if ((card.fsrs.reps ?? 0) <= RECENCY_MAX_REPS) w += RECENCY_BOOST;
		return w;
	}

	private byWeightThenDue(todayPaths: Set<string>) {
		return (a: RecallCard, b: RecallCard) =>
			this.weight(b, todayPaths) - this.weight(a, todayPaths) ||
			new Date(a.fsrs.due).getTime() - new Date(b.fsrs.due).getTime();
	}

	private todayEditedPaths(now: Date): Set<string> {
		const start = new Date(now).setHours(0, 0, 0, 0);
		const set = new Set<string>();
		for (const f of this.app.vault.getMarkdownFiles()) {
			if (f.stat.mtime >= start) set.add(f.path);
		}
		return set;
	}

	dueCards(now: Date): RecallCard[] {
		const todayPaths = this.todayEditedPaths(now);
		return this.all
			.filter((c) => this.scheduler.isDue(c.fsrs, now))
			.sort(this.byWeightThenDue(todayPaths));
	}

	/** Concepts grouped by the day they were first captured (day-logged only). */
	conceptsByDay(maxDays: number): { dayStart: number; cards: RecallCard[] }[] {
		const groups = new Map<number, RecallCard[]>();
		for (const c of this.all) {
			if (!c.fromEdit) continue;
			const dayStart = new Date(c.createdAt).setHours(0, 0, 0, 0);
			const arr = groups.get(dayStart) ?? [];
			arr.push(c);
			groups.set(dayStart, arr);
		}
		return [...groups.entries()]
			.map(([dayStart, cards]) => ({
				dayStart,
				cards: [...cards].sort((a, b) => a.term.localeCompare(b.term)),
			}))
			.sort((a, b) => b.dayStart - a.dayStart)
			.slice(0, maxDays);
	}

	async rate(card: RecallCard, grade: ReviewGrade, now: Date): Promise<void> {
		card.fsrs = this.scheduler.rate(card.fsrs, grade, now);
		await this.persist();
	}
}

/** saveData round-trips Dates to ISO strings; turn them back into Dates. */
function reviveCard(c: RecallCard): RecallCard {
	const f = c.fsrs as { due: string | Date; last_review?: string | Date };
	if (typeof f.due === 'string') f.due = new Date(f.due);
	if (typeof f.last_review === 'string') f.last_review = new Date(f.last_review);
	if (c.fromEdit === undefined) c.fromEdit = false;
	return c;
}

export function fileTags(app: App, file: TFile): string[] {
	const cache = app.metadataCache.getFileCache(file);
	const tags = new Set<string>();
	cache?.tags?.forEach((t) => tags.add(t.tag.replace(/^#/, '')));
	const fm: unknown = cache?.frontmatter?.tags;
	if (Array.isArray(fm)) for (const t of fm as unknown[]) tags.add(String(t));
	else if (typeof fm === 'string') tags.add(fm);
	return [...tags];
}
