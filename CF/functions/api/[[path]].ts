import { handleRequest } from '../../src/app';
import type { Env } from '../../src/env';

export const onRequest: PagesFunction<Env> = async ({ request, env, waitUntil }) =>
  handleRequest(request, env, waitUntil);
