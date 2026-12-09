export function runBudgetIsLimited(tokens?: number | string) {
  return tokens !== undefined && Number(tokens) > 0
}
