/**
 * Draggable windows (DESIGN.md §15): grabbing any `.panel-head` moves its `.ui-panel`
 * using the CSS `translate` property, which Preact's style diffing leaves alone, so
 * the position survives re-renders until the window closes.
 */
export function installWindowDrag(root: HTMLElement): void {
  root.addEventListener('pointerdown', (e) => {
    const head = (e.target as HTMLElement).closest('.panel-head');
    if (!head || (e.target as HTMLElement).closest('button, input, select, a')) return;
    const panel = head.closest<HTMLElement>('.ui-panel');
    if (!panel) return;
    e.preventDefault();
    const [tx, ty] = (panel.style.translate || '0px 0px').split(' ').map((v) => parseFloat(v) || 0);
    const sx = e.clientX;
    const sy = e.clientY;
    const move = (m: PointerEvent): void => {
      panel.style.translate = `${tx! + m.clientX - sx}px ${ty! + m.clientY - sy}px`;
    };
    const up = (): void => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });
}
