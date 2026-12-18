/**
 * Index balanced Markdown label brackets in one pass.
 *
 * Inline-code spans are skipped using exact-length backtick runs, matching
 * the delimiter rule used by the link scanners. Each matched opening bracket
 * points to its closing bracket and to a linked list of all structural
 * brackets inside that label. Unmatched outer brackets do not prevent a
 * later, valid inner link from being indexed.
 *
 * @param {string} text - Markdown source text.
 * @returns {{closingIndex: Int32Array, delimiterHead: Int32Array, delimiterNext: Int32Array}}
 */
export function markdownBracketPairs(text) {
  const closingIndex = new Int32Array(text.length)
  const delimiterHead = new Int32Array(text.length)
  const delimiterNext = new Int32Array(text.length)
  closingIndex.fill(-1)
  delimiterHead.fill(-1)
  delimiterNext.fill(-1)

  // Index backtick runs and their next exact-length occurrence. Pairing is
  // greedy from left to right; runs inside a matched code span are skipped.
  const tickRuns = []
  const runsByLength = new Map()
  for (let cursor = 0; cursor < text.length;) {
    if (text[cursor] !== '\x60') {
      cursor += 1
      continue
    }
    let end = cursor + 1
    while (text[end] === '\x60') end += 1
    const runIndex = tickRuns.length
    const run = { start: cursor, end, length: end - cursor }
    tickRuns.push(run)
    let indexes = runsByLength.get(run.length)
    if (indexes === undefined) {
      indexes = []
      runsByLength.set(run.length, indexes)
    }
    indexes.push(runIndex)
    cursor = end
  }

  const nextSameRun = new Int32Array(tickRuns.length)
  nextSameRun.fill(-1)
  for (const indexes of runsByLength.values()) {
    for (let index = 0; index + 1 < indexes.length; index += 1) {
      nextSameRun[indexes[index]] = indexes[index + 1]
    }
  }

  const codeSpans = []
  for (let runIndex = 0; runIndex < tickRuns.length;) {
    const run = tickRuns[runIndex]
    let slashCount = 0
    for (let previous = run.start - 1; previous >= 0 && text[previous] === '\\'; previous -= 1) {
      slashCount += 1
    }
    if (slashCount % 2 === 1) {
      runIndex += 1
      continue
    }

    const closeRunIndex = nextSameRun[runIndex]
    if (closeRunIndex < 0) {
      runIndex += 1
      continue
    }
    const closeRun = tickRuns[closeRunIndex]
    codeSpans.push({ start: run.start, end: closeRun.end })
    runIndex += 1
    while (runIndex < tickRuns.length && tickRuns[runIndex].start < closeRun.end) {
      runIndex += 1
    }
  }

  const stack = []
  let spanIndex = 0
  for (let cursor = 0; cursor < text.length;) {
    while (spanIndex < codeSpans.length && cursor >= codeSpans[spanIndex].end) {
      spanIndex += 1
    }
    if (
      spanIndex < codeSpans.length &&
      cursor >= codeSpans[spanIndex].start &&
      cursor < codeSpans[spanIndex].end
    ) {
      cursor = codeSpans[spanIndex].end
      continue
    }

    const character = text[cursor]
    if (character === '\\') {
      cursor += 2
      continue
    }
    if (character === '[') {
      stack.push({ open: cursor, head: cursor, tail: cursor })
    } else if (character === ']' && stack.length > 0) {
      const entry = stack.pop()
      delimiterNext[entry.tail] = cursor
      entry.tail = cursor
      closingIndex[entry.open] = cursor
      delimiterHead[entry.open] = entry.head

      // Splice a completed nested label's delimiter chain into its parent
      // in O(1), so deeply nested labels remain linear rather than quadratic.
      if (stack.length > 0) {
        const parent = stack[stack.length - 1]
        delimiterNext[parent.tail] = entry.head
        parent.tail = entry.tail
      }
    }
    cursor += 1
  }

  return { closingIndex, delimiterHead, delimiterNext }
}

