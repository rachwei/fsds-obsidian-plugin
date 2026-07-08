import { App } from 'obsidian';
import { CardStore, fileTags } from './store';
import { ClaudeService } from './claude';
import { TokenBudget } from './budget';
import { splitBlocks, newBlocks } from './blocks';

export interface ScanContext {
	app: App;
	store: CardStore;
	claude: ClaudeService;
	budget: TokenBudget;
	/** Per-note seen block hashes; mutated in place as notes are scanned. */
	blocks: Record<string, string[]>;
	/** Merge into the day's overview (per-note digests + the throwback note). */
	addDaily: (
		dayKey: string,
		entry: { notes?: { note: string; theme: string; summary: string }[]; throwback?: string },
	) => void;
	todayKey: string;
	/** Cap on new cards for this scan (5/day, scaled by days since last scan). */
	maxNew: number;
}

export interface ScanReport {
	changed: number;
	added: number;
	deferred: number;
}

/**
 * The scan. Diffs every note against what the last scan saw (block hashes) and
 * turns only the NEW excerpts into cards — so it captures everything changed
 * since the last scan, however many days ago, without re-adding old content.
 * Capped at ctx.maxNew new cards; also surfaces one random note as a throwback.
 */
export async function runDailyScan(ctx: ScanContext): Promise<ScanReport> {
	let changed = 0;
	let added = 0;
	let deferred = 0;
	const startOfToday = new Date().setHours(0, 0, 0, 0);
	// Up to maxNew on the first scan of the period; once reached, each extra scan
	// may still add 1 more from whatever changed since.
	const madeToday = ctx.store.createdTodayCount(startOfToday);
	let slots = madeToday < ctx.maxNew ? ctx.maxNew - madeToday : 1;

	for (const file of ctx.app.vault.getMarkdownFiles()) {
		if (slots <= 0) break;
		const content = await ctx.app.vault.cachedRead(file);
		const blocks = splitBlocks(content);
		const fresh = newBlocks(blocks, ctx.blocks[file.path] ?? []);
		if (fresh.length === 0) continue;
		changed++;

		if (!ctx.budget.canSpend()) {
			deferred++;
			continue;
		}

		try {
			const concepts = await ctx.claude.extractConcepts(fresh.map((b) => b.text).join('\n\n'));
			const tags = fileTags(ctx.app, file);
			for (const c of concepts) {
				if (slots <= 0) break;
				if (await ctx.store.addConcept(file.path, c, tags, true)) {
					added++;
					slots--;
				}
			}
			// Mark the note's blocks as seen so the next scan only diffs new edits.
			ctx.blocks[file.path] = blocks.map((b) => b.hash);
		} catch (e) {
			if (e instanceof Error && /budget/i.test(e.message)) deferred++;
			else throw e;
		}
	}

	// A per-note digest of TODAY's edited notes (each note summarized separately,
	// so concepts never blend across notes). Cumulative + recomputed when new cards land.
	const daily: { notes?: { note: string; theme: string; summary: string }[]; throwback?: string } = {};
	if (added > 0 && ctx.budget.canSpend()) {
		const byNote = new Map<string, string[]>();
		for (const c of ctx.store.all) {
			if (!c.fromEdit || c.createdAt < startOfToday) continue;
			const name = (c.filePath.split('/').pop() ?? c.filePath).replace(/\.md$/, '');
			(byNote.get(name) ?? byNote.set(name, []).get(name)!).push(c.term);
		}
		const groups = [...byNote].map(([note, terms]) => ({ note, terms }));
		if (groups.length > 0) {
			try {
				daily.notes = await ctx.claude.summarizeNotes(groups);
			} catch {
				// best-effort
			}
		}
	}

	// One random past note (deterministic per day), block-diffed like any other so
	// repeat scans don't duplicate it. Shown as a separate "throwback" tag.
	const files = ctx.app.vault.getMarkdownFiles().sort((a, b) => a.path.localeCompare(b.path));
	if (files.length > 0) {
		const file = files[Math.floor(startOfToday / (24 * 60 * 60 * 1000)) % files.length];
		if (file) {
			daily.throwback = file.basename;
			const blocks = splitBlocks(await ctx.app.vault.cachedRead(file));
			const fresh = newBlocks(blocks, ctx.blocks[file.path] ?? []);
			if (slots > 0 && fresh.length > 0 && ctx.budget.canSpend()) {
				try {
					const concepts = await ctx.claude.extractConcepts(fresh.map((b) => b.text).join('\n\n'));
					const tags = fileTags(ctx.app, file);
					for (const c of concepts) {
						if (slots <= 0) break;
						if (await ctx.store.addConcept(file.path, c, tags, false)) {
							added++;
							slots--;
						}
					}
					ctx.blocks[file.path] = blocks.map((b) => b.hash);
				} catch {
					// best-effort
				}
			}
		}
	}

	if (Object.keys(daily).length > 0) ctx.addDaily(ctx.todayKey, daily);

	return { changed, added, deferred };
}
