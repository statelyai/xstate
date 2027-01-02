/* oxlint-disable */
// Adapted from Alien Signals
// https://github.com/stackblitz/alien-signals/

export interface ReactiveNode {
  deps?: Link;
  depsTail?: Link;
  subs?: Link;
  subsTail?: Link;
  flags: ReactiveFlags;
}

export interface Link {
  version: number;
  dep: ReactiveNode;
  sub: ReactiveNode;
  prevSub: Link | undefined;
  nextSub: Link | undefined;
  prevDep: Link | undefined;
  nextDep: Link | undefined;
}

export const enum ReactiveFlags {
  None = 0,
  Mutable = 1,
  Watching = 2,
  RecursedCheck = 4,
  Recursed = 8,
  Dirty = 16,
  Pending = 32
}

const FLAG_CLEAN_MASK =
  ReactiveFlags.RecursedCheck |
  ReactiveFlags.Recursed |
  ReactiveFlags.Dirty |
  ReactiveFlags.Pending;

export function createReactiveSystem({
  update,
  notify,
  unwatched
}: {
  update(sub: ReactiveNode): boolean;
  notify(sub: ReactiveNode): void;
  unwatched(sub: ReactiveNode): void;
}) {
  const propStack: (Link | undefined)[] = [];
  let propStackTop = 0;
  const checkStack: (Link | undefined)[] = [];
  let checkStackTop = 0;

  return {
    link,
    unlink,
    propagate,
    propagateRoot,
    checkDirty,
    shallowPropagate
  };

  function link(dep: ReactiveNode, sub: ReactiveNode, version: number): void {
    const prevDep = sub.depsTail;
    let nextDep: Link | undefined;
    if (prevDep !== undefined) {
      if (prevDep.dep === dep) {
        return;
      }
      nextDep = prevDep.nextDep;
    } else {
      nextDep = sub.deps;
    }
    if (nextDep !== undefined && nextDep.dep === dep) {
      nextDep.version = version;
      sub.depsTail = nextDep;
      return;
    }
    linkSlow(dep, sub, version, prevDep, nextDep);
  }

  function linkSlow(
    dep: ReactiveNode,
    sub: ReactiveNode,
    version: number,
    prevDep: Link | undefined,
    nextDep: Link | undefined
  ): void {
    const prevSub = dep.subsTail;
    if (
      prevSub !== undefined &&
      prevSub.version === version &&
      prevSub.sub === sub
    ) {
      return;
    }
    const newLink: Link = {
      version,
      dep,
      sub,
      prevDep,
      nextDep,
      prevSub,
      nextSub: undefined
    };
    sub.depsTail = dep.subsTail = newLink;
    if (nextDep !== undefined) {
      nextDep.prevDep = newLink;
    }
    if (prevDep !== undefined) {
      prevDep.nextDep = newLink;
    } else {
      sub.deps = newLink;
    }
    if (prevSub !== undefined) {
      prevSub.nextSub = newLink;
    } else {
      dep.subs = newLink;
    }
  }

  function unlink(link: Link, sub = link.sub): Link | undefined {
    const dep = link.dep;
    const prevDep = link.prevDep;
    const nextDep = link.nextDep;
    const nextSub = link.nextSub;
    const prevSub = link.prevSub;
    if (nextDep !== undefined) {
      nextDep.prevDep = prevDep;
    } else {
      sub.depsTail = prevDep;
    }
    if (prevDep !== undefined) {
      prevDep.nextDep = nextDep;
    } else {
      sub.deps = nextDep;
    }
    if (nextSub !== undefined) {
      nextSub.prevSub = prevSub;
    } else {
      dep.subsTail = prevSub;
    }
    if (prevSub !== undefined) {
      prevSub.nextSub = nextSub;
    } else if ((dep.subs = nextSub) === undefined) {
      unwatched(dep);
    }
    return nextDep;
  }

  function propagate(link: Link): void {
    let next = link.nextSub;
    const stackBase = propStackTop;
    let top = stackBase;

    do {
      const sub = link.sub;
      let flags = sub.flags;

      if (!(flags & FLAG_CLEAN_MASK)) {
        sub.flags = flags | ReactiveFlags.Pending;
      } else if (
        !(flags & (ReactiveFlags.RecursedCheck | ReactiveFlags.Recursed))
      ) {
        flags = ReactiveFlags.None;
      } else if (!(flags & ReactiveFlags.RecursedCheck)) {
        sub.flags = (flags & ~ReactiveFlags.Recursed) | ReactiveFlags.Pending;
      } else if (
        !(flags & (ReactiveFlags.Dirty | ReactiveFlags.Pending)) &&
        isValidLink(link, sub)
      ) {
        sub.flags = flags | (ReactiveFlags.Recursed | ReactiveFlags.Pending);
        flags &= ReactiveFlags.Mutable;
      } else {
        flags = ReactiveFlags.None;
      }

      if (flags & ReactiveFlags.Watching) {
        notify(sub);
      }

      if (flags & ReactiveFlags.Mutable) {
        const subSubs = sub.subs;
        if (subSubs !== undefined) {
          const nextSub = (link = subSubs).nextSub;
          if (nextSub !== undefined) {
            if (next !== undefined) {
              propStack[top++] = next;
            }
            next = nextSub;
          }
          continue;
        }
      }

      if ((link = next!) !== undefined) {
        next = link.nextSub;
        continue;
      }

      if (top > stackBase) {
        link = propStack[--top]!;
        propStack[top] = undefined;
        next = link.nextSub;
        continue;
      }

      break;
    } while (true);
  }

  /**
   * Single-pass root propagation for a source signal whose value just changed.
   * Marks direct subscribers Dirty (equivalent to `propagate(subs); shallowPropagate(subs)`)
   * and propagates Pending to indirect subscribers without a second traversal.
   */
  function propagateRoot(link: Link): void {
    let root: Link | undefined = link;
    do {
      const sub = root.sub;
      const flags = sub.flags;

      if (!(flags & FLAG_CLEAN_MASK)) {
        sub.flags = flags | ReactiveFlags.Dirty;
        if (flags & ReactiveFlags.Watching) {
          notify(sub);
        }
        if (flags & ReactiveFlags.Mutable) {
          const subSubs = sub.subs;
          if (subSubs !== undefined) {
            propagate(subSubs);
          }
        }
      } else {
        propagateRootSlow(root, sub, flags);
      }
    } while ((root = root.nextSub) !== undefined);
  }

  function propagateRootSlow(
    root: Link,
    sub: ReactiveNode,
    flags: ReactiveFlags
  ): void {
    if (!(flags & (ReactiveFlags.RecursedCheck | ReactiveFlags.Recursed))) {
      if (
        (flags & (ReactiveFlags.Pending | ReactiveFlags.Dirty)) ===
        ReactiveFlags.Pending
      ) {
        sub.flags = flags | ReactiveFlags.Dirty;
        if (flags & ReactiveFlags.Watching) {
          notify(sub);
        }
      }
    } else if (!(flags & ReactiveFlags.RecursedCheck)) {
      sub.flags = (flags & ~ReactiveFlags.Recursed) | ReactiveFlags.Dirty;
      if (flags & ReactiveFlags.Watching) {
        notify(sub);
      }
      if (flags & ReactiveFlags.Mutable) {
        const subSubs = sub.subs;
        if (subSubs !== undefined) {
          propagate(subSubs);
        }
      }
    } else if (
      !(flags & (ReactiveFlags.Dirty | ReactiveFlags.Pending)) &&
      isValidLink(root, sub)
    ) {
      sub.flags = flags | (ReactiveFlags.Recursed | ReactiveFlags.Dirty);
      if (flags & ReactiveFlags.Mutable) {
        const subSubs = sub.subs;
        if (subSubs !== undefined) {
          propagate(subSubs);
        }
      }
    } else if (
      (flags & (ReactiveFlags.Pending | ReactiveFlags.Dirty)) ===
      ReactiveFlags.Pending
    ) {
      sub.flags = flags | ReactiveFlags.Dirty;
    }
  }

  function safeUpdate(node: ReactiveNode, stackBase: number): boolean {
    try {
      return update(node);
    } catch (err) {
      while (checkStackTop > stackBase) {
        checkStack[--checkStackTop] = undefined;
      }
      throw err;
    }
  }

  function checkDirty(link: Link, sub: ReactiveNode): boolean {
    const stackBase = checkStackTop;
    let top = stackBase;
    let checkDepth = 0;
    let dirty = false;

    top: do {
      const dep = link.dep;
      const flags = dep.flags;

      if (sub.flags & ReactiveFlags.Dirty) {
        dirty = true;
      } else if (
        (flags & (ReactiveFlags.Mutable | ReactiveFlags.Dirty)) ===
        (ReactiveFlags.Mutable | ReactiveFlags.Dirty)
      ) {
        // Publish the cursor so nested checks keep saved frames and a throw
        // cannot leave it above this traversal's base.
        checkStackTop = top;
        const updated =
          top > stackBase ? safeUpdate(dep, stackBase) : update(dep);
        if (updated) {
          const subs = dep.subs!;
          if (subs.nextSub !== undefined) {
            shallowPropagate(subs);
          }
          dirty = true;
        }
      } else if (
        (flags & (ReactiveFlags.Mutable | ReactiveFlags.Pending)) ===
        (ReactiveFlags.Mutable | ReactiveFlags.Pending)
      ) {
        if (link.nextSub !== undefined || link.prevSub !== undefined) {
          checkStack[top++] = link;
        }
        link = dep.deps!;
        sub = dep;
        ++checkDepth;
        continue;
      }

      if (!dirty) {
        const nextDep = link.nextDep;
        if (nextDep !== undefined) {
          link = nextDep;
          continue;
        }
      }

      while (checkDepth--) {
        const firstSub = sub.subs!;
        const hasMultipleSubs = firstSub.nextSub !== undefined;
        if (hasMultipleSubs) {
          link = checkStack[--top]!;
          checkStack[top] = undefined;
        } else {
          link = firstSub;
        }
        if (dirty) {
          checkStackTop = top;
          const updated =
            top > stackBase ? safeUpdate(sub, stackBase) : update(sub);
          if (updated) {
            if (hasMultipleSubs) {
              shallowPropagate(firstSub);
            }
            sub = link.sub;
            continue;
          }
          dirty = false;
        } else {
          sub.flags &= ~ReactiveFlags.Pending;
        }
        sub = link.sub;
        const nextDep = link.nextDep;
        if (nextDep !== undefined) {
          link = nextDep;
          continue top;
        }
      }

      checkStackTop = stackBase;
      return dirty;
    } while (true);
  }

  function shallowPropagate(link: Link, untold?: boolean): void {
    do {
      const sub = link.sub;
      const flags = sub.flags;
      if (
        (flags & (ReactiveFlags.Pending | ReactiveFlags.Dirty)) ===
        ReactiveFlags.Pending
      ) {
        sub.flags = flags | ReactiveFlags.Dirty;
        if (
          (flags & (ReactiveFlags.Watching | ReactiveFlags.RecursedCheck)) ===
          ReactiveFlags.Watching
        ) {
          notify(sub);
        }
      } else if (
        untold &&
        !(flags & (ReactiveFlags.RecursedCheck | ReactiveFlags.Dirty))
      ) {
        // No event is on its way to this subscriber so the next one updates it
        sub.flags = flags | ReactiveFlags.Dirty | ReactiveFlags.Recursed;
      }
    } while ((link = link.nextSub!) !== undefined);
  }

  function isValidLink(checkLink: Link, sub: ReactiveNode): boolean {
    let link = sub.depsTail;
    while (link !== undefined) {
      if (link === checkLink) {
        return true;
      }
      link = link.prevDep;
    }
    return false;
  }
}
