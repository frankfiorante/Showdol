/** Dependency-free so the UI can use it without loading the sim. */
export function boostMultiplier(stage: number) {
  return stage >= 0 ? (2 + stage) / 2 : 2 / (2 - stage);
}
