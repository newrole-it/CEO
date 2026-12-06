import type { Prisma } from "@prisma/client"

/**
 * The handlers of the task types the worker does not run inline. A module registers its handler
 * here, not in worker.ts, so the module and the worker do not import each other.
 */

/** A handler throws this to put its task back, to run at `until`. The try it used is given back. */
export class TaskDeferred extends Error {
  constructor(readonly until: Date) {
    super("deferred")
    this.name = "TaskDeferred"
  }
}

export type TaskHandler = (payload: Prisma.JsonValue, task: { id: string }) => Promise<void>

const handlers = new Map<string, TaskHandler>()

export function registerTaskHandler(type: string, handler: TaskHandler): void {
  handlers.set(type, handler)
}

export function handlerFor(type: string): TaskHandler | undefined {
  return handlers.get(type)
}
