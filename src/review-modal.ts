import { App, Modal, Setting, Notice } from 'obsidian';
import { Rating } from 'ts-fsrs';
import { RecallCard } from './types';
import { CardStore } from './store';
import { Scheduler, ReviewGrade } from './scheduler';
import { ClaudeService } from './claude';

type Verdict = 'correct' | 'partial' | 'incorrect';

const VERDICT_GRADE: Record<Verdict, ReviewGrade> = {
	correct: Rating.Good,
	partial: Rating.Hard,
	incorrect: Rating.Again,
};

const GRADE_LABELS: Record<ReviewGrade, string> = {
	1: 'Again',
	2: 'Hard',
	3: 'Good',
	4: 'Easy',
};

/**
 * Free-recall review: show a question, type an answer, let the AI judge it, and
 * map the verdict to an FSRS grade. Falls back to reveal + self-grade when AI is
 * off or the budget is spent.
 */
export class ReviewModal extends Modal {
	private queue: RecallCard[];
	private index = 0;
	private reviewed = 0;
	private phase: 'answer' | 'judging' | 'result' | 'reveal' = 'answer';
	private answer = '';
	private judgement: { verdict: Verdict; feedback: string } | null = null;

	constructor(
		app: App,
		private store: CardStore,
		private scheduler: Scheduler,
		queue: RecallCard[],
		private ai?: ClaudeService,
		private onChange?: () => void,
	) {
		super(app);
		this.queue = queue;
	}

	onOpen(): void {
		this.scope.register(['Mod'], 'Enter', (e) => {
			if (this.phase === 'answer') {
				e.preventDefault();
				void this.submit();
			}
		});
		this.render();
	}

	onClose(): void {
		this.contentEl.empty();
		this.onChange?.();
	}

	private get current(): RecallCard | undefined {
		return this.queue[this.index];
	}

	private questionFor(card: RecallCard): string {
		return card.question ?? `What do you know about "${card.term}"?`;
	}

	private referenceFor(card: RecallCard): string {
		return card.answer ?? card.sentence ?? card.term;
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('recall-review');

		const card = this.current;
		if (!card) {
			this.renderDone(contentEl);
			return;
		}

		contentEl.createDiv({
			cls: 'recall-progress',
			text: `${this.index + 1} / ${this.queue.length}`,
		});
		contentEl.createDiv({ cls: 'recall-prompt', text: this.questionFor(card) });

		if (this.phase === 'answer') return this.renderAnswer(contentEl);
		if (this.phase === 'judging') {
			contentEl.createDiv({ cls: 'recall-hint', text: 'Judging…' });
			return;
		}
		if (this.phase === 'reveal') return this.renderReveal(contentEl, card);
		this.renderResult(contentEl, card);
	}

	private renderAnswer(contentEl: HTMLElement): void {
		const ta = contentEl.createEl('textarea', { cls: 'recall-answer-box' });
		ta.value = this.answer;
		ta.placeholder = 'Type what you remember…';
		ta.addEventListener('input', () => (this.answer = ta.value));
		window.setTimeout(() => ta.focus(), 0);

		const row = new Setting(contentEl);
		row.addButton((b) =>
			b
				.setButtonText(this.ai ? 'Submit (⌘↵)' : 'Reveal answer')
				.setCta()
				.onClick(() => void this.submit()),
		);
		row.addButton((b) => b.setButtonText('Skip').onClick(() => this.next()));
		if (this.ai) {
			contentEl.createDiv({ cls: 'recall-hint', text: 'AI will judge your answer · ⌘↵ to submit' });
		}
	}

	private renderReveal(contentEl: HTMLElement, card: RecallCard): void {
		contentEl.createDiv({ cls: 'recall-answer', text: this.referenceFor(card) });
		contentEl.createDiv({ cls: 'recall-source', text: card.filePath });
		const now = new Date();
		const options = this.scheduler.preview(card.fsrs, now);
		const row = new Setting(contentEl);
		for (const { grade, due } of options) {
			row.addButton((b) =>
				b.setButtonText(`${GRADE_LABELS[grade]} · ${fmtInterval(now, due)}`).onClick(() => this.grade(grade)),
			);
		}
	}

	private renderResult(contentEl: HTMLElement, card: RecallCard): void {
		const j = this.judgement;
		if (j) {
			contentEl.createDiv({ cls: `recall-verdict recall-verdict-${j.verdict}`, text: j.verdict.toUpperCase() });
			if (j.feedback) contentEl.createDiv({ cls: 'recall-feedback', text: j.feedback });
		}
		contentEl.createDiv({ cls: 'recall-answer-label', text: 'Reference answer' });
		contentEl.createDiv({ cls: 'recall-answer', text: this.referenceFor(card) });
		contentEl.createDiv({ cls: 'recall-source', text: card.filePath });
		new Setting(contentEl).addButton((b) => b.setButtonText('Next').setCta().onClick(() => this.next()));
	}

	private renderDone(contentEl: HTMLElement): void {
		contentEl.createEl('h2', { text: this.reviewed ? '🎉 All caught up!' : 'Nothing due' });
		contentEl.createEl('p', {
			text: this.reviewed
				? `Reviewed ${this.reviewed} card${this.reviewed === 1 ? '' : 's'}.`
				: 'No cards are due right now. Come back after the next daily scan.',
		});
		new Setting(contentEl).addButton((b) => b.setButtonText('Close').setCta().onClick(() => this.close()));
	}

	private async submit(): Promise<void> {
		const card = this.current;
		if (!card) return;
		if (!this.ai) {
			this.phase = 'reveal';
			this.render();
			return;
		}
		this.phase = 'judging';
		this.render();
		try {
			this.judgement = await this.ai.judgeAnswer(this.questionFor(card), this.referenceFor(card), this.answer);
			await this.store.rate(card, VERDICT_GRADE[this.judgement.verdict], new Date());
			this.onChange?.();
			this.phase = 'result';
			this.render();
		} catch (e) {
			new Notice(e instanceof Error ? e.message : 'AI judging failed — grade it yourself.');
			this.phase = 'reveal';
			this.render();
		}
	}

	private async grade(grade: ReviewGrade): Promise<void> {
		const card = this.current;
		if (!card) return;
		await this.store.rate(card, grade, new Date());
		this.onChange?.();
		this.next();
	}

	private next(): void {
		this.reviewed++;
		this.index++;
		this.phase = 'answer';
		this.answer = '';
		this.judgement = null;
		this.render();
	}
}

function fmtInterval(now: Date, due: Date): string {
	const mins = Math.round((due.getTime() - now.getTime()) / 60000);
	if (mins < 60) return `${Math.max(1, mins)}m`;
	const hrs = Math.round(mins / 60);
	if (hrs < 24) return `${hrs}h`;
	const days = Math.round(hrs / 24);
	if (days < 30) return `${days}d`;
	const months = Math.round(days / 30);
	if (months < 12) return `${months}mo`;
	return `${(days / 365).toFixed(1)}y`;
}
