/**
 * A tiny RPN interpreter for MockSim: numbers, (L:X[, unit]) reads, (>L:X[, unit]) writes,
 * + - * / == != < >, if{ ... } and els{ ... } (not nested). Everything else (K-events, A-vars) is ignored
 * or reads 0. Enough to mock swaps and conditional presses; not MSFS's full language.
 */
export function runMiniRpn(rpn: string, get: (name: string) => number, set: (name: string, v: number) => void): void {
  const tokens = rpn.match(/\([^)]*\)|if\{|els\{|\}|[^\s(){}]+/g) ?? [];
  const stack: number[] = [];
  const pop = () => stack.pop() ?? 0;
  let skipping: 'if' | 'els' | null = null;
  let lastCond = false;
  for (const t of tokens) {
    if (t === 'if{') { lastCond = pop() !== 0; if (!lastCond) skipping = 'if'; continue; }
    if (t === 'els{') { if (lastCond) skipping = 'els'; continue; }
    if (t === '}') { skipping = null; continue; }
    if (skipping) continue;
    const m = /^\((>?)([A-Z]):([A-Za-z0-9_ :]+?)\s*(?:,[^)]*)?\)$/.exec(t);
    if (m) {
      const [, write, kind, name] = m;
      if (kind !== 'L') { if (write) pop(); else stack.push(0); continue; }
      if (write) set(name!, pop()); else stack.push(get(name!));
      continue;
    }
    const n = Number(t);
    if (Number.isFinite(n)) { stack.push(n); continue; }
    const b = pop(), a = pop();
    switch (t) {
      case '+': stack.push(a + b); break;
      case '-': stack.push(a - b); break;
      case '*': stack.push(a * b); break;
      case '/': stack.push(b === 0 ? 0 : a / b); break;
      case '==': stack.push(a === b ? 1 : 0); break;
      case '!=': stack.push(a !== b ? 1 : 0); break;
      case '<': stack.push(a < b ? 1 : 0); break;
      case '>': stack.push(a > b ? 1 : 0); break;
      default: stack.push(a, b); // unknown word: leave the stack alone
    }
  }
}
