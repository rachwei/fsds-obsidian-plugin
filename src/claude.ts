import { requestUrl } from 'obsidian';
import { ExtractedConcept } from './types';

const API_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';

export interface ClaudeConfig {
	apiKey: string;
	model: string;
}

export interface ClaudeHooks {
	/** Called after every successful call with the tokens it used. */
	onUsage?: (input: number, output: number) => void;
	/** Return false to block calls (daily budget reached). */
	canSpend?: () => boolean;
}

interface ContentBlock {
	type: string;
	text?: string;
}

/**
 * Minimal Anthropic Messages client. Runs through Obsidian's requestUrl() (no
 * CORS), reports token usage back to the budget via hooks, and refuses to call
 * when the budget is exhausted. AI is opt-in and, for the scan, budget-capped.
 */
export class ClaudeService {
	constructor(
		private getConfig: () => ClaudeConfig,
		private hooks: ClaudeHooks = {},
	) {}

	private async complete(system: string, user: string, maxTokens: number): Promise<string> {
		const { apiKey, model } = this.getConfig();
		if (!apiKey) throw new Error('No Claude API key set — add one in Recall settings.');
		if (this.hooks.canSpend && !this.hooks.canSpend()) {
			throw new Error('Daily AI budget reached — resets tomorrow.');
		}

		const res = await requestUrl({
			url: API_URL,
			method: 'POST',
			throw: false,
			headers: {
				'x-api-key': apiKey,
				'anthropic-version': API_VERSION,
				'content-type': 'application/json',
				'anthropic-dangerous-direct-browser-access': 'true',
			},
			body: JSON.stringify({
				model,
				max_tokens: maxTokens,
				system,
				messages: [{ role: 'user', content: user }],
			}),
		});

		if (res.status !== 200) {
			const msg = (res.json as { error?: { message?: string } })?.error?.message ?? `HTTP ${res.status}`;
			throw new Error(`Claude API error: ${msg}`);
		}

		const json = res.json as {
			content?: ContentBlock[];
			usage?: { input_tokens?: number; output_tokens?: number };
		};
		this.hooks.onUsage?.(json.usage?.input_tokens ?? 0, json.usage?.output_tokens ?? 0);

		return (json.content ?? [])
			.filter((b) => b.type === 'text')
			.map((b) => b.text ?? '')
			.join('')
			.trim();
	}

	/** One short active-recall question about a concept, given its context. */
	async generateQuestion(term: string, sentence: string): Promise<string> {
		const system =
			'You are a spaced-repetition tutor. Given a concept and the sentence it came from, ' +
			'write ONE short active-recall question that tests understanding. Return only the question.';
		return this.complete(system, `Concept: ${term}\nContext: ${sentence}`, 256);
	}

	/** Concepts worth memorizing from raw note text (used by the daily scan). */
	async extractConcepts(text: string): Promise<ExtractedConcept[]> {
		const system =
			'You extract discrete, testable concepts from study notes. Return ONLY a JSON array of ' +
			'objects {"term": short name, "question": a short recall question, "answer": a concise answer}. ' +
			'Include only concepts genuinely worth memorizing; skip filler, meta-notes, and trivia.';
		const raw = await this.complete(system, `Notes:\n${text}`, 1024);
		return parseConcepts(raw);
	}

	/** Suggest concepts a user could mark, for the manual "go deeper" flow. */
	async suggestConcepts(noteContent: string, existing: string[]): Promise<string[]> {
		const system =
			'You extract the key concepts a learner should memorize from a note. Return ONLY a JSON array ' +
			'of short concept strings (1-4 words), verbatim as they appear. Exclude anything already marked.';
		const raw = await this.complete(system, `Already marked: ${existing.join(', ') || '(none)'}\n\nNote:\n${noteContent}`, 600);
		return parseStringArray(raw);
	}

	/** Judge a free-recall answer against the reference. */
	async judgeAnswer(
		question: string,
		reference: string,
		userAnswer: string,
	): Promise<{ verdict: 'correct' | 'partial' | 'incorrect'; feedback: string }> {
		const system =
			'You grade a learner\'s free-recall answer. Given the question, a reference answer, and the ' +
			'learner\'s answer, respond ONLY with JSON {"verdict":"correct"|"partial"|"incorrect","feedback":"one short sentence"}. ' +
			'correct = captures the key idea (wording may differ); partial = some but missing key points; ' +
			'incorrect = wrong, empty, or off-topic. Keep feedback to one helpful sentence.';
		const user = `Question: ${question}\nReference answer: ${reference}\nLearner answer: ${userAnswer}`;
		const raw = await this.complete(system, user, 300);
		return parseJudgement(raw);
	}

