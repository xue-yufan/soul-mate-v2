export function updatePointerGlow(event: PointerEvent): void {
  const element = event.currentTarget;
  if (!(element instanceof HTMLElement)) {
    return;
  }

  const rect = element.getBoundingClientRect();
  element.style.setProperty("--pointer-glow-x", `${event.clientX - rect.left}px`);
  element.style.setProperty("--pointer-glow-y", `${event.clientY - rect.top}px`);
}
