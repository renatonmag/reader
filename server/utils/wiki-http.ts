// Glue between the wiki routes and h3: auth, body validation, error shape.
import type { H3Event, EventHandlerRequest } from 'h3'
import { z } from 'zod'
import { WikiError } from '../lib/wiki'

/** Error bodies look like `{ data: { error, message, field? } }`. */
export function httpError(status: number, error: string, message: string, field?: string, extra?: Record<string, unknown>) {
  return createError({ statusCode: status, statusMessage: message, data: { ...extra, error, message, field } })
}

export const wikiNameSchema = z
  .string()
  .transform((s) => s.trim())
  .pipe(
    z
      .string()
      .min(1, 'Give the wiki a name.')
      .max(80, 'Keep the name under 80 characters.')
      .regex(/^[^\p{Cc}]*$/u, 'The name has characters that are not allowed.'),
  )

export async function readValidBody<T extends z.ZodType>(event: H3Event, schema: T): Promise<z.infer<T>> {
  const result = schema.safeParse(await readBody(event).catch(() => undefined))
  if (!result.success) {
    const issue = result.error.issues[0]!
    throw httpError(400, 'invalid', issue.message, issue.path.join('.') || undefined)
  }
  return result.data
}

/** The signed-in user's id; the F1 middleware guarantees one on /api routes. */
export function ownerIdOf(event: H3Event) {
  const id = event.context.user?.id
  if (!id) throw httpError(401, 'unauthorized', 'Unauthorized')
  return id
}

/** A route handler that turns `WikiError`s into JSON errors with their status. */
export function defineWikiHandler<T>(fn: (event: H3Event<EventHandlerRequest>, ownerId: string) => Promise<T>) {
  return defineEventHandler(async (event) => {
    try {
      return await fn(event, ownerIdOf(event))
    } catch (e) {
      if (e instanceof WikiError) throw httpError(e.status, e.code, e.message, e.field, e.extra)
      throw e
    }
  })
}
