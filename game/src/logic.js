// Pure game logic for Chainword — no DOM here, so the rules are easy to reason about.
// Feedback uses the classic two-pass rule so duplicate letters are scored fairly:
// first mark exact matches (consuming those letters of the answer), then mark
// present-elsewhere letters only while unmatched copies of that letter remain.
export function scoreGuess(guess, answer) {
  const result = Array(5).fill("absent");
  const remaining = {};
  for (let i = 0; i < 5; i++) {
    if (guess[i] === answer[i]) result[i] = "correct";
    else remaining[answer[i]] = (remaining[answer[i]] || 0) + 1;
  }
  for (let i = 0; i < 5; i++) {
    if (result[i] === "correct") continue;
    if (remaining[guess[i]] > 0) { result[i] = "present"; remaining[guess[i]]--; }
  }
  return result;
}

export function isWin(feedback) { return feedback.every(f => f === "correct"); }

// Score for a finished round. Fewer guesses and a longer chain both pay more,
// so the chain twist is worth real points, not just bragging rights.
export function roundScore(guessesUsed, won, chainLength) {
  if (!won) return 0;
  const base = 700 - (guessesUsed - 1) * 100; // 700 down to 200
  const chainBonus = Math.max(0, chainLength - 1) * 50;
  return base + chainBonus;
}

// Deterministic pick from a seed: same seed, same word, every machine.
export function pickWord(answers, seed, chainLetter) {
  let pool = answers;
  if (chainLetter) {
    const chained = answers.filter(a => a[0][0] === chainLetter);
    if (chained.length >= 3) pool = chained;
  }
  let h = 2166136261;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return pool[Math.abs(h) % pool.length];
}
