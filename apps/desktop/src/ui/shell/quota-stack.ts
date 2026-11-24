// The rail's plan badges (QuotaRail.tsx), its plain rule (task_dm3sz5fe, 24.11.2026; Plus #49): the stack's hidden edges.
// Plus keeps the weekly % on its own line under the plan's picture (AF-009), so upstream's ring number is not here.
// Owns: this rule. Never: touches the DOM.

/** Which edges of a scrolled stack hide badges: a soft fade marks each (1 px slack for fractional layout). */
export function hiddenEdges(top: number, client: number, scroll: number): { above: boolean; below: boolean } {
  return { above: top > 1, below: top + client < scroll - 1 };
}
