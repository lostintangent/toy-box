/**
 * Measures the grid that fits xterm's container.
 *
 * Pointer drags, panel open/close animations and window resizes all reach the
 * terminal the same way: as a burst of intermediate container sizes. Refitting
 * on those reflows the grid to widths nobody asked for, so a container change
 * only fits once the size has settled. Moments the terminal chooses itself,
 * like attaching a container or fonts finishing, are already settled and fit
 * straight away.
 */

import type { FitAddon } from "@xterm/addon-fit";
import { Debouncer } from "@tanstack/pacer/debouncer";

/** How long the container must hold one size before it counts as settled. */
export const SETTLE_MS = 100;

type TerminalResizeCallbacks = {
  onSizeChanged: (cols: number, rows: number) => void;
};

export class TerminalResize {
  readonly #callbacks: TerminalResizeCallbacks;
  readonly #settle: Debouncer<() => void>;
  #resizeObserver: ResizeObserver | null = null;

  #container: HTMLDivElement | null = null;
  #fitAddon: FitAddon | null = null;

  constructor(callbacks: TerminalResizeCallbacks) {
    this.#callbacks = callbacks;
    this.#settle = new Debouncer(() => this.fit(), { wait: SETTLE_MS });
  }

  install(container: HTMLDivElement, fitAddon: FitAddon) {
    this.uninstall();

    this.#container = container;
    this.#fitAddon = fitAddon;

    this.#resizeObserver = new ResizeObserver(() => this.#settle.maybeExecute());
    this.#resizeObserver.observe(container);
  }

  uninstall() {
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
    this.#settle.cancel();

    this.#container = null;
    this.#fitAddon = null;
  }

  /** Reports the grid that fits the container as it stands now. */
  fit() {
    if (!this.#container || !this.#fitAddon) return;

    const { width, height } = this.#container.getBoundingClientRect();
    if (width <= 0 || height <= 0) return;

    const dimensions = this.#fitAddon.proposeDimensions();
    if (dimensions) this.#callbacks.onSizeChanged(dimensions.cols, dimensions.rows);
  }
}
