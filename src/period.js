// The "wrap year" is the year people mean when they ask for their wrap. In January and the first half of February
// (peak wrap season) that's the year that just ended; the rest of the time it's the current year, so far.
export function wrapYear(now = new Date()) {
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  return m === 0 || (m === 1 && d < 15) ? y - 1 : y;
}
