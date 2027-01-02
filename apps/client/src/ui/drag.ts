import { dropTargetOf, LONG_PRESS_MS, LONG_PRESS_SLOP, type DropTarget } from '../input/touch';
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

/**
 * Touch drag and drop for items (ROADMAP 7). HTML drag and drop does not start from a
 * finger, so on a touch pointer the item follows the finger as a ghost and lands on the
 * nearest `data-drop` element under it. Held still, it opens the item's menu instead.
 */
export function touchItemDrag(
  ev: PointerEvent,
  source: HTMLElement,
  drop: (to: DropTarget) => void,
  menu: (x: number, y: number) => void,
): void {
  if (ev.pointerType !== 'touch') return;
  const sx = ev.clientX;
  const sy = ev.clientY;
  let ghost: HTMLElement | null = null;
  let done = false;
  const hold = setTimeout(() => {
    if (ghost || done) return;
    navigator.vibrate?.(18);
    finish();
    menu(sx, sy);
  }, LONG_PRESS_MS);
  const move = (m: PointerEvent): void => {
    if (m.pointerId !== ev.pointerId) return;
    if (!ghost && Math.hypot(m.clientX - sx, m.clientY - sy) < LONG_PRESS_SLOP) return;
    clearTimeout(hold);
    if (!ghost) {
      ghost = source.cloneNode(true) as HTMLElement;
      ghost.classList.add('drag-ghost');
      document.body.appendChild(ghost);
    }
    ghost.style.left = `${m.clientX - 22}px`;
    ghost.style.top = `${m.clientY - 22}px`;
    m.preventDefault();
  };
  const up = (u: PointerEvent): void => {
    if (u.pointerId !== ev.pointerId) return;
    const dragged = !!ghost;
    finish();
    if (!dragged) return;
    const to = dropTargetOf(document.elementFromPoint(u.clientX, u.clientY));
    if (to) drop(to);
  };
  const finish = (): void => {
    done = true;
    clearTimeout(hold);
    ghost?.remove();
    ghost = null;
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', up);
  };
  addEventListener('pointermove', move, { passive: false });
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
}
