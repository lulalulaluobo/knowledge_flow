export class LinkGraph {
  private readonly outgoing = new Map<string, Set<string>>();
  private readonly incoming = new Map<string, Set<string>>();

  replaceOutgoing(source: string, targets: Iterable<string>): void {
    const next = new Set(targets);
    next.delete(source);
    const previous = this.outgoing.get(source);

    for (const target of previous ?? []) {
      if (next.has(target)) continue;
      const backlinks = this.incoming.get(target);
      backlinks?.delete(source);
      if (!backlinks?.size) this.incoming.delete(target);
    }
    for (const target of next) {
      if (previous?.has(target)) continue;
      let backlinks = this.incoming.get(target);
      if (!backlinks) this.incoming.set(target, backlinks = new Set());
      backlinks.add(source);
    }

    if (next.size) this.outgoing.set(source, next);
    else this.outgoing.delete(source);
  }

  neighbors(path: string): Set<string> {
    return new Set([...(this.outgoing.get(path) ?? []), ...(this.incoming.get(path) ?? [])]);
  }

  isMutual(source: string, target: string): boolean {
    return this.outgoing.get(source)?.has(target) === true && this.incoming.get(source)?.has(target) === true;
  }
}
