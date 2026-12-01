import {
  type PhotoWorkerAPI,
  serve,
  WINDOW_METHODS,
  type WorkerRequest,
  type WorkerResponse,
} from '@prism/shared';
import {
  array,
  type GenericSchema,
  maxLength,
  number,
  object,
  pipe,
  safeInteger,
  safeParse,
  string,
  unknown,
} from 'valibot';

// Arguments of a call, more than any method takes, and characters of a method's name.
const MAX_ARGUMENTS = 8;
const MAX_METHOD_LENGTH = 64;

/** The arguments of a call, which each method checks itself. */
const ARGUMENTS = pipe(array(unknown()), maxLength(MAX_ARGUMENTS));

/**
 * A call the window sends, typed as `WorkerRequest` too. Its arguments are each method's to check.
 */
const WORKER_REQUEST: GenericSchema<unknown, WorkerRequest> = object({
  args: ARGUMENTS,
  id: pipe(number(), safeInteger()),
  method: pipe(string(), maxLength(MAX_METHOD_LENGTH)),
});

/**
 * Answers what a window sent the worker over its port. The window's page sends it straight, so
 * it may be anything:
 * - a message that isn't a call gets no answer, `null`, as it has no ID to answer;
 * - a call to a method the window may not use gets an error;
 * - a call with arguments of the wrong type or shape gets an error, as each method of `backend`
 *   checks its arguments before it does anything.
 */
export async function answerWindowCall(
  backend: PhotoWorkerAPI,
  message: unknown,
): Promise<WorkerResponse | null> {
  if (!safeParse(WORKER_REQUEST, message).success) {
    return null;
  }
  return await serve(backend, message as WorkerRequest, WINDOW_METHODS);
}
