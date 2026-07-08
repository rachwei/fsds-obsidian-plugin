import { ItemView, WorkspaceLeaf, ButtonComponent, TFile } from 'obsidian';
import type RecallPlugin from './main';
import { RecallCard } from './types';

export const DASHBOARD_VIEW_TYPE = 'recall-dashboard';
const DAILY_DAYS = 14;

/** The every-day overview: due count, review button, and per-day themes + concepts. */
export class DashboardView extends ItemView {
	constructor(
		leaf: WorkspaceLeaf,
		private plugin: RecallPlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return DASHBOARD_VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'Recall: dashboard';
	}

	getIcon(): string {
		return 'bar-chart-3';
	}

	async onOpen(): Promise<void> {
		this.render();
	}

	render(): void {
		const root = this.contentEl;
		root.empty();
		root.addClass('recall-dashboard');

		const now = new Date();
		const cards = this.plugin.store.all;

		root.createEl('h2', { text: 'Recall' });

		const dueNow = this.plugin.store.dueCards(now).length;
		const reviewedToday = cards.filter((c) => reviewedOn(c, now)).length;

		const stats = root.createDiv({ cls: 'recall-dash-stats' });
		stat(stats, 'Due now', String(dueNow));
		stat(stats, 'Reviewed today', String(reviewedToday));
		if (this.plugin.settings.enableAI) {
			stat(stats, 'AI today', `${fmtTokens(this.plugin.budget.spentToday())} / ${fmtTokens(this.plugin.settings.dailyBudget)}`);
		}

		const actions = root.createDiv({ cls: 'recall-dash-actions' });
		new ButtonComponent(actions)
			.setButtonText(dueNow > 0 ? `Review ${dueNow} due` : 'Review')
			.setCta()
			.onClick(() => this.plugin.reviewFromDashboard());
		new ButtonComponent(actions)
			.setButtonText('Scan now')
			.onClick(() => void this.plugin.runScan(true));

		// --- daily overview ---
		root.createEl('h3', { text: 'Daily overview' });

		// Merge days that have concepts with days that have a synthesized entry
		// (a day may have only a throwback and no edited-today concepts).
		const cardsByDay = new Map<number, RecallCard[]>();
		for (const d of this.plugin.store.conceptsByDay(DAILY_DAYS)) cardsByDay.set(d.dayStart, d.cards);
		const dayKeys = new Set<number>([
			...cardsByDay.keys(),
			...Object.keys(this.plugin.dailyLog).map(Number).filter((n) => !Number.isNaN(n)),
		]);
		const days = [...dayKeys].sort((a, b) => b - a).slice(0, DAILY_DAYS);

		if (days.length === 0) {
			root.createEl('p', {
				cls: 'recall-dash-empty',
				text: this.plugin.settings.enableAI
					? 'Nothing yet. The daily scan will add concepts from notes you change.'
					: 'Enable AI in settings — the daily scan generates concepts and questions from your notes.',
			});
			return;
		}

		const daily = root.createDiv({ cls: 'recall-dash-daily' });
		for (const dayStart of days) {
			const cards = cardsByDay.get(dayStart) ?? [];
			const entry = this.plugin.dailyLog[String(dayStart)];
			const section = daily.createDiv({ cls: 'recall-dash-day' });
			section.createDiv({
				cls: 'recall-dash-day-label',
				text: `${dayLabel(dayStart, now)} · ${cards.length}`,
			});

			const notes = entry?.notes ?? [];
			if (notes.length > 0 || entry?.throwback) {
				const tagRow = section.createDiv({ cls: 'recall-dash-tags-row' });
				for (const nd of notes) {
					tagRow.createSpan({ cls: 'recall-dash-tag', text: `#${nd.theme}` });
				}
				if (entry?.throwback) {
					tagRow.createSpan({ cls: 'recall-dash-throwback-tag', text: `throwback: ${entry.throwback}` });
				}
			}
			// One summary line per note — never a blended cross-note sentence.
			for (const nd of notes) {
				const line = section.createDiv({ cls: 'recall-dash-summary' });
				line.createSpan({ cls: 'recall-dash-summary-note', text: `${nd.note}: ` });
				line.appendText(nd.summary);
			}

			const chips = section.createDiv({ cls: 'recall-dash-chips' });
			for (const card of cards) {
				const chip = chips.createSpan({ cls: 'recall-dash-chip', text: card.term });
				chip.setAttribute('aria-label', card.filePath.replace(/\.md$/, ''));
				chip.addEventListener('click', () => void this.openNote(card.filePath));
			}
		}
	}

	private async openNote(path: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) await this.app.workspace.getLeaf(false).openFile(file);
	}
}

function fmtTokens(n: number): string {
	return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

function dayLabel(dayStart: number, now: Date): string {
	const todayStart = new Date(now).setHours(0, 0, 0, 0);
	const diff = Math.round((todayStart - dayStart) / (24 * 60 * 60 * 1000));
	if (diff === 0) return 'Today';
	if (diff === 1) return 'Yesterday';
	return new Date(dayStart).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

function stat(parent: HTMLElement, label: string, value: string): void {
	const box = parent.createDiv({ cls: 'recall-dash-stat' });
	box.createDiv({ cls: 'recall-dash-stat-value', text: value });
	box.createDiv({ cls: 'recall-dash-stat-label', text: label });
}

function reviewedOn(card: RecallCard, now: Date): boolean {
	const last = card.fsrs.last_review;
	if (!last) return false;
	const d = new Date(last);
	return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}
