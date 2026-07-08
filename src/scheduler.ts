import {
	fsrs,
	FSRS,
	generatorParameters,
	createEmptyCard,
	Rating,
	type Card as FsrsCard,
} from 'ts-fsrs';

/** The four grades a user can give during review (FSRS "Manual" is excluded). */
export type ReviewGrade = Rating.Again | Rating.Hard | Rating.Good | Rating.Easy;

export const REVIEW_GRADES: ReviewGrade[] = [
	Rating.Again,
	Rating.Hard,
	Rating.Good,
	Rating.Easy,
];

export interface GradeOption {
	grade: ReviewGrade;
	/** When the card would next come due if this grade is chosen. */
	due: Date;
}

/**
 * Thin wrapper over ts-fsrs (FSRS-6). Owns the algorithm instance so the rest
 * of the plugin never touches FSRS internals directly.
 */
export class Scheduler {
	private f: FSRS;

	constructor(targetRetention: number) {
		this.f = fsrs(
			generatorParameters({
				request_retention: targetRetention,
				enable_fuzz: true, // spreads due dates so reviews don't clump
			}),
		);
	}

	/** A brand-new card, due immediately. */
	newCard(now: Date): FsrsCard {
		return createEmptyCard(now);
	}

	isDue(card: FsrsCard, now: Date): boolean {
		return new Date(card.due).getTime() <= now.getTime();
	}

	/** Apply a grade and return the updated FSRS card. */
	rate(card: FsrsCard, grade: ReviewGrade, now: Date): FsrsCard {
		return this.f.next(card, now, grade).card;
	}

	/** Next-due preview for each grade, for labelling the review buttons. */
	preview(card: FsrsCard, now: Date): GradeOption[] {
		const log = this.f.repeat(card, now);
		return REVIEW_GRADES.map((grade) => ({ grade, due: log[grade].card.due }));
	}

	/** Current probability of recall (0–1), per the FSRS forgetting curve. */
	retrievability(card: FsrsCard, now: Date): number {
		return this.f.get_retrievability(card, now, false);
	}
}
