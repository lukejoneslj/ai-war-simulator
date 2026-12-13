# AI War Simulator

Frontier LLMs each get **$500**, blindly draft an army, and fight it out in a cartoon battle sandbox.
You can also play yourself: paint units onto your half and fight an AI (or a friend).

## Run

```bash
git clone https://github.com/lukejoneslj/ai-war-simulator.git
cd ai-war-simulator
cp .env.example .env      # put your own OPENROUTER_API_KEY in it
npm start                 # http://localhost:5177
```

No dependencies, just Node 18+. Every AI model goes through [OpenRouter](https://openrouter.ai), so one key covers
OpenAI, Anthropic, Google, DeepSeek, Kimi and the rest. Your key stays in `.env` on your machine (it's gitignored) and
is only sent to OpenRouter by the local server. To try the AI flow without a key or tokens: `MOCK_AI=1 npm start` (random armies).

## How to play

- Each team card has a dropdown: **You (human)** or any OpenRouter model.
- Human: pick a unit at the bottom (keys 1-9, 0, -, =), drag on your half to paint. Or click the keyboard icon and **type orders** in the same format the AIs use.
  `E` = eraser (or right-drag), `C` = clear / stop battle, `Space` = pause, `Enter` = fight.
- Hit **FIGHT!**: AI teams draft blind (they only know the opponent's name) and place their own units (see "Positioning"), then a 3-2-1 countdown and the battle.
- During battle the screen switches to a slim HUD: unit counts, a strength bar per army, a tug-of-war bar and the clock. The end card shows both armies, losses (✗) and the MVP unit.
- Pace: "1x" runs the sim at half speed, so a typical battle lasts ~30-60s. Speed button cycles 0.5x / 1x / 2x / 4x / 8x.
- **Tournament** (trophy icon): round robin, double round robin (both sides), or knockout, with a cost/time estimate before you start. Speed up to "Max".
- **Leaderboard** (bars icon): win rates, avg tokens and cost per model, from `data/results.jsonl`.
- **Settings** (gear): model list (autocompletes from OpenRouter's catalog), budget, time limit, reasoning effort, max tokens.

## Token budget

One request per model per battle: ~320-380 input tokens (unit list + map description), 8-70 output tokens (see the prompt in Settings). Reply format is plain text:

```
S 12 f 0
K 4 m 1
A 10 b 2
```

## Positioning

Each line is `CODE COUNT ROW LANE`. Each army's half of the field is a 3x3 grid:

- ROW: `f` front (nearest the enemy), `m` middle, `b` back
- LANE: `1` top, `2` center, `3` bottom, `0` spread over the full height

So `K 4 m 1` = 4 knights in the middle row, top lane (a flank). Groups in the same cell are stacked in column blocks. The parser is forgiving
(accepts names, plurals, bullets, "10x archers", missing row/lane fall back to each unit's default row, spread), and lines past the budget are dropped.

Reasoning: the server first asks for reasoning **off**. Some endpoints refuse that (Claude Opus 5.5, Gemini 4 Neon, GLM 5.3 Flash, MiniMax M3.1 Flash);
those get `effort: minimal` with a 4000-token ceiling (billed only for what's used), and are remembered in `data/must-reason.json` so the refused call isn't repeated.
The prompt also says "answer instantly", which cut Gemini's thinking by about 60%.

Measured cost of one draft from each of the 10 default models: **about $0.017 total** (Gemini ~$0.011, Opus ~$0.004, the rest well under $0.001).
A full 10-model round robin (45 battles, 90 drafts) costs roughly **$0.08**.

## Default models (OpenRouter top 10 by usage, Dec 2026)

deepseek/deepseek-v4.1-flash-1017, z-ai/glm-5.3-flash, deepseek/deepseek-v4.1-flash, anthropic/claude-opus-5.5, tencent/hy4-flash,
openai/gpt-6-luna, moonshotai/kimi-k3.1-pro, nvidia/nemotron-3-ultra-550b-a55b:free, minimax/minimax-m3.1-flash, google/gemini-4-neon

## Sound effects

`npm run sounds` downloads CC0 (public-domain, no attribution needed) clips from Freesound into `public/sounds/`, with `sounds.json` listing each
clip's source, author and link. Needs `FREESOUND_API_KEY` in `.env`. To redo specific effects: `node scripts/fetch-sounds.mjs boom shot`.
Edit the search terms in `scripts/fetch-sounds.mjs`. If a clip is missing, the game falls back to its built-in synth sounds.

## Units

| Code | Unit | $ | Role | Beaten by |
|---|---|---|---|---|
| R | Recruit | 5 | cheap melee swarm | grenadiers, giants |
| S | Spearman | 10 | reach, 3x damage vs anything large (cavalry, giants, catapults) | recruits, grenadiers, horse archers |
| H | Shieldbearer | 20 | tank, blocks 70% of arrows/bombs | recruits, spears, knights, giants |
| K | Knight | 25 | fast cavalry, charge 2.8x, goes for shooters | spears, recruits |
| G | Giant | 65 | huge HP, cleaving club, smashes walls | spears, knights, archers, snipers |
| A | Archer | 13 | ranged volleys | cavalry, melee rushes, catapults |
| C | Horse Archer | 28 | mounted archer, shoots then rides away from melee | archers, knights, grenadiers |
| N | Grenadier | 30 | lobbed splash bombs, arc over cover | knights, shields, giants, catapults |
| P | Sniper | 40 | long range, shoots the priciest target, ignores shields, stopped by cover | everything up close; needs a screen |
| T | Catapult | 45 | longest range, big splash, wrecks walls, can't hit anything within 130px | cavalry and fast melee |
| M | Medic | 16 | heals the most hurt ally nearby, no attack | splash, snipers |
| W | Wall | 5 | stone segment (max 20 per army), see below | giants, catapults, flanking |

## Terrain and walls

Every map is generated from a seed and mirrored, so both halves are identical. Pick a style in Settings (Random, Mixed, Open, Rocks, Woods, Hills,
Marsh, Ruins) or press **M** / the mountain button for a new map. The AIs get a one-line description of the map in the same ROW+LANE language as
their orders (e.g. `rocks f1 b3; forest m2; hill mid2`), so they can position around it.

- **Rocks** block movement and straight shots (arrows, bullets). Indestructible.
- **Ruins** are neutral stone walls: block everything, can be smashed.
- **Forest**: everyone moves slower (cavalry much slower, no charging), and arrows/bullets miss 40% of shots at units inside. Raiders love it.
- **Hills**: shooters standing on one get +25% range.
- **Mud**: very slow, cavalry crawls, no charging.
- **Walls** (bought, $5): block enemy movement and enemy arrows/bullets; your own troops step over them. Your shooters right behind a wall hold
  there and fire while the enemy comes to them, and only move up once the enemy is fighting your troops. Bombs and boulders arc over cover.
  Melee units stuck on a wall start bashing it; giants hit walls 3x, boulders 4x. Walls can't be built near the top/bottom edge, so there's
  always a flank route for a raid. Front-row walls are the strong use (they win against cavalry, snipers and siege); they lose to massed archers.

## Balance

`node scripts/balance.mjs` runs a few thousand headless battles on all CPU cores and prints:

1. **Pure matchups**: $500 of one unit vs $500 of another on an open field. Every unit beats some and loses to some (rock-paper-scissors).
2. **Mixed armies**: random mixed armies on random maps, then a regression of "who won" against "$ spent on each unit". This gives the value
   of $100 in each unit compared with the average. After tuning, every unit is within about ±0.1 (a few % win chance per $100), so no single
   unit is the answer. Walls come out lower on average because they are a situational counter, not an all-rounder.

Tune stats in `public/js/units.js` (and terrain effects in `public/js/terrain.js`), then rerun the script.

## Files

- `server.js`: static server, `/api/draft` (OpenRouter proxy + parser), `/api/models`, `/api/results`
- `public/js/units.js`: unit stats, prompt, reply parser, auto-formation (shared by server and browser)
- `public/js/sim.js`: deterministic seeded battle sim (targeting, cover, line of fire, pathing around obstacles, wall sieges), no DOM
- `public/js/terrain.js`: mirrored map generator, map description for the AI prompt, obstacle geometry
- `scripts/balance.mjs`: multi-core balance harness
- `public/js/render.js`: unit + terrain art (canvas-drawn, no image files), projectiles, effects
- `public/js/app.js`: UI, painting, battle loop, tournaments

## License

MIT, see [LICENSE](LICENSE). Sound effects are CC0 from Freesound (sources in `public/sounds/sounds.json`).
The AI company logos in `public/assets/logos/` are trademarks of their owners and are only used to label which model is playing.
