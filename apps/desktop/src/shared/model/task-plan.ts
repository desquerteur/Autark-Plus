// A task's plan as a checklist (#53 wave B, upstream 42ff5394): the plan stays the string-only ledger.plan and RPC,
// so older PCs read the same strings – "✓ " before a done point, "☐ " before an open point that itself starts with ✓.
// Owns: reading, writing and counting those strings. Never: stores a second format or touches the schema.
export interface PlanItem { text: string; done: boolean }

export function readPlan(lines: readonly string[] = []): PlanItem[] {
  return lines.map((line) => ({ text: line.replace(/^(?:✓\s*|☐ )/, ''), done: line.startsWith('✓') }));
}

export function writePlan(items: readonly PlanItem[]): string[] {
  return items.flatMap(({ text, done }) => {
    const clean = text.trim();
    if (!clean) return [];
    return [done ? `✓ ${clean}` : clean.startsWith('✓') || clean.startsWith('☐ ') ? `☐ ${clean}` : clean];
  });
}

export function planProgress(lines?: readonly string[]) {
  const items = readPlan(lines);
  return { done: items.filter((item) => item.done).length, total: items.length, next: items.find((item) => !item.done)?.text };
}
