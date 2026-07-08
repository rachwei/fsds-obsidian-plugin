import { Notice, Plugin, TFile, WorkspaceLeaf } from 'obsidian';
import { DEFAULT_SETTINGS, RecallSettings, RecallSettingTab } from './settings';
import { PersistedData, DailyEntry } from './types';
import { Scheduler } from './scheduler';
import { CardStore } from './store';
import { ReviewModal } from './review-modal';
import { DASHBOARD_VIEW_TYPE, DashboardView } from './dashboard-view';
import { ClaudeService } from './claude';
import { TokenBudget, hashKey } from './budget';
import { runDailyScan } from './scanner';

export default class RecallPlugin extends Plugin {
	settings!: RecallSettings;
	scheduler!: Scheduler;
	store!: CardStore;
	ai!: ClaudeService;
	budget!: TokenBudget;
	/** Per-day synthesized themes, keyed by start-of-day epoch ms string. */
	dailyLog: Record<string, DailyEntry> = {};

	private blocks: Record<string, string[]> = {};
	private lastScanAt = 0;
	private scanning = false;
	private statusBar!: HTMLElement;

	async onload(): Promise<void> {
		const data = ((await this.loadData()) ?? {}) as PersistedData;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data.settings ?? {});

		this.scheduler = new Scheduler(this.settings.targetRetention);
		this.store = new CardStore(this.app, this.scheduler, () => this.saveAll());
		this.store.load(data.cards, data.ignored);
		this.blocks = data.blocks ?? {};
		this.dailyLog = data.dailyLog ?? {};
		this.lastScanAt = data.lastScanAt ?? 0;

		// v4: new daily-scan model. Wipe the old whole-vault backfill for a clean
		// start; going forward the scan only captures today's changes + a random note.
		if ((data.version ?? 1) < 4) {
			this.store.resetDeck();
			this.blocks = {};
			this.dailyLog = {};
			this.lastScanAt = 0;
			void this.saveAll(); // persist v4 so the wipe doesn't repeat
		}
		this.budget = new TokenBudget(
			() => this.settings.dailyBudget,
			() => hashKey(this.settings.claudeApiKey),
			data.budget,
		);
		this.ai = new ClaudeService(
			() => ({ apiKey: this.settings.claudeApiKey, model: this.settings.claudeModel }),
			{
				onUsage: (input, output) => this.budget.spend(input, output),
				canSpend: () => this.budget.canSpend(),
			},
		);

		this.statusBar = this.addStatusBarItem();
		this.refreshStatusBar();

		this.registerView(DASHBOARD_VIEW_TYPE, (leaf) => new DashboardView(leaf, this));
		this.addRibbonIcon('bar-chart-3', 'Recall: open dashboard', () => void this.activateDashboard());

		this.addCommand({ id: 'review-due', name: 'Review due cards', callback: () => this.startReview() });
		this.addCommand({ id: 'open-dashboard', name: 'Open dashboard', callback: () => void this.activateDashboard() });
		this.addCommand({ id: 'scan-now', name: "Scan today's notes for concepts (AI)", callback: () => void this.runScan(true) });
		this.addCommand({ id: 'reset-rescan', name: 'Reset and rescan (clears all cards)', callback: () => void this.resetAndRescan() });

		this.addSettingTab(new RecallSettingTab(this.app, this));

		// Cards follow their notes; GC when a note is deleted/renamed.
		this.registerEvent(
			this.app.vault.on('delete', (f) => {
				if (f instanceof TFile) void this.store.removeFile(f.path).then(() => this.refreshUI());
			}),
		);
		this.registerEvent(
			this.app.vault.on('rename', (f, oldPath) => {
				if (f instanceof TFile) void this.store.renameFile(oldPath, f).then(() => this.refreshUI());
			}),
		);

