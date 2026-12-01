/**
 * Finds each top-level element of a JSON array in a stream of text chunks, so a provider's list (tens of MB) is never
 * one string. It only tracks strings, escapes and bracket depth to see where an element ends; each element's text is
 * handed to the caller, which JSON.parses it, so per-element results are exactly JSON.parse's. Anything JSON.parse
 * would refuse at the array level (unterminated, trailing or missing comma, text after the closing bracket) throws.
 */
export type JsonListResult = { kind: 'array'; items: number } | { kind: 'other'; text: string };

const isWs = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;

export async function scanJsonArray(chunks: AsyncIterable<string>, onItem: (text: string) => void, maxOtherChars = 8 * 1024 * 1024): Promise<JsonListResult> {
  type State = 'start' | 'other' | 'beforeItem' | 'inItem' | 'done';
  let state: State = 'start';
  let other = '';
  let lead = '';           // whitespace before the first character, kept so a non-list body comes back whole
  let boms = 0;            // up to two leading byte-order marks are dropped, as response.text() does (PHP panels send them)
  let pending = '';        // the current element's text from earlier chunks
  let depth = 0; let inStr = false; let esc = false;
  let items = 0; let sawComma = false;
  for await (const chunk of chunks) {
    if (state === 'other') {
      other += chunk;
      if (other.length > maxOtherChars) throw new Error('response is not a list and is too large');
      continue;
    }
    let start = state === 'inItem' ? 0 : -1;
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk.charCodeAt(i);
      if (state === 'start') {
        if (c === 0xfeff && boms < 2 && lead === '') { boms++; continue; }
        if (isWs(c)) { lead += chunk[i]; continue; }
        if (c === 0x5b) { state = 'beforeItem'; continue; }
        state = 'other'; other = lead + chunk.slice(i);
        if (other.length > maxOtherChars) throw new Error('response is not a list and is too large');
        break;
      }
      if (state === 'done') { if (isWs(c)) continue; throw new SyntaxError('Unexpected non-whitespace character after JSON array'); }
      if (state === 'beforeItem') {
        if (isWs(c)) continue;
        if (c === 0x5d) {
          if (sawComma) throw new SyntaxError('Unexpected trailing comma in array');
          state = 'done'; continue;
        }
        if (c === 0x2c) throw new SyntaxError('Unexpected comma in array');
        state = 'inItem'; start = i; depth = 0; inStr = false; esc = false;
      }
      // inItem
      if (inStr) {
        if (esc) esc = false; else if (c === 0x5c) esc = true; else if (c === 0x22) inStr = false;
        continue;
      }
      if (c === 0x22) { inStr = true; continue; }
      if (c === 0x7b || c === 0x5b) { depth++; continue; }
      if ((c === 0x7d || c === 0x5d) && depth > 0) { depth--; continue; }
      if (depth === 0 && (c === 0x2c || c === 0x5d)) {
        onItem(pending + chunk.slice(start, i)); pending = ''; items++;
        if (c === 0x2c) { state = 'beforeItem'; sawComma = true; } else state = 'done';
        continue;
      }
      // Whitespace after an element stays in its text (JSON.parse ignores it); anything else after a complete value at
      // depth 0, such as `1 2`, also stays in the text, and JSON.parse of the element refuses it.
    }
    if (state === 'inItem') pending += chunk.slice(start);
  }
  if (state === 'other') return { kind: 'other', text: other };
  if (state === 'start') return { kind: 'other', text: lead };
  if (state !== 'done') throw new SyntaxError('Unexpected end of JSON input');
  return { kind: 'array', items };
}
