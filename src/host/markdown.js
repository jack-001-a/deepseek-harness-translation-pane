import { markdownBracketPairs } from './text.js'

/**
 * Conservative Markdown lexer for structure-preserving translation.
 *
 * This is not a full CommonMark parser. It identifies common opaque syntax
 * spans and returns an ordered, lossless sequence. Link labels and ordinary
 * prose remain translatable; protected spans are copied back exactly.
 */

/**
 * Separate translatable prose from Markdown syntax and non-prose payloads.
 * @param {string} source - Markdown source text.
 * @returns {{text: string, translate: boolean}[]} Lossless ordered segments.
 */
export function markdownSegments(source) {
  const ranges = []
  const add = (start, end) => {
    if (Number.isInteger(start) && Number.isInteger(end) && end > start) {
      ranges.push({ start, end })
    }
  }
  const addMatches = (pattern) => {
    for (const match of source.matchAll(pattern)) {
      add(match.index, match.index + match[0].length)
    }
  }

  // Fenced code blocks are protected whole, including opening and closing
  // delimiters. An unclosed fence protects to EOF rather than exposing code.
  const lineBounds = (start) => {
    let lineEnd = start
    while (lineEnd < source.length && source[lineEnd] !== '\n' && source[lineEnd] !== '\r') {
      lineEnd += 1
    }
    let nextLineStart = lineEnd
    if (source.startsWith('\r\n', lineEnd)) nextLineStart += 2
    else if (lineEnd < source.length) nextLineStart += 1
    return { lineEnd, nextLineStart }
  }

  const isIndentedCodeLine = (value) => {
    if (/^[ \t]*$/u.test(value)) return false
    let columns = 0
    for (const character of value) {
      if (character === ' ') columns += 1
      else if (character === '\t') columns += 4 - (columns % 4)
      else break
      if (columns >= 4) return true
    }
    return false
  }
  const followsBlockBoundary = (start) => {
    if (start === 0) return true
    let previousEnd = start
    if (source[previousEnd - 1] === '\n') previousEnd -= 1
    if (source[previousEnd - 1] === '\r') previousEnd -= 1
    let previousStart = previousEnd
    while (
      previousStart > 0 &&
      source[previousStart - 1] !== '\n' &&
      source[previousStart - 1] !== '\r'
    ) previousStart -= 1
    const previousLine = source.slice(previousStart, previousEnd)
    return (
      /^[ \t]*$/u.test(previousLine) ||
      /^ {0,3}#{1,6}(?:[ \t]+|$)/u.test(previousLine) ||
      /^ {0,3}(?:(?:\*|_|-)[ \t]*){3,}[ \t]*$/u.test(previousLine) ||
      /^ {0,3}(?:\x60{3,}|~{3,})[ \t]*$/u.test(previousLine)
    )
  }

  const visualIndentColumns = (value) => {
    let columns = 0
    for (const character of value) {
      if (character === '\t') columns += 4 - (columns % 4)
      else columns += 1
    }
    return columns
  }

  // Index line boundaries and list markers once. The nested-fence lookup used
  // to walk every preceding line for every indented fence candidate, making a
  // long paragraph of indented fence-like text quadratic in document length.
  const documentLines = []
  for (let start = 0; start < source.length;) {
    const bounds = lineBounds(start)
    documentLines.push({ start, end: bounds.lineEnd, next: bounds.nextLineStart })
    start = bounds.nextLineStart
  }

  // Build the sparse range-minimum index only when a nested fence candidate
  // is actually encountered. Ordinary prose documents and documents without
  // list markers avoid the O(n log n) tables entirely.
  let nestedFenceIndex
  const ensureNestedFenceIndex = () => {
    if (nestedFenceIndex !== undefined) return nestedFenceIndex

    const listMarkersByIndent = new Map()
    // A list marker is indexed by the visual indentation of its content, which
    // is the same quantity used to constrain a nested fence's closing delimiter.
    for (let index = 0; index < documentLines.length; index += 1) {
      const bounds = documentLines[index]
      const line = source.slice(bounds.start, bounds.end)
      const marker = /^([ \t]*)(?:[-+*]|\d+[.)])[ \t]+/u.exec(line)
      if (marker === null) continue
      const contentIndent = visualIndentColumns(marker[0])
      let bucket = listMarkersByIndent.get(contentIndent)
      if (bucket === undefined) {
        bucket = []
        listMarkersByIndent.set(contentIndent, bucket)
      }
      bucket.push(index)
    }

    const index = {
      listMarkersByIndent,
      nextBlankAfter: null,
      minimumIndentInRange: () => 0xffffffff,
    }
    if (listMarkersByIndent.size === 0) {
      nestedFenceIndex = index
      return index
    }

    const lineCount = documentLines.length
    const lineIndents = new Uint32Array(lineCount)
    const nextBlankAfter = new Int32Array(lineCount)
    let nextBlank = -1
    for (let lineIndex = lineCount - 1; lineIndex >= 0; lineIndex -= 1) {
      const bounds = documentLines[lineIndex]
      const line = source.slice(bounds.start, bounds.end)
      const blank = /^[ \t]*$/u.test(line)
      lineIndents[lineIndex] = blank
        ? 0xffffffff
        : visualIndentColumns(line.match(/^[ \t]*/u)?.[0] ?? '')
      nextBlankAfter[lineIndex] = nextBlank
      if (blank) nextBlank = lineIndex
    }

    // Sparse-table range minima determine whether a blank-separated paragraph
    // outdented beyond a candidate list item. Each lookup stays logarithmic.
    const log2 = new Uint8Array(lineCount + 1)
    for (let length = 2; length <= lineCount; length += 1) {
      log2[length] = log2[Math.floor(length / 2)] + 1
    }
    const minimumIndentLevels = [lineIndents]
    for (let level = 1; (1 << level) <= lineCount; level += 1) {
      const width = 1 << level
      const half = width >> 1
      const previous = minimumIndentLevels[level - 1]
      const current = new Uint32Array(lineCount)
      for (let lineIndex = 0; lineIndex + width <= lineCount; lineIndex += 1) {
        current[lineIndex] = Math.min(previous[lineIndex], previous[lineIndex + half])
      }
      minimumIndentLevels.push(current)
    }
    index.nextBlankAfter = nextBlankAfter
    index.minimumIndentInRange = (rangeStart, rangeEnd) => {
      if (rangeStart > rangeEnd) return 0xffffffff
      const length = rangeEnd - rangeStart + 1
      const level = log2[length]
      const width = 1 << level
      const values = minimumIndentLevels[level]
      return Math.min(values[rangeStart], values[rangeEnd - width + 1])
    }

    nestedFenceIndex = index
    return index
  }

  const latestMarkerBefore = (contentIndent, lineIndex, index) => {
    const markers = index.listMarkersByIndent.get(contentIndent)
    if (markers === undefined) return -1
    let low = 0
    let high = markers.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (markers[middle] < lineIndex) low = middle + 1
      else high = middle
    }
    return low === 0 ? -1 : markers[low - 1]
  }

  const nestedListFence = (line, lineIndex) => {
    const indentation = line.match(/^[ \t]+/u)?.[0] ?? ''
    const token = /^(?:\x60{3,}|~{3,})/u.exec(line.slice(indentation.length))
    if (token === null) return null
    const currentIndent = visualIndentColumns(indentation)
    if (currentIndent < 4) return null

    const index = ensureNestedFenceIndex()
    if (index.listMarkersByIndent.size === 0) return null

    // Only four content-indent values can contain a fence at this indentation.
    // The latest marker at a given indentation is sufficient: if it was
    // invalidated by a blank-separated outdent, every older item at that same
    // indentation was invalidated by that same outdent as well.
    let nearestValidMarker = -1
    let nearestContentIndent = -1
    for (let contentIndent = Math.max(0, currentIndent - 3); contentIndent <= currentIndent; contentIndent += 1) {
      const markerIndex = latestMarkerBefore(contentIndent, lineIndex, index)
      if (markerIndex < 0 || markerIndex <= nearestValidMarker) continue
      const blankIndex = index.nextBlankAfter[markerIndex]
      if (blankIndex >= 0 && blankIndex < lineIndex) {
        const minimumIndent = index.minimumIndentInRange(blankIndex + 1, lineIndex - 1)
        if (minimumIndent < contentIndent) continue
      }
      nearestValidMarker = markerIndex
      nearestContentIndent = contentIndent
    }
    if (nearestValidMarker < 0) return null
    return {
      token: token[0],
      minimumClosingIndent: nearestContentIndent,
      maximumClosingIndent: nearestContentIndent + 3,
    }
  }

  let lineIndex = 0
  while (lineIndex < documentLines.length) {
    const currentLine = documentLines[lineIndex]
    const lineStart = currentLine.start
    const line = source.slice(currentLine.start, currentLine.end)
    let opening = line.match(/^ {0,3}(\x60{3,}|~{3,})/u)
    let quoteDepth = 0
    let minimumClosingIndent = 0
    let maximumClosingIndent = 3

    if (opening === null) {
      const quotedOpening = line.match(/^ {0,3}((?:>[ \t]?)+)[ \t]{0,3}(?:(?:[-+*]|\d+[.)])[ \t]+)?(\x60{3,}|~{3,})/u)
      if (quotedOpening !== null) {
        quoteDepth = (quotedOpening[1].match(/>/gu) ?? []).length
        opening = [quotedOpening[0], quotedOpening[2]]
      }
    }

    if (opening === null) {
      const nestedOpening = nestedListFence(line, lineIndex)
      if (nestedOpening !== null) {
        minimumClosingIndent = nestedOpening.minimumClosingIndent
        maximumClosingIndent = nestedOpening.maximumClosingIndent
        opening = [line, nestedOpening.token]
      }
    }

    if (opening === null) {
      if (isIndentedCodeLine(line) && followsBlockBoundary(lineStart)) {
        // CommonMark indented code blocks accept four columns of indentation;
        // blank lines are part of the block only when another indented line
        // follows, so trailing prose is not swallowed accidentally.
        let cursor = currentLine.next
        let blockEnd = currentLine.next
        while (cursor < source.length) {
          const candidateLine = lineBounds(cursor)
          const candidate = source.slice(cursor, candidateLine.lineEnd)
          if (isIndentedCodeLine(candidate)) {
            blockEnd = candidateLine.nextLineStart
            cursor = candidateLine.nextLineStart
            continue
          }
          if (/^[ \t]*$/u.test(candidate)) {
            cursor = candidateLine.nextLineStart
            continue
          }
          break
        }
        add(lineStart, blockEnd)
        while (
          lineIndex < documentLines.length &&
          documentLines[lineIndex].start < blockEnd
        ) lineIndex += 1
        continue
      }
      lineIndex += 1
      continue
    }

    const fenceChar = opening[1][0]
    const fenceLength = opening[1].length
    const fenceUnit = fenceChar === '\x60' ? '\\x60' : '~'
    const quotePrefix = quoteDepth === 0
      ? ''
      : '(?:>[ \\t]?){' + quoteDepth + '}[ \\t]{0,3}'
    const closing = new RegExp(
      '^ {' + minimumClosingIndent + ',' + maximumClosingIndent + '}' + quotePrefix +
      fenceUnit + '{' + fenceLength + ',}[ \\t]*$',
    )
    let cursor = currentLine.next
    let fenceEnd = source.length
    while (cursor < source.length) {
      const candidateLine = lineBounds(cursor)
      const candidate = source.slice(cursor, candidateLine.lineEnd)
      if (closing.test(candidate)) {
        fenceEnd = candidateLine.nextLineStart
        break
      }
      cursor = candidateLine.nextLineStart
    }
    add(lineStart, fenceEnd)
    while (
      lineIndex < documentLines.length &&
      documentLines[lineIndex].start < fenceEnd
    ) lineIndex += 1
  }
  // Reference-style link definitions are opaque: translating their label,
  // destination or title would disconnect every use of that reference.
  const referenceDefinitions = new Set()
  const definitionPattern = /^ {0,3}\[([^\]\r\n]+)\]:[ \t]*(?:<[^>\r\n]*>|[^ \t\r\n]+)(?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^\r\n)]*\))?)?[ \t]*$/gm
  for (const match of source.matchAll(definitionPattern)) {
    referenceDefinitions.add(match[1].trim().replace(/\s+/g, ' ').toLowerCase())
    let definitionEnd = match.index + match[0].length
    const definitionHasTitle = /[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\))[ \t]*$/.test(match[0])
    if (!definitionHasTitle) {
      let nextLineStart = definitionEnd
      if (source.startsWith('\r\n', nextLineStart)) nextLineStart += 2
      else if (source[nextLineStart] === '\n' || source[nextLineStart] === '\r') nextLineStart += 1
      else nextLineStart = -1
      if (nextLineStart >= 0) {
        const titleLineBounds = lineBounds(nextLineStart)
        const titleLine = source.slice(nextLineStart, titleLineBounds.lineEnd)
        if (/^ {0,3}(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^\r\n)]*\))[ \t]*$/.test(titleLine)) {
          definitionEnd = titleLineBounds.nextLineStart
        }
      }
    }
    add(match.index, definitionEnd)
  }

  // Resolve link-label brackets once. Both inline and reference links use this
  // index so a document containing unmatched "[" characters is still scanned
  // in linear time instead of retrying every possible closing bracket.
  const bracketPairs = markdownBracketPairs(source)

  // Translate reference-link labels, but preserve their delimiters and
  // identifiers. Images remain opaque like inline images.
  const referenceCandidates = /(!?)\[/g
  let referenceCandidate
  while ((referenceCandidate = referenceCandidates.exec(source)) !== null) {
    const linkStart = referenceCandidate.index
    const labelStart = linkStart + referenceCandidate[1].length
    const labelEnd = bracketPairs.closingIndex[labelStart]
    if (labelEnd < 0 || source[labelEnd + 1] === '(') continue

    const label = source.slice(labelStart + 1, labelEnd)
    // Reference labels and identifiers must not cross line boundaries, as
    // with the previous line-oriented matcher.
    if (label.includes('\n') || label.includes('\r')) continue

    let linkEnd = labelEnd + 1
    let identifier = label
    if (source[linkEnd] === '[') {
      const identifierEnd = bracketPairs.closingIndex[linkEnd]
      if (identifierEnd >= 0) {
        const explicitIdentifier = source.slice(linkEnd + 1, identifierEnd)
        if (!explicitIdentifier.includes('\n') && !explicitIdentifier.includes('\r')) {
          if (explicitIdentifier.length > 0) identifier = explicitIdentifier
          linkEnd = identifierEnd + 1
        }
      }
    }

    const normalized = identifier.trim().replace(/\s+/g, ' ').toLowerCase()
    if (!referenceDefinitions.has(normalized)) continue

    if (referenceCandidate[1] === '!') {
      add(linkStart, linkEnd)
    } else {
      for (
        let delimiter = bracketPairs.delimiterHead[labelStart];
        delimiter >= 0;
        delimiter = bracketPairs.delimiterNext[delimiter]
      ) {
        add(delimiter, delimiter + 1)
      }
      add(labelEnd + 1, linkEnd)
    }
    referenceCandidates.lastIndex = Math.max(referenceCandidates.lastIndex, linkEnd)
  }

  // Inline code, template tokens, HTML, autolinks, bare URLs and entities.
  addMatches(/(?<!\x60)(\x60+)(?!\x60)[\s\S]*?(?<!\x60)\1(?!\x60)/g)
  addMatches(/\{\{[\s\S]*?\}\}/g)
  addMatches(/\$\{[^}\n]*\}/g)
  addMatches(/<\/?[A-Za-z](?:"[^"]*"|'[^']*'|[^'">])*>/g)
  addMatches(/<[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+(?:\.[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+)*@[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?)+>/gu) // Markdown email autolinks
  addMatches(/(?<![\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~.-])[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+(?:\.[\p{L}\p{N}\p{M}!#$%&'*+/=?^_`{|}~-]+)*@[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?(?:\.[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?)+(?![\p{L}\p{N}-])/gu) // plain email addresses
  addMatches(/<https?:\/\/[^>\s]+>/gi)
  addMatches(/https?:\/\/[^\s<>()]+/gi)
  addMatches(/&(?:#\d+|#x[\da-f]+|[a-z][\w]+);/gi)
  // Snapshot existing opaque ranges in sorted order, with prefix maximum
  // ends. This lets comment/raw-element containment checks run in O(log n)
  // instead of repeatedly scanning every prior range on adversarial input.
  const createEnclosingEndLookup = () => {
    const ordered = [...ranges].sort((left, right) => left.start - right.start)
    const prefixMaxEnd = []
    let maximum = -1
    for (const range of ordered) {
      maximum = Math.max(maximum, range.end)
      prefixMaxEnd.push(maximum)
    }
    return (position) => {
      let low = 0
      let high = ordered.length - 1
      let last = -1
      while (low <= high) {
        const middle = (low + high) >> 1
        if (ordered[middle].start < position) {
          last = middle
          low = middle + 1
        } else {
          high = middle - 1
        }
      }
      return last < 0 || prefixMaxEnd[last] <= position ? undefined : prefixMaxEnd[last]
    }
  }
  let enclosingEndAt = createEnclosingEndLookup()

  // HTML comments are non-rendered markup and may span multiple lines.
  // Preserve an unclosed comment through EOF rather than exposing its payload.
  let commentCursor = 0
  while (commentCursor < source.length) {
    const commentStart = source.indexOf('<!--', commentCursor)
    if (commentStart < 0) break
    const enclosingEnd = enclosingEndAt(commentStart)
    if (enclosingEnd !== undefined) {
      commentCursor = enclosingEnd
      continue
    }
    // HTML defines both --> and --!> as comment-end tokens. Stop at
    // the first valid terminator so a legacy closing form cannot hide the
    // remainder of the document from translation.
    const commentClose = /--!?>/.exec(source.slice(commentStart + 4))
    const commentEnd = commentClose === null
      ? source.length
      : commentStart + 4 + commentClose.index + commentClose[0].length
    add(commentStart, commentEnd)
    commentCursor = commentEnd
  }

  // Refresh the lookup after comment ranges have been added.
  enclosingEndAt = createEnclosingEndLookup()
  // Protect raw HTML/code payloads as complete blocks, not only their tags.
  const rawElements = /<(script|style|pre|code|textarea|title|xmp|iframe|noembed|noframes|plaintext)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi
  let rawCoveredUntil = -1
  for (const match of source.matchAll(rawElements)) {
    const start = match.index
    if (start < rawCoveredUntil) continue
    const enclosingEnd = enclosingEndAt(start)
    if (enclosingEnd !== undefined) {
      rawCoveredUntil = enclosingEnd
      continue
    }
    const tag = match[1].toLowerCase()
    if (tag === 'plaintext') {
      add(start, source.length)
      rawCoveredUntil = source.length
      continue
    }
    const closing = new RegExp('</' + tag + '\\s*>', 'ig')
    closing.lastIndex = start + match[0].length
    const closeMatch = closing.exec(source)
    rawCoveredUntil = closeMatch === null
      ? source.length
      : closeMatch.index + closeMatch[0].length
    add(start, rawCoveredUntil)
  }

  // Pipe tables are recognized only when a header is followed immediately by
  // a valid alignment row. Protect table separators but leave cell content
  // translatable. Inline code, HTML and comments are ignored while counting.
  enclosingEndAt = createEnclosingEndLookup()
  // Blockquote markers are container syntax, not table cell content. Parse
  // each quoted row after its complete quote prefix while retaining original
  // offsets so only the separators are protected in the returned segments.
  const indentationColumns = (value) => {
    let columns = 0
    for (const character of value) {
      if (character === '\t') columns += 4 - (columns % 4)
      else columns += 1
    }
    return columns
  }
  const tableLineView = (line) => {
    const raw = source.slice(line.start, line.end)
    const quotePrefix = raw.match(/^ {0,3}(?:(?:>[ \t]?)+)/u)?.[0] ?? ''
    let contentStart = line.start + quotePrefix.length
    const remainder = source.slice(contentStart, line.end)
    const leadingWhitespace = remainder.match(/^[ \t]*/u)?.[0] ?? ''
    const afterIndent = remainder.slice(leadingWhitespace.length)
    const listMarker = /^(?:[-+*]|\d+[.)])[ \t]+/u.exec(afterIndent)
    let containerIndent = indentationColumns(leadingWhitespace)
    if (listMarker !== null) {
      contentStart += leadingWhitespace.length + listMarker[0].length
      containerIndent = indentationColumns(leadingWhitespace + listMarker[0])
    } else if (containerIndent > 0) {
      contentStart += leadingWhitespace.length
    }
    return {
      contentStart,
      quoteDepth: (quotePrefix.match(/>/gu) ?? []).length,
      containerIndent,
    }
  }
  const tablePipes = (line, view = tableLineView(line)) => {
    const pipes = []
    let cursor = view.contentStart
    while (cursor < line.end) {
      if (source[cursor] === '\\') {
        if (source[cursor + 1] === '|') add(cursor, cursor + 2)
        cursor += 2
        continue
      }
      if (source[cursor] === '|') {
        const protectedEnd = enclosingEndAt(cursor)
        if (protectedEnd !== undefined) {
          cursor = protectedEnd
          continue
        }
        pipes.push(cursor)
      }
      cursor += 1
    }
    return pipes
  }
  const tableCellCount = (line, pipes, view = tableLineView(line)) => {
    if (pipes.length === 0) return 0
    const leadingOuter = source.slice(view.contentStart, pipes[0]).trim().length === 0
    const trailingOuter = source.slice(pipes[pipes.length - 1] + 1, line.end).trim().length === 0
    return pipes.length + 1 - Number(leadingOuter) - Number(trailingOuter)
  }
  const isTableDelimiter = (line, pipes, view = tableLineView(line)) => {
    if (pipes.length === 0) return false
    const cells = []
    let cellStart = view.contentStart
    for (const pipe of pipes) {
      cells.push(source.slice(cellStart, pipe).trim())
      cellStart = pipe + 1
    }
    cells.push(source.slice(cellStart, line.end).trim())
    if (cells[0] === '') cells.shift()
    if (cells[cells.length - 1] === '') cells.pop()
    return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/u.test(cell))
  }

  for (let index = 1; index < documentLines.length; index += 1) {
    const header = documentLines[index - 1]
    const delimiter = documentLines[index]
    if (
      enclosingEndAt(header.start) !== undefined ||
      enclosingEndAt(delimiter.start) !== undefined
    ) continue
    const headerView = tableLineView(header)
    const delimiterView = tableLineView(delimiter)
    if (
      headerView.quoteDepth !== delimiterView.quoteDepth ||
      headerView.containerIndent !== delimiterView.containerIndent
    ) continue
    const headerPipes = tablePipes(header, headerView)
    const delimiterPipes = tablePipes(delimiter, delimiterView)
    if (
      headerPipes.length === 0 ||
      !isTableDelimiter(delimiter, delimiterPipes, delimiterView) ||
      tableCellCount(header, headerPipes, headerView) !== tableCellCount(delimiter, delimiterPipes, delimiterView)
    ) continue

    for (const pipe of headerPipes) add(pipe, pipe + 1)
    // The alignment row is pure syntax; keep its exact text and line ending.
    add(delimiter.start, delimiter.next)
    const expectedCells = tableCellCount(header, headerPipes, headerView)
    let bodyIndex = index + 1
    for (; bodyIndex < documentLines.length; bodyIndex += 1) {
      const body = documentLines[bodyIndex]
      if (/^[ \t]*$/u.test(source.slice(body.start, body.end))) break
      if (enclosingEndAt(body.start) !== undefined) break
      const bodyView = tableLineView(body)
      if (
        bodyView.quoteDepth !== headerView.quoteDepth ||
        bodyView.containerIndent !== headerView.containerIndent
      ) break
      const bodyPipes = tablePipes(body, bodyView)
      if (
        bodyPipes.length === 0 ||
        tableCellCount(body, bodyPipes, bodyView) !== expectedCells
      ) break
      for (const pipe of bodyPipes) add(pipe, pipe + 1)
    }
    // Rows already accepted as part of this table cannot begin overlapping
    // tables. Resume at the first line that ended the body scan.
    index = bodyIndex
  }

  // Link labels can be translated; brackets, destinations and titles cannot.
  // Resolve bracket pairs once so unmatched "[" characters do not repeatedly
  // rescan the remaining document. Nested label delimiters are indexed as a
  // linked list, preserving the exact structural spans of a valid outer link.
  enclosingEndAt = createEnclosingEndLookup()
  const linkCandidates = /(!?)\[/g
  let candidate
  while ((candidate = linkCandidates.exec(source)) !== null) {
    const linkStart = candidate.index
    const bracketStart = linkStart + candidate[1].length

    const enclosingEnd = enclosingEndAt(linkStart)
    if (enclosingEnd !== undefined) {
      linkCandidates.lastIndex = Math.max(linkCandidates.lastIndex, enclosingEnd)
      continue
    }

    const labelEnd = bracketPairs.closingIndex[bracketStart]
    if (labelEnd < 0 || source[labelEnd + 1] !== '(') continue

    // Angle-bracket destinations and quoted titles do not affect parenthesis
    // balance. Escaped parentheses remain part of the destination itself.
    let depth = 1
    let angle = false
    let quote = ''
    let linkEnd = -1
    let cursor = labelEnd + 2
    while (cursor < source.length) {
      const character = source[cursor]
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
      else if ((character === '"' || character === "'") && /\s/u.test(source[cursor - 1] ?? '')) quote = character
      else if (character === '(') depth += 1
      else if (character === ')') {
        depth -= 1
        if (depth === 0) {
          linkEnd = cursor + 1
          break
        }
      }
      cursor += 1
    }
    if (linkEnd < 0) continue

    if (candidate[1] === '!') {
      add(linkStart, linkEnd)
    } else {
      for (
        let delimiter = bracketPairs.delimiterHead[bracketStart];
        delimiter >= 0;
        delimiter = bracketPairs.delimiterNext[delimiter]
      ) {
        add(delimiter, delimiter + 1)
      }
      add(labelEnd + 1, linkEnd)
    }
    linkCandidates.lastIndex = Math.max(linkCandidates.lastIndex, linkEnd)
  }

  // Common block prefixes, horizontal rules and formatting delimiters.
  addMatches(/^ {0,3}(?:(?:>[ \t]?)+(?:[-+*]|\d+[.)])[ \t]+|(?:>[ \t]?)+|#{1,6}[ \t]+|(?:[-+*]|\d+[.)])[ \t]+)(?:\[[ xX]\][ \t]+)?/gm)
  addMatches(/^ {0,3}(?:(?:\*|_|-)[ \t]*){3,}[ \t]*$/gm)
  addMatches(/\*\*|__|~~|(?<!\w)\*(?=\S)|(?<=\S)\*(?!\w)|(?<!\w)_(?=\S)|(?<=\S)_(?!\w)/g)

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

  const segments = []
  const append = (text, translate) => {
    if (text.length === 0) return
    const shouldTranslate = translate && /\S/u.test(text)
    const previous = segments.at(-1)
    if (previous && previous.translate === shouldTranslate) {
      previous.text += text
    } else {
      segments.push({ text, translate: shouldTranslate })
    }
  }

  let offset = 0
  for (const range of merged) {
    append(source.slice(offset, range.start), true)
    append(source.slice(range.start, range.end), false)
    offset = range.end
  }
  append(source.slice(offset), true)
  return segments
}
