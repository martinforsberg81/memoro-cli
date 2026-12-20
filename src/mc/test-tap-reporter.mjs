// Keep Node's TAP bytes, with a private boundary at each completed file.
// The batch reader removes these diagnostic lines before retaining its TAP.
import { tap } from 'node:test/reporters';

export default async function* fileBoundaries(source) {
  const marker = process.env.MC_TAP_FILE_MARKER;
  async function* bounded() {
    for await (const event of source) {
      yield event;
      if (marker && event.type === 'test:summary' && event.data.file) {
        yield { type: 'test:diagnostic', data: { nesting: 0,
          message: marker + Buffer.from(event.data.file).toString('base64url') } };
      }
    }
  }
  yield* tap(bounded());
}
