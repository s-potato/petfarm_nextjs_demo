import { requireUser } from '@/server/auth';
import { listen } from '@/server/events';
import { route } from '@/server/http';

export const dynamic = 'force-dynamic';

const KEEP_ALIVE_MS = 25_000;

/** Server-sent events for the player: farm, trades, inbox. */
export const GET = route(async (req) => {
  const user = await requireUser(req);
  const enc = new TextEncoder();
  let stop = (): void => {};
  const stream = new ReadableStream<Uint8Array>({
    async start(ctl) {
      let open = true;
      const send = (text: string) => {
        if (!open) return;
        try {
          ctl.enqueue(enc.encode(text));
        } catch {
          open = false;
        }
      };
      const off = await listen(user.id, ({ type, ...data }) => send(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
      // Sent once listening: from here on, no event is missed.
      send('retry: 5000\n: connected\n\n');
      const ping = setInterval(() => send(': keep-alive\n\n'), KEEP_ALIVE_MS);
      stop = () => {
        if (!open) return;
        open = false;
        off();
        clearInterval(ping);
        try {
          ctl.close();
        } catch {
          // Already closed by the reader.
        }
      };
      if (req.signal.aborted) stop();
      else req.signal.addEventListener('abort', () => stop(), { once: true });
    },
    cancel() {
      stop();
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Proxies such as nginx would otherwise hold the events back.
      'X-Accel-Buffering': 'no',
    },
  });
});
