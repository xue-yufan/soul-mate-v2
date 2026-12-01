import type { Directive } from "vue";

interface RevealOptions {
  delay?: number;
  threshold?: number;
}

type RevealBinding = RevealOptions | number | undefined;

const observers = new WeakMap<HTMLElement, IntersectionObserver>();

function normalizeOptions(value: RevealBinding): Required<RevealOptions> {
  if (typeof value === "number") {
    return { delay: value, threshold: 0.01 };
  }
  return {
    delay: value?.delay ?? 0,
    threshold: value?.threshold ?? 0.01,
  };
}

function reveal(element: HTMLElement): void {
  element.classList.add("is-revealed");
  observers.get(element)?.disconnect();
  observers.delete(element);
}

const vReveal: Directive<HTMLElement, RevealBinding> = {
  mounted(element, binding) {
    const { delay, threshold } = normalizeOptions(binding.value);
    element.classList.add("reveal-item");
    element.style.setProperty("--reveal-delay", `${Math.max(0, delay)}ms`);

    if (typeof IntersectionObserver === "undefined") {
      reveal(element);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          reveal(element);
        }
      },
      { threshold },
    );
    observers.set(element, observer);
    observer.observe(element);
  },
  unmounted(element) {
    observers.get(element)?.disconnect();
    observers.delete(element);
  },
};

export default vReveal;
