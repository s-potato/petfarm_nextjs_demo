import { notFound, route } from '@/server/http';

export const dynamic = 'force-dynamic';

// Unknown API paths answer in the contract's error format rather than with an HTML page.
const missing = route(async () => {
  throw notFound('route');
});
export { missing as DELETE, missing as GET, missing as PATCH, missing as POST, missing as PUT };