		this.app.workspace.onLayoutReady(() => this.refreshUI());
	}

	onunload(): void {}

	async saveAll(): Promise<void> {
		const data: PersistedData = {
			version: 4,
			settings: this.settings,
			cards: this.store.serialize(),
			ignored: this.store.ignoredList(),
			blocks: this.blocks,
			dailyLog: this.dailyLog,
			budget: this.budget.serialize(),
			lastScanAt: this.lastScanAt,
		};
		await this.saveData(data);
	}

	rebuildScheduler(): void {
		this.scheduler = new Scheduler(this.settings.targetRetention);
		this.store.setScheduler(this.scheduler);
	}

	refreshStatusBar(): void {
		const due = this.store.dueCards(new Date()).length;
		this.statusBar.setText(`🧠 ${due} due`);
		this.statusBar.title = `Recall: ${due} due of ${this.store.size} cards`;
	}

	refreshUI(): void {
		this.refreshStatusBar();
		for (const leaf of this.app.workspace.getLeavesOfType(DASHBOARD_VIEW_TYPE)) {
			if (leaf.view instanceof DashboardView) leaf.view.render();
		}
	}

	reviewFromDashboard(): void {
		this.startReview();
	}

	/** Wipe the deck + scan state and re-scan from scratch. */
	private async resetAndRescan(): Promise<void> {
		this.store.resetDeck();
		this.blocks = {};
		this.dailyLog = {};
		this.lastScanAt = 0;
		await this.saveAll();
		this.refreshUI();
		new Notice('Recall: cleared all cards. Rescanning…');
		await this.runScan(true);
	}

	private startReview(): void {
		const queue = this.store.dueCards(new Date());
		const ai = this.settings.enableAI ? this.ai : undefined;
		new ReviewModal(this.app, this.store, this.scheduler, queue, ai, () => this.refreshUI()).open();
		this.refreshUI();
	}

	private async activateDashboard(): Promise<void> {
		const { workspace } = this.app;
		const existing = workspace.getLeavesOfType(DASHBOARD_VIEW_TYPE);
		if (existing.length > 0 && existing[0]) {
			await workspace.revealLeaf(existing[0]);
			return;
		}
		const leaf: WorkspaceLeaf = workspace.getLeaf('tab');
		await leaf.setViewState({ type: DASHBOARD_VIEW_TYPE, active: true });
		await workspace.revealLeaf(leaf);
	}

	/** Calendar days since the last scan (min 1), for scaling the catch-up cap. */
	private daysSinceLastScan(): number {
		if (!this.lastScanAt) return 1;
		const startOfToday = new Date().setHours(0, 0, 0, 0);
		const startOfLast = new Date(this.lastScanAt).setHours(0, 0, 0, 0);
		return Math.max(1, Math.round((startOfToday - startOfLast) / (24 * 60 * 60 * 1000)));
	}

	/** Base new-cards-per-day cap; a catch-up scan scales this by days missed. */
	private static readonly PER_DAY = 5;

	/** The budgeted scan: diff everything changed since the last scan + a random note. */
	async runScan(manual: boolean): Promise<void> {
		if (this.scanning) return;
		if (!this.settings.enableAI || !this.settings.claudeApiKey) {
			if (manual) new Notice('Enable AI and add a Claude API key first.');
			return;
		}
		this.scanning = true;
		if (manual) new Notice('Recall: scanning notes changed since last scan…');
		try {
			const report = await runDailyScan({
				app: this.app,
				store: this.store,
				claude: this.ai,
				budget: this.budget,
				blocks: this.blocks,
				addDaily: (key, entry) => {
					this.dailyLog[key] = { notes: [], ...(this.dailyLog[key] ?? {}), ...entry };
				},
				todayKey: String(new Date().setHours(0, 0, 0, 0)),
				maxNew: RecallPlugin.PER_DAY * this.daysSinceLastScan(),
			});
			this.lastScanAt = Date.now();
			await this.saveAll();
			this.refreshUI();
			if (manual || report.added > 0) {
				const deferred = report.deferred > 0 ? `, ${report.deferred} deferred (budget)` : '';
				new Notice(`Recall scan: +${report.added} concept${report.added === 1 ? '' : 's'} from ${report.changed} note${report.changed === 1 ? '' : 's'}${deferred}.`);
			}
		} catch (e) {
			if (manual) new Notice(e instanceof Error ? e.message : 'Scan failed.');
		} finally {
			this.scanning = false;
		}
	}
}
