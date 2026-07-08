# Recall

Spaced repetition for your Obsidian notes, powered by **FSRS-6**, with an optional
**Claude**-generated daily quiz. Instead of hand-authoring flashcards, Recall reads
the notes you change, turns them into questions, and grades your typed answers with
AI — while a real spaced-repetition scheduler decides what comes back and when.

## How it works

- **Daily scan** — on demand (the **Scan now** button or a command), Recall diffs
  each note against what the last scan saw (block-level) and sends only the *new*
  excerpts to Claude, which generates recall questions from them. It also surfaces
  one random past note as a **throwback**.
- **Review** — questions are presented one at a time with a text box. You type what
  you remember; Claude judges it **Correct / Partial / Incorrect** with a one-line
  note, and that verdict maps to an FSRS grade (Good / Hard / Again). When AI is off,
  it falls back to reveal + self-grade.
- **Scheduling** — every card is scheduled with [FSRS-6](https://github.com/open-spaced-repetition/ts-fsrs);
  due cards resurface on their own.
- **Dashboard** — a per-day overview with one theme tag and one summary *per note*
  (never blended across notes), the throwback tag, and the day's concepts.

## Guardrails

- **AI is opt-in.** Nothing is sent to Claude unless you enable AI, add an API key,
  and trigger a scan or review. The Anthropic API does not train on your data.
- **Budgeted.** A per-day, per-key token cap (default 100k ≈ ~$0.10/day on Haiku)
  bounds spend; set a spend limit in the Anthropic Console as a hard backstop.
- **Capped output.** At most 5 new cards/day, scaled by days since the last scan so
  a catch-up sweep isn't stuck at 5.

## Settings

- **Target retention** — FSRS recall probability target (default 0.90).
- **Enable AI features** + **Claude API key** + **Model** (Haiku / Sonnet / Opus).
- **Daily token budget**.

## Commands

- Review due cards
- Scan today's notes for concepts (AI)
- Reset and rescan (clears all cards)
- Open dashboard

## Development

```sh
npm install
npm run dev     # esbuild watch
npm run build   # type-check + production bundle
npm run lint
```

Built on `ts-fsrs` (FSRS-6) and the Anthropic Messages API (via Obsidian's
`requestUrl`, so no CORS proxy needed).
