export type AndroidBackHandler = () => boolean;

const handlers = new Map<number, AndroidBackHandler>();
let nextHandlerId = 0;

export function registerAndroidBackHandler(handler: AndroidBackHandler) {
  const id = ++nextHandlerId;
  handlers.set(id, handler);
  return () => {
    handlers.delete(id);
  };
}

export function dispatchAndroidBack(): boolean {
  const registeredHandlers = Array.from(handlers.values()).reverse();
  for (const handler of registeredHandlers) {
    if (handler()) return true;
  }
  return false;
}

export class NavigationBackStack {
  private currentHref: string | null = null;
  private pendingBackHref: string | null = null;
  private previousHrefs: string[] = [];

  track(href: string) {
    if (this.currentHref === null) {
      this.currentHref = href;
      return;
    }

    if (href === this.currentHref) {
      if (href === this.pendingBackHref) this.pendingBackHref = null;
      return;
    }

    if (href === this.pendingBackHref) {
      this.currentHref = href;
      this.pendingBackHref = null;
      return;
    }

    this.pendingBackHref = null;
    this.previousHrefs.push(this.currentHref);
    this.currentHref = href;
  }

  back(): string | null {
    const previousHref = this.previousHrefs.pop() ?? null;
    if (previousHref !== null) {
      this.currentHref = previousHref;
      this.pendingBackHref = previousHref;
    }
    return previousHref;
  }
}
