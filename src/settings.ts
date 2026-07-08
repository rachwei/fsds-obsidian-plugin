import { App, PluginSettingTab, Setting } from 'obsidian';
import type RecallPlugin from './main';

export interface RecallSettings {
	/** FSRS target retention (probability of recall at review time). */
	targetRetention: number;
	// --- AI ---
	enableAI: boolean;
	claudeApiKey: string;
	claudeModel: string;
	/** Hard per-day token ceiling for AI calls (input + output). */
	dailyBudget: number;
}

export const DEFAULT_SETTINGS: RecallSettings = {
	targetRetention: 0.9,
	enableAI: false,
	claudeApiKey: '',
	claudeModel: 'claude-haiku-4-5',
	dailyBudget: 100000,
};

/** Model options for the settings dropdown (id → label). */
export const CLAUDE_MODELS: Record<string, string> = {
	'claude-haiku-4-5': 'Haiku 4.5 — cheapest, recommended',
	'claude-sonnet-4-6': 'Sonnet 4.6 — balanced',
	'claude-opus-4-8': 'Opus 4.8 — most capable',
};

export class RecallSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private plugin: RecallPlugin,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName('Target retention')
			.setDesc(
				'How well you want to remember, as a probability. Higher = more frequent reviews. FSRS default is 0.90.',
			)
			.addSlider((s) =>
				s
					.setLimits(0.7, 0.97, 0.01)
					.setValue(this.plugin.settings.targetRetention)
					.setDynamicTooltip()
					.onChange(async (v) => {
						this.plugin.settings.targetRetention = v;
						await this.plugin.saveAll();
						this.plugin.rebuildScheduler();
					}),
			);

		new Setting(containerEl).setName('AI (Claude)').setHeading();

		new Setting(containerEl)
			.setName('Enable AI features')
			.setDesc('The daily scan generates questions from your notes and judges your typed answers. Runs at most once a day, budget-capped.')
			.addToggle((t) =>
				t.setValue(this.plugin.settings.enableAI).onChange(async (v) => {
					this.plugin.settings.enableAI = v;
					await this.plugin.saveAll();
				}),
			);

		new Setting(containerEl)
			.setName('Claude API key')
			.setDesc('Stored locally in this vault. Used only when AI features are enabled.')
			.addText((t) => {
				t.inputEl.type = 'password';
				t.setPlaceholder('sk-ant-...')
					.setValue(this.plugin.settings.claudeApiKey)
					.onChange(async (v) => {
						this.plugin.settings.claudeApiKey = v.trim();
						await this.plugin.saveAll();
					});
			});

		new Setting(containerEl)
			.setName('Model')
			.setDesc('Which Claude model to use. Haiku is cheapest and fine for short recall questions.')
			.addDropdown((d) => {
				for (const [id, label] of Object.entries(CLAUDE_MODELS)) d.addOption(id, label);
				d.setValue(this.plugin.settings.claudeModel).onChange(async (v) => {
					this.plugin.settings.claudeModel = v;
					await this.plugin.saveAll();
				});
			});

		new Setting(containerEl)
			.setName('Daily token budget')
			.setDesc('Hard ceiling on tokens the scan may spend per day (per key). ~100k ≈ $0.10/day on Haiku. Set a spend cap in the Anthropic Console too, as a backstop.')
			.addText((t) =>
				t
					.setValue(String(this.plugin.settings.dailyBudget))
					.onChange(async (v) => {
						const n = Number(v);
						if (Number.isFinite(n) && n >= 0) {
							this.plugin.settings.dailyBudget = Math.round(n);
							await this.plugin.saveAll();
						}
					}),
			);
	}
}
