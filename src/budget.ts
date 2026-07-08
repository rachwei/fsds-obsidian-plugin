export interface BudgetState {
	/** Local day key, e.g. "2026-6-30". Resets the counter on rollover. */
	day: string;
	/** Hash of the API key this counter belongs to (per-key scoping). */
	keyHash: string;
	input: number;
	output: number;
}

/**
 * A local, per-day, per-key token counter with a hard ceiling. This is the
 * plugin-side cap that keeps the automatic scan from running away; it is
 * separate from (and complementary to) the spend limit you can set on the key
 * in the Anthropic Console. Resets automatically at midnight and when the key
 * changes.
 */
export class TokenBudget {
	private state: BudgetState;

	constructor(
		private capPerDay: () => number,
		private currentKeyHash: () => string,
		initial: BudgetState | undefined,
	) {
		this.state = initial ?? {
			day: todayKey(),
			keyHash: currentKeyHash(),
			input: 0,
			output: 0,
		};
	}

	private roll(): void {
		const day = todayKey();
		const keyHash = this.currentKeyHash();
		if (this.state.day !== day || this.state.keyHash !== keyHash) {
			this.state = { day, keyHash, input: 0, output: 0 };
		}
	}

	spentToday(): number {
		this.roll();
		return this.state.input + this.state.output;
	}

	remaining(): number {
		return Math.max(0, this.capPerDay() - this.spentToday());
	}

	canSpend(): boolean {
		return this.remaining() > 0;
	}

	spend(input: number, output: number): void {
		this.roll();
		this.state.input += input;
		this.state.output += output;
	}

	serialize(): BudgetState {
		this.roll();
		return { ...this.state };
	}
}

function todayKey(): string {
	const d = new Date();
	return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** Small non-reversible hash of an API key, for per-key budget scoping. */
export function hashKey(key: string): string {
	let h = 5381;
	for (let i = 0; i < key.length; i++) h = (Math.imul(h, 33) ^ key.charCodeAt(i)) >>> 0;
	return h.toString(36);
}
