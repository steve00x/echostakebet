/**
 * A gold dot flies from the tapped odds button to the betslip (the Slip button on
 * phones, the betslip panel on wide screens). Skipped when reduced motion is on.
 */
export function flyToSlip(from: HTMLElement) {
  if (typeof window === 'undefined' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const target = [...document.querySelectorAll<HTMLElement>('[data-slip-target]')].find((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
  });
  if (!target) return;
  const a = from.getBoundingClientRect();
  const b = target.getBoundingClientRect();
  const dot = document.createElement('span');
  dot.className = 'slip-fly';
  const x0 = a.left + a.width / 2 - 9;
  const y0 = a.top + a.height / 2 - 9;
  const dx = b.left + b.width / 2 - 9 - x0;
  const dy = b.top + b.height / 2 - 9 - y0;
  dot.style.left = `${x0}px`;
  dot.style.top = `${y0}px`;
  document.body.appendChild(dot);
  // An arc: up a little first, then down into the slip.
  const lift = Math.min(-40, dy / 3);
  const anim = dot.animate(
    [
      { transform: 'translate(0, 0) scale(1)', opacity: 1 },
      { transform: `translate(${dx * 0.5}px, ${dy * 0.5 + lift}px) scale(1.1)`, opacity: 1, offset: 0.45 },
      { transform: `translate(${dx}px, ${dy}px) scale(0.45)`, opacity: 0.6 },
    ],
    { duration: 560, easing: 'cubic-bezier(0.5, 0, 0.6, 1)' },
  );
  anim.onfinish = () => {
    dot.remove();
    target.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.12)' }, { transform: 'scale(1)' }], { duration: 260, easing: 'ease-out', composite: 'add' });
  };
}
