'use strict';
// Separates a model's reasoning from its answer in a streamed reply. Some models (MiniMax, DeepSeek-R1 style) inline it
// as <think>...</think> in the content; a tag may be split across chunks, so a trailing partial tag is held back until
// the next chunk decides it. Text outside the tags is the answer; text inside is reasoning (never shown as the answer,
// never replayed to the model as the assistant's words).
// Some models also start already inside the think block and emit only the
// closing </think> before the answer (observed live 2026-12-14: reasoning
// leaked into the final answer). A closing tag seen before any opening tag
// therefore marks everything before it as reasoning.
const OPEN = '<think>', CLOSE = '</think>';

function createReasoningSplitter() {
  let inside = false, opened = false, held = '';
  // Longest suffix of s that is a proper prefix of tag (a tag that may continue in the next chunk).
  const partial = (s, tag) => { for (let n = Math.min(s.length, tag.length - 1); n > 0; n--) if (tag.startsWith(s.slice(-n))) return n; return 0; };
  function feed(chunk, final = false) {
    let s = held + String(chunk || ''); held = '';
    const out = { answer: '', reasoning: '' };
    for (;;) {
      const lower = s.toLowerCase();
      if (inside) {
        const at = lower.indexOf(CLOSE);
        if (at === -1) {
          const keep = final ? 0 : partial(lower, CLOSE);
          out.reasoning += s.slice(0, s.length - keep); held = s.slice(s.length - keep);
          return out;
        }
        out.reasoning += s.slice(0, at);
        s = s.slice(at + CLOSE.length); inside = false;
        continue;
      }
      const atOpen = lower.indexOf(OPEN), atClose = opened ? -1 : lower.indexOf(CLOSE);
      const at = atOpen === -1 ? atClose : atClose === -1 ? atOpen : Math.min(atOpen, atClose);
      if (at === -1) {
        const keep = final ? 0 : Math.max(partial(lower, OPEN), opened ? 0 : partial(lower, CLOSE));
        out.answer += s.slice(0, s.length - keep); held = s.slice(s.length - keep);
        return out;
      }
      if (at === atClose && atClose !== atOpen) {
        // Closing tag with no opening: the model started inside its think
        // block; everything before the tag is reasoning, not the answer.
        out.reasoning += s.slice(0, at);
        s = s.slice(at + CLOSE.length); opened = true;
        continue;
      }
      out.answer += s.slice(0, at);
      s = s.slice(at + OPEN.length); inside = true; opened = true;
    }
  }
  return { feed, flush: () => feed('', true) };
}
// Whole-text cleanup for the assembled final answer: streamed chunks before
// a lone closing </think> were already emitted as deltas, so the final text
// is scrubbed here (reasoning before the tag is dropped, never replayed).
function stripLeakedReasoning(text) {
  let s = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '');
  const close = s.toLowerCase().indexOf(CLOSE);
  if (close !== -1) s = s.slice(close + CLOSE.length);
  return s.replace(/^\s+/, '');
}
module.exports = { createReasoningSplitter, stripLeakedReasoning };
