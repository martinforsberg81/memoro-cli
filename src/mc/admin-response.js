const MAX_BYTES = 1024 * 1024;

export async function bodyText(response) {
  if (response.body?.getReader) {
    const reader = response.body.getReader(); const chunks = []; let size = 0;
    while (true) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > MAX_BYTES) { await reader.cancel(); throw Error('oversized'); } chunks.push(value); }
    return new TextDecoder().decode(Buffer.concat(chunks));
  }
  const text = await response.text();
  if (Buffer.byteLength(text) > MAX_BYTES) throw Error('oversized');
  return text;
}
