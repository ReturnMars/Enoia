export function truncateUtf8(input: string, limit: number, jsonString = false) {
  let bytes = 0;
  let end = 0;
  for (const character of input) {
    bytes += jsonString ? Buffer.byteLength(JSON.stringify(character)) - 2 : Buffer.byteLength(character);
    if (bytes > limit) break;
    end += character.length;
  }
  return { text: input.slice(0, end), truncated: end < input.length };
}