function inlineLinkRanges(text) {
  const ranges = []
  const bracketPairs = markdownBracketPairs(text)
  const candidates = /(!?)\[/g
  let candidate
  while ((candidate = candidates.exec(text)) !== null) {
    const linkStart = candidate.index
    const bracketStart = linkStart + candidate[1].length
    const labelEnd = bracketPairs.closingIndex[bracketStart]
    if (labelEnd < 0 || text[labelEnd + 1] !== '(') continue

    let destinationDepth = 1
    let angle = false
    let quote = ''
    let cursor = labelEnd + 2
    while (cursor < text.length) {
      const character = text[cursor]
      if (character === '\\') {
        cursor += 2
        continue
      }
      if (angle) {
        if (character === '>') angle = false
        cursor += 1
        continue
      }
      if (quote !== '') {
        if (character === quote) quote = ''
        cursor += 1
        continue
      }
      if (character === '<') angle = true
      else if ((character === '"' || character === "'") && /\s/u.test(text[cursor - 1] ?? '')) quote = character
      else if (character === '(') destinationDepth += 1
      else if (character === ')') {
        destinationDepth -= 1
        if (destinationDepth === 0) {
          ranges.push({ start: linkStart, end: cursor + 1 })
          candidates.lastIndex = cursor + 1
          break
        }
      }
      cursor += 1
    }
  }
  return ranges
}

function protectedTextRanges(text) {
  const patterns = [
    /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, // inline code spans, including multiline and multi-backtick delimiters
    /^ {0,3}(?:`{3,}|~{3,})[^\n]*(?:\n|$)/gm, // Markdown fence marker lines
    /\{\{[\s\S]*?\}\}/g, // common template placeholders
    /\$\{[^}\n]*\}/g, // interpolation placeholders
    /<[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+(?:\.[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+)*@[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?)+>/gu, // Markdown email autolinks
    /(?<![\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~.-])[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+(?:\.[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+)*@[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?)+(?![\p{L}\p{N}-])/gu, // plain email addresses
    /<\/?[A-Za-z](?:"[^"]*"|'[^']*'|[^'">])*>/g, // HTML/XML tags
    // Markdown links are added below with balanced-destination scanning
    /https?:\/\/[^\s<>()]+/g, // URLs
  ]
  const ranges = []
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      ranges.push({ start: match.index, end: match.index + match[0].length })
    }
  }
  ranges.push(...inlineLinkRanges(text))
  ranges.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged = []
  for (const range of ranges) {
    const previous = merged.at(-1)
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end)
    } else {
      merged.push({ ...range })
    }
  }
  return merged
}

/**
 * Move a proposed fragment boundary out of a protected syntax token when the
 * complete token fits in one provider request.
 * @param ranges - protected source ranges, in UTF-16 offsets.
 * @param offset - current fragment's source offset.
 * @param boundary - proposed local boundary.
 * @param maxChars - maximum fragment size.
 * @returns a local boundary that does not bisect a protected token.
 */
function protectBoundary(ranges, offset, boundary, maxChars) {
  const absolute = offset + boundary
  // protectedTextRanges() returns sorted, disjoint ranges. Find the first
  // range whose end is after the proposed boundary instead of rescanning the
  // complete list for every fragment of a long document.
  let low = 0
  let high = ranges.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (ranges[middle].end <= absolute) low = middle + 1
    else high = middle
  }
  const range = ranges[low]
  if (
    range === undefined ||
    range.start >= absolute ||
    range.end <= absolute ||
    range.end - range.start > maxChars
  ) return boundary
  if (range.start > offset) return range.start - offset
  if (range.end - offset <= maxChars) return range.end - offset
  return boundary
}

/**
 * Validate JSON and locate only string-value tokens, never object keys.
 *
 * Source offsets let us replace values without reserializing the document:
 * whitespace, key spelling, numeric notation, booleans, null and nesting
 * remain unchanged.
 * @param source - the JSON source text.
 * @returns string-value tokens in source order.
 */
export function jsonStringValueTokens(source) {
  JSON.parse(source)
  const tokens = []
  let index = 0
  while (index < source.length) {
    if (source[index] !== '"') {
      index += 1
      continue
    }
    const start = index
    index += 1
    while (index < source.length) {
      const character = source[index]
      if (character === '\\') {
        index += 2
        continue
      }
      index += 1
      if (character === '"') break
    }
    const end = index
    let next = end
    while (next < source.length && /[\t\n\r ]/u.test(source[next])) next += 1
    if (source[next] !== ':') {
      const value = JSON.parse(source.slice(start, end))
      tokens.push({ start, end, value })
    }
  }
  return tokens
}

// Reuse the ICU segmenter across fragment boundaries. Its iterator stops
// at the first boundary that crosses the proposed cut.
const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * Keep fragment boundaries on grapheme boundaries whenever the complete
 * grapheme fits. Oversized graphemes may be divided between code points, but
 * never inside a UTF-16 surrogate pair.
 * @param text - the remaining source text.
 * @param boundary - proposed UTF-16 boundary.
 * @param maxChars - provider fragment limit.
 * @returns a safe local boundary.
 */
function adjustGraphemeBoundary(text, boundary, maxChars) {
  for (const item of GRAPHEME_SEGMENTER.segment(text)) {
    const start = item.index
    const end = start + item.segment.length
    if (start < boundary && end > boundary) {
      if (start > 0) return start
      if (end <= maxChars) return end

      // This one grapheme is larger than the whole fragment budget. Preserve
      // code points even though keeping the grapheme intact is impossible.
      let safe = 0
      while (safe < text.length) {
        const point = text.codePointAt(safe)
        const width = point > 0xffff ? 2 : 1
        if (safe + width > maxChars) break
        safe += width
        if (safe >= boundary) break
      }
      if (safe === 0) {
        throw new RangeError('splitText: maxChars is smaller than one Unicode code point')
      }
      return safe
    }
  }
  return boundary
}

/**
 * Split text into request-sized pieces on paragraph, then line, then sentence,
 * then word boundaries. Complete inline syntax tokens (code spans, template
 * placeholders, HTML tags, Markdown links and URLs) are kept in one fragment
 * whenever the token itself fits the provider limit.
 *
 * The separator always stays with the fragment it closes, so concatenating
 * the fragments reproduces the source exactly.
 * @param text - source text.
 * @param maxChars - per-fragment limit in UTF-16 code units.
 * @returns the fragments in source order.
 */
export function splitText(text, maxChars) {
  if (maxChars < 1) throw new RangeError('splitText: maxChars must be positive')
  if (text.length <= maxChars) return [text]
  const fragments = []
  const ranges = protectedTextRanges(text)
  let rest = text
  let offset = 0
  // A break earlier than this would produce a run of tiny fragments; the
  // coarse separators are preferred, but only when they still fill the
  // request reasonably well.
  const minCut = Math.floor(maxChars / 2)
  let offset = 0
  while (text.length - offset > maxChars) {
    const window = text.slice(offset, offset + maxChars)
    let cut = -1
    let size = 0
    for (const separator of ['\n\n', '\n', '. ', ' ']) {
      const found = window.lastIndexOf(separator)
      if (found >= minCut) {
        cut = found
        size = separator.length
        break
      }
    }
    let boundary = cut < 0 ? maxChars : cut + size
    boundary = protectBoundary(ranges, offset, boundary, maxChars)

    // Segment a bounded lookahead window instead of copying and rescanning the
    // complete remaining suffix for every fragment. Two extra UTF-16 units
    // are enough to identify a grapheme crossing the provider boundary.
    const graphemeWindow = text.slice(offset, offset + maxChars + 2)
    boundary = adjustGraphemeBoundary(graphemeWindow, boundary, maxChars)
    fragments.push(text.slice(offset, offset + boundary))
    offset += boundary
  }
  if (offset < text.length) fragments.push(text.slice(offset))
  return fragments
}