	/**
	 * A per-note digest. Each note is summarized on its own — the model is told
	 * never to blend concepts across notes, so the summaries stay coherent.
	 */
	async summarizeNotes(
		groups: { note: string; terms: string[] }[],
	): Promise<{ note: string; theme: string; summary: string }[]> {
		const system =
			'For EACH note below, return ONLY a JSON array of objects ' +
			'{"note": the note name exactly as given, "theme": a short 2-4 word tag, "summary": one sentence about THAT note\'s concepts}. ' +
			'Treat every note independently — never combine, compare, or cross-reference concepts from different notes.';
		const user = groups.map((g) => `Note: ${g.note}\nConcepts: ${g.terms.join(', ')}`).join('\n\n');
		const raw = await this.complete(system, user, 700);
		return parseDigests(raw, new Set(groups.map((g) => g.note)));
	}
}

function stripFence(raw: string): string {
	return raw
		.replace(/^```(?:json)?\s*/i, '')
		.replace(/\s*```$/, '')
		.trim();
}

function parseStringArray(raw: string): string[] {
	const cleaned = stripFence(raw);
	const start = cleaned.indexOf('[');
	const end = cleaned.lastIndexOf(']');
	if (start === -1 || end < start) return [];
	try {
		const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
		if (!Array.isArray(parsed)) return [];
		return parsed.map((v) => (typeof v === 'string' ? v.trim() : '')).filter((v) => v.length > 0);
	} catch {
		return [];
	}
}

function parseConcepts(raw: string): ExtractedConcept[] {
	const cleaned = stripFence(raw);
	const start = cleaned.indexOf('[');
	const end = cleaned.lastIndexOf(']');
	if (start === -1 || end < start) return [];
	try {
		const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
		if (!Array.isArray(parsed)) return [];
		const out: ExtractedConcept[] = [];
		for (const item of parsed) {
			if (typeof item !== 'object' || item === null) continue;
			const o = item as { term?: unknown; question?: unknown; answer?: unknown };
			const term = typeof o.term === 'string' ? o.term.trim() : '';
			if (!term) continue;
			out.push({
				term,
				sentence: typeof o.answer === 'string' ? o.answer : '',
				question: typeof o.question === 'string' ? o.question.trim() : undefined,
				answer: typeof o.answer === 'string' ? o.answer.trim() : undefined,
				source: 'ai',
			});
		}
		return out;
	} catch {
		return [];
	}
}

function parseJudgement(raw: string): { verdict: 'correct' | 'partial' | 'incorrect'; feedback: string } {
	const cleaned = stripFence(raw);
	const start = cleaned.indexOf('{');
	const end = cleaned.lastIndexOf('}');
	if (start !== -1 && end > start) {
		try {
			const o = JSON.parse(cleaned.slice(start, end + 1)) as { verdict?: unknown; feedback?: unknown };
			const v = o.verdict === 'correct' || o.verdict === 'partial' ? o.verdict : 'incorrect';
			return { verdict: v, feedback: typeof o.feedback === 'string' ? o.feedback.trim() : '' };
		} catch {
			// fall through
		}
	}
	return { verdict: 'incorrect', feedback: '' };
}

function parseDigests(
	raw: string,
	validNotes: Set<string>,
): { note: string; theme: string; summary: string }[] {
	const cleaned = stripFence(raw);
	const start = cleaned.indexOf('[');
	const end = cleaned.lastIndexOf(']');
	if (start === -1 || end < start) return [];
	try {
		const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
		if (!Array.isArray(parsed)) return [];
		const out: { note: string; theme: string; summary: string }[] = [];
		for (const item of parsed) {
			if (typeof item !== 'object' || item === null) continue;
			const o = item as { note?: unknown; theme?: unknown; summary?: unknown };
			const note = typeof o.note === 'string' ? o.note.trim() : '';
			if (!note || !validNotes.has(note)) continue; // keep notes strictly separate
			out.push({
				note,
				theme: typeof o.theme === 'string' ? o.theme.trim() : '',
				summary: typeof o.summary === 'string' ? o.summary.trim() : '',
			});
		}
		return out;
	} catch {
		return [];
	}
}
