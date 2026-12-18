import { test } from 'node:test'
import assert from 'node:assert/strict'

import { jsonStringValueTokens, splitText } from '../src/host/text.js'
import { markdownSegments } from '../src/host/markdown.js'

test('JSON token scanning returns string values but never object keys', () => {
  const source = JSON.stringify({
    name: 'hello',
    nested: ['world', 42, null, true],
    'escaped"key': 'line\nvalue',
    empty: '',
  }, null, 2)
  const tokens = jsonStringValueTokens(source)
  assert.deepEqual(tokens.map((token) => token.value), ['hello', 'world', 'line\nvalue', ''])
  for (const token of tokens) {
    assert.equal(JSON.parse(source.slice(token.start, token.end)), token.value)
  }
})

test('JSON token scanning supports top-level strings and escaped quotes', () => {
  const source = JSON.stringify('say "hello"')
  const tokens = jsonStringValueTokens(source)
  assert.deepEqual(tokens.map((token) => token.value), ['say "hello"'])
})

test('JSON token scanning rejects malformed JSON before returning offsets', () => {
  assert.throws(() => jsonStringValueTokens('{"value": }'), SyntaxError)
})

test('splitText preserves source, size bounds and complete fitting graphemes', () => {
  const source = [
    'A paragraph with a URL https://example.test/path and `inline code`.',
    '',
    'A second paragraph with {{placeholder}} and a [link](https://example.test).',
    'The final line contains 👩🏽‍💻 and é.',
  ].join('\n')
  const fragments = splitText(source, 32)
  assert.equal(fragments.join(''), source)
  assert.ok(fragments.every((fragment) => fragment.length <= 32))
})

test('splitText keeps emoji and combining sequences intact across fragment boundaries', () => {
  for (const grapheme of ['👩🏽‍💻', 'e\u0301']) {
    const source = 'x'.repeat(31) + grapheme + ' trailing words '.repeat(8)
    const fragments = splitText(source, 32)

    assert.equal(fragments.join(''), source)
    assert.ok(fragments.some((fragment) => fragment.includes(grapheme)), grapheme)
    assert.ok(fragments.every((fragment) => fragment.length <= 32))
  }
})

test('splitText processes long text with offset-based slices and exact reconstruction', () => {
  const source = ('A line of ordinary prose with a few words. ').repeat(600)
  const fragments = splitText(source, 48)

  assert.equal(fragments.join(''), source)
  assert.ok(fragments.length > 100)
  assert.ok(fragments.every((fragment) => fragment.length > 0 && fragment.length <= 48))
})

test('splitText keeps plain and angle-bracket email addresses inside one fragment', () => {
  for (const address of ['support@example.test', '<ops+alerts@example.test>', '运营@例子.测试', '<支持+告警@例子.测试>']) {
    const prefix = 'x'.repeat(36) + (address.startsWith('<') ? '' : ':')
    const source = prefix + address + '!'.repeat(80)
    const fragments = splitText(source, 48)
    assert.equal(fragments.join(''), source)
    assert.ok(fragments.every((fragment) => fragment.length <= 48))
    assert.ok(fragments.some((fragment) => fragment.includes(address)), address + ' must not be split')
  }
})

test('splitText rejects a limit smaller than one code point when a cut is required', () => {
  assert.throws(() => splitText('😀x', 1), RangeError)
})

test('Markdown segmentation translates prose and preserves structural spans', () => {
  const tick = String.fromCharCode(96)
  const source = [
    '# Welcome **reader**',
    '',
    '- Read ' + tick + 'const value = 1' + tick + ' and [the guide](https://example.test/docs).',
    '- Keep {{account.name}} and ${runtime.value} unchanged.',
    '',
    '```js',
    'const secret = "do not translate";',
    '```',
    'Use <kbd>Ctrl</kbd> and https://example.test/path.',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedSource = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')

  assert.match(prose, /Welcome/)
  assert.match(prose, /reader/)
  assert.match(prose, /the guide/)
  assert.match(prose, /Use/)
  for (const token of [
    'const value = 1',
    'https://example.test/docs',
    '{{account.name}}',
    '${runtime.value}',
    'const secret = "do not translate";',
    '<kbd>',
    '</kbd>',
    'https://example.test/path',
  ]) {
    assert.ok(protectedSource.includes(token), token + ' must be protected')
    assert.equal(prose.includes(token), false, token + ' must not be sent for translation')
  }
  assert.ok(protectedSource.includes('```js'))
  assert.ok(protectedSource.includes('**'))
})

test('Markdown segmentation protects email autolinks and plain email addresses', () => {
  const source = 'Contact <support@example.test> or support@example.test, and <支持+告警@例子.测试> or 运营@例子.测试.'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedSource = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  for (const address of ['<support@example.test>', 'support@example.test', '<支持+告警@例子.测试>', '运营@例子.测试']) {
    assert.ok(protectedSource.includes(address), address + ' must remain intact')
    assert.equal(prose.includes(address), false, address + ' must not be translated')
  }
  assert.match(prose, /Contact/)
  assert.match(prose, /and/)
})

test('Markdown segmentation protects an unclosed fenced block through EOF', () => {
  const source = 'Translate this.\n\n```js\nconst secret = true;'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  assert.deepEqual(segments.filter((segment) => segment.translate).map((segment) => segment.text), [
    'Translate this.\n\n',
  ])
  assert.equal(segments.filter((segment) => !segment.translate).map((segment) => segment.text).join(''), '```js\nconst secret = true;')
})

test('Markdown segmentation returns no translatable prose for a code-only document', () => {
  const source = '```json\n{"secret":"value"}\n```\n`const x = 1`'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  assert.equal(segments.some((segment) => segment.translate), false)
})


test('Markdown segmentation preserves reference-style link definitions and identifiers', () => {
  const source = [
    '[guide]: https://example.test/docs "Do not translate this title"',
    '[reference]: <https://example.test/reference> \'Reference title\'',
    '',
    'Read the [installation guide][guide], the [reference][], and [guide] again.',
    '![diagram][diagram]',
    '[diagram]: https://example.test/diagram.png "Architecture diagram"',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedSource = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')

  for (const label of ['installation guide', 'reference', 'guide again']) {
    assert.ok(prose.includes(label), label + ' should remain translatable')
  }
  for (const token of [
    '[guide]: https://example.test/docs "Do not translate this title"',
    '[reference]: <https://example.test/reference> \'Reference title\'',
    '][guide]',
    '[]',
    '![diagram][diagram]',
    '[diagram]: https://example.test/diagram.png "Architecture diagram"',
  ]) {
    assert.ok(protectedSource.includes(token), token + ' must be preserved')
    assert.equal(prose.includes(token), false, token + ' must not be sent for translation')
  }
});


test('Markdown segmentation protects multiline and unclosed HTML comments', () => {
  const source = [
    'Translate this sentence.',
    '<!-- translator note:',
    'Do not translate this hidden annotation or {{runtime.value}}.',
    '-->',
    'Translate this sentence too.',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedSource = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /Translate this sentence/)
  assert.match(prose, /Translate this sentence too/)
  assert.ok(protectedSource.includes('<!-- translator note:'))
  assert.ok(protectedSource.includes('Do not translate this hidden annotation'))
  assert.ok(protectedSource.includes('{{runtime.value}}'))
  assert.equal(prose.includes('hidden annotation'), false)

  const alternateClose = [
    'Translate before alternate comment.',
    '<!-- alternate HTML comment terminator --!>',
    'Translate after alternate comment.',
  ].join('\n')
  const alternateSegments = markdownSegments(alternateClose)
  assert.equal(alternateSegments.map((segment) => segment.text).join(''), alternateClose)
  const alternateProse = alternateSegments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  assert.match(alternateProse, /Translate after alternate comment/)
  assert.equal(alternateProse.includes('alternate HTML comment terminator'), false)

  const unclosed = 'Translate this.\n<!-- unfinished comment\nprivate annotation'
  const unclosedSegments = markdownSegments(unclosed)
  assert.equal(unclosedSegments.map((segment) => segment.text).join(''), unclosed)
  assert.deepEqual(
    unclosedSegments.filter((segment) => segment.translate).map((segment) => segment.text),
    ['Translate this.\n'],
  )
})


test('Markdown segmentation preserves reference definition titles on following lines', () => {
  for (const newline of ['\n', '\r\n']) {
    const source = [
      '[guide]: https://example.test/guide',
      '  "Do not translate this continuation title"',
      '',
      'Read the [guide].',
      'Translate this paragraph.',
    ].join(newline)
    const segments = markdownSegments(source)
    assert.equal(segments.map((segment) => segment.text).join(''), source)
    const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
    const protectedSource = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
    assert.match(prose, /Read the/)
    assert.match(prose, /Translate this paragraph/)
    assert.ok(protectedSource.includes('"Do not translate this continuation title"'))
    assert.equal(prose.includes('continuation title'), false)
   }
})


test('Markdown segmentation handles CR-only line endings', () => {
  const newline = '\r'
  const fence = String.fromCharCode(96).repeat(3)
  const source = [
    '[guide]: https://example.test/guide',
    '  "Do not translate this title"',
    '',
    'Read the [guide].',
    fence + 'js',
    'const privateValue = "do not translate";',
    fence,
    'Translate this sentence.',
  ].join(newline)
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedSource = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /Read the/)
  assert.match(prose, /Translate this sentence/)
  assert.ok(protectedSource.includes('"Do not translate this title"'))
  assert.ok(protectedSource.includes(fence + 'js' + newline + 'const privateValue = "do not translate";'))
  assert.equal(prose.includes('privateValue'), false)
})

test('Markdown segmentation protects raw HTML and code payloads through closing tags', () => {
  const source = [
    'Translate before the script.',
    '<script type="text/javascript">const secret = "do not translate";</script>',
    '<script/>const selfClosingTrap = "must stay protected";</script>',
    'Translate after the script.',
    '<style>.private { color: red }</style>',
    '<pre><code>private source code</code></pre>',
    '<textarea>private form content</textarea>',
    '<!-- <script>commented text is not HTML content</script> -->',
    'Final translatable sentence.',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  for (const token of [
    '<script type="text/javascript">const secret = "do not translate";</script>',
    '<script/>const selfClosingTrap = "must stay protected";</script>',
    '<style>.private { color: red }</style>',
    '<pre><code>private source code</code></pre>',
    '<textarea>private form content</textarea>',
    '<!-- <script>commented text is not HTML content</script> -->',
  ]) {
    assert.ok(protectedText.includes(token), token)
    assert.equal(prose.includes(token), false)
  }
  assert.match(prose, /Translate before/)
  assert.match(prose, /Translate after/)
  assert.match(prose, /Final translatable sentence/)
})

test('Markdown segmentation protects an unclosed raw script block to EOF', () => {
  const source = 'Translate first.\n<script>const privateToken = "secret";\nno closing tag'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  assert.deepEqual(
    segments.filter((segment) => segment.translate).map((segment) => segment.text),
    ['Translate first.\n'],
  )
  assert.equal(
    segments.filter((segment) => !segment.translate).map((segment) => segment.text).join(''),
    '<script>const privateToken = "secret";\nno closing tag',
  )
})

test('Markdown segmentation handles many comments without exposing their payloads', () => {
  const comments = Array.from({ length: 2500 }, (_, index) => `<!-- private annotation ${index} -->`)
  const source = ['Translate before.', ...comments, 'Translate after.'].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /Translate before/)
  assert.match(prose, /Translate after/)
  assert.equal(prose.includes('private annotation'), false)
  assert.ok(protectedText.includes('private annotation 2499'))
})


test('Markdown segmentation protects HTML tags with greater-than characters in quoted attributes', () => {
  const opening = '<span title="left > right" data-note=\'keep > intact\'>'
  const source = 'Translate before. ' + opening + 'visible content</span> Translate after.'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.ok(protectedText.includes(opening))
  assert.equal(prose.includes('right'), false)
  assert.equal(prose.includes('keep > intact'), false)
  assert.match(prose, /visible content/)
  assert.match(prose, /Translate after/)
})

test('splitText keeps quoted HTML tags intact when a fragment boundary falls inside an attribute', () => {
  const opening = '<span title="left > right" data-note=\'keep > intact\'>'
  const source = 'x'.repeat(70) + opening + 'visible</span>' + ' tail'.repeat(40)
  const fragments = splitText(source, 96)

  assert.equal(fragments.join(''), source)
  assert.ok(fragments.every((fragment) => fragment.length <= 96))
  assert.ok(fragments.some((fragment) => fragment.includes(opening)))
})


test('Markdown segmentation protects multiline inline code spans with exact delimiter lengths', () => {
  const tick = String.fromCharCode(96)
  const delimiter = tick.repeat(2)
  const codeSpan = delimiter + 'const privateValue = 1;\nsecond line with ' + tick + 'single tick inside' + delimiter
  const source = 'Translate before. Use ' + codeSpan + ' then translate after.'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.ok(protectedText.includes(codeSpan))
  assert.equal(prose.includes('privateValue'), false)
  assert.equal(prose.includes('single tick inside'), false)
  assert.match(prose, /Translate before/)
  assert.match(prose, /translate after/)
})

test('Markdown segmentation protects indented code blocks and their internal blank lines', () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    const source = [
      'Translate before.',
      '',
      '    const privateValue = "do not translate";',
      '\tconsole.log(privateValue);',
      '',
      '    # still code',
      'Translate after.',
    ].join(newline)
    const segments = markdownSegments(source)
    assert.equal(segments.map((segment) => segment.text).join(''), source)

    const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
    const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
    assert.ok(protectedText.includes('const privateValue'))
    assert.ok(protectedText.includes('console.log(privateValue)'))
    assert.ok(protectedText.includes('# still code'))
    assert.equal(prose.includes('privateValue'), false)
    assert.match(prose, /Translate before/)
    assert.match(prose, /Translate after/)
  }
})

test('splitText keeps multiline inline code spans inside one request when they fit', () => {
  const tick = String.fromCharCode(96)
  const delimiter = tick.repeat(2)
  const codeSpan = delimiter + 'const privateValue = 1;\nsecond line' + delimiter
  const source = 'prose '.repeat(12) + codeSpan + ' more prose'.repeat(20)
  const fragments = splitText(source, 100)

  assert.equal(fragments.join(''), source)
  assert.ok(fragments.every((fragment) => fragment.length <= 100))
  assert.ok(fragments.some((fragment) => fragment.includes(codeSpan)))
})

test('splitText handles thousands of protected placeholders without losing token boundaries', () => {
  const tokens = Array.from({ length: 1200 }, (_, index) => '{{token-' + index + '}}')
  const source = tokens.join(' ordinary prose ')
  const fragments = splitText(source, 64)

  assert.equal(fragments.join(''), source)
  assert.ok(fragments.length > 100)
  assert.ok(fragments.every((fragment) => fragment.length <= 64))
  for (const token of tokens) {
    assert.ok(fragments.some((fragment) => fragment.includes(token)), token)
  }
})


test('Markdown segmentation does not mistake indented paragraph continuation for a code block', () => {
  const source = [
    'This paragraph continues on the next line.',
    '    This indented continuation is still prose and must be translated.',
    'The paragraph ends here.',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /indented continuation is still prose/)
  assert.equal(protectedText.includes('indented continuation'), false)
})

test('Markdown segmentation recognizes indented code after a heading without a blank line', () => {
  const source = '# Example\n    const privateValue = true;\nTranslate after.'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /Example/)
  assert.match(prose, /Translate after/)
  assert.equal(prose.includes('privateValue'), false)
  assert.ok(protectedText.includes('const privateValue'))
})


test('splitText indexes unmatched brackets once and still protects a valid inner link', () => {
  const unmatched = '['.repeat(6000)
  const link = '[open the guide](https://example.test/path_(v1))'
  const source = unmatched + link + ' trailing prose '.repeat(40)
  const fragments = splitText(source, 512)

  assert.equal(fragments.join(''), source)
  assert.ok(fragments.some((fragment) => fragment.includes(link)))
})

test('Markdown segmentation indexes unmatched brackets without hiding an inner link', () => {
  const unmatched = '['.repeat(6000)
  const link = '[visible nested guide](https://example.test/path_(v1))'
  const source = unmatched + link + ' and following prose.'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.ok(prose.includes('visible nested guide'))
  assert.ok(protectedText.includes('](https://example.test/path_(v1))'))
})

test('Markdown bracket indexing ignores nested brackets inside exact-length inline code', () => {
  const source = 'Read [the \x60[private]\x60 guide](https://example.test/docs_(v1)) today.'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.ok(prose.includes('the'))
  assert.ok(prose.includes('guide'))
  assert.ok(protectedText.includes('\x60[private]\x60'))
  assert.ok(protectedText.includes('](https://example.test/docs_(v1))'))
})

test('Markdown reference-link scanning handles thousands of unmatched opening brackets', () => {
  const unmatched = '['.repeat(6000)
  const source = [
    '[guide]: https://example.test/guide',
    unmatched + '[open the guide][guide] and following prose.',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.ok(prose.includes('open the guide'))
  assert.ok(protectedText.includes('][guide]'))
})

test('Markdown reference-link labels remain line-bounded', () => {
  const source = [
    '[guide]: https://example.test/guide',
    '',
    'A [label with',
    'a line break][guide] remains ordinary prose.',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  assert.ok(prose.includes('[label with'))
  assert.ok(prose.includes('a line break]'))
})

test('Markdown reference links retain nested label delimiters and collapsed identifiers', () => {
  const source = [
    '[guide]: https://example.test/guide',
    '',
    'Read the [nested [installation] guide][guide] and the [guide][].',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.ok(prose.includes('nested'))
  assert.ok(prose.includes('installation'))
  assert.ok(prose.includes('guide'))
  assert.ok(protectedText.includes('[guide]'))
  assert.ok(protectedText.includes('][guide]'))
  assert.ok(protectedText.includes('[]'))
})

test('Markdown segmentation preserves balanced nested link destinations and quoted titles', () => {
  const source = [
    'Read [the guide](https://example.test/docs_(v1)/section_(a) "Guide (stable)"),',
    'then [the angle link](<https://example.test/path_(one)/path_(two)>),',
    'and [the escaped link](https://example.test/path_\\(escaped\\)).',
    '![diagram](https://example.test/image_(2).png "Image (2)")',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  for (const label of ['the guide', 'the angle link', 'the escaped link']) {
    assert.ok(prose.includes(label), label + ' should remain translatable')
  }
  for (const destination of [
    'https://example.test/docs_(v1)/section_(a) "Guide (stable)"',
    '<https://example.test/path_(one)/path_(two)>',
    'https://example.test/path_\\(escaped\\)',
    '![diagram](https://example.test/image_(2).png "Image (2)")',
  ]) {
    assert.ok(protectedText.includes(destination), destination + ' must remain intact')
    assert.equal(prose.includes(destination), false)
  }
})

test('Markdown segmentation keeps nested brackets in link labels structural', () => {
  const source = 'Read [the [nested] guide](https://example.test/path_(v1)) now.'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /the/)
  assert.match(prose, /nested/)
  assert.match(prose, /guide/)
  assert.ok(protectedText.includes('['))
  assert.ok(protectedText.includes('](https://example.test/path_(v1))'))
})

test('splitText keeps nested-parenthesis Markdown links together at fragment boundaries', () => {
  const link = '[read the guide](https://example.test/docs_(v1)/section_(a) "Guide (stable)")'
  const source = 'x'.repeat(35) + ' ' + link + ' trailing text '.repeat(20)
  const fragments = splitText(source, 100)

  assert.equal(fragments.join(''), source)
  assert.ok(fragments.every((fragment) => fragment.length <= 100))
  assert.ok(fragments.some((fragment) => fragment.includes(link)))
})


test('Markdown links keep apostrophes in unquoted URL paths distinct from link titles', () => {
  const link = "[the author's guide](https://example.test/it's_(still-a-path))"
  const source = 'Read ' + link + ' today.'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.ok(prose.includes("the author's guide"))
  assert.ok(protectedText.includes("https://example.test/it's_(still-a-path)"))
  assert.equal(prose.includes("it's_(still-a-path)"), false)
})


test('Markdown segmentation protects pipe-table separators but translates cell prose', () => {
  const tick = String.fromCharCode(96)
  const code = tick + 'left|right' + tick
  const source = [
    '| Name | Notes |',
    '| :--- | ---: |',
    '| Alice | Has ' + code + ' and [the guide](https://example.test/docs_(v1)) |',
    '| Bob | Keeps ordinary cell prose |',
    '| Carol | Uses an escaped \\| inside a cell |',
    '',
    'A normal sentence after the table.',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /Name/)
  assert.match(prose, /Alice/)
  assert.match(prose, /the guide/)
  assert.match(prose, /ordinary cell prose/)
  assert.match(prose, /normal sentence after/)
  assert.equal(prose.includes('|'), false)
  assert.ok(protectedText.includes('| :--- | ---: |'))
  assert.equal(protectedText.split('|').length - 1, 17)
  assert.ok(protectedText.includes(code))
  assert.ok(protectedText.includes('\\|'))
  assert.ok(protectedText.includes('](https://example.test/docs_(v1))'))
})

test('Markdown segmentation recognizes pipe tables inside nested blockquotes', () => {
  const tick = String.fromCharCode(96)
  const code = tick + 'left|right' + tick
  const source = [
    '> | Name | Notes |',
    '> | :--- | ---: |',
    '> | Alice | Has ' + code + ' in this cell |',
    '> | Bob | Ordinary quoted cell prose |',
    '> > | Nested | Value |',
    '> > | --- | --- |',
    '> > | deeper | cell prose |',
    '',
    'A plain sentence after both quoted tables.',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /Name/)
  assert.match(prose, /Alice/)
  assert.match(prose, /Ordinary quoted cell prose/)
  assert.match(prose, /deeper/)
  assert.match(prose, /cell prose/)
  assert.match(prose, /plain sentence after/)
  assert.equal(prose.includes('|'), false)
  assert.ok(protectedText.includes('> | :--- | ---: |'))
  assert.ok(protectedText.includes('> > | --- | --- |'))
  assert.ok(protectedText.includes(code))
})

test('Markdown segmentation scans a long contiguous table body only once', () => {
  const rows = []
  for (let index = 0; index < 600; index += 1) {
    rows.push('| row ' + index + ' | value |')
    rows.push('| --- | --- |')
  }
  const source = [
    '| Header | Value |',
    '| --- | --- |',
    ...rows,
    '',
    'Ordinary prose after the table.',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.ok(prose.includes('row 0'))
  assert.ok(prose.includes('row 599'))
  assert.ok(prose.includes('Ordinary prose after'))
  assert.ok(protectedText.includes('| --- | --- |'))
})

test('Markdown segmentation does not combine quoted headers with unquoted table delimiters', () => {
  const source = [
    '> | Heading | Value |',
    '| --- | --- |',
    '> | this is not a recognized table row |',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /Heading/)
  assert.match(prose, /this is not a recognized table row/)
  assert.match(prose, /\|/)
})

test('Markdown segmentation recognizes pipe tables nested in list items', () => {
  const source = [
    '- | Name | Notes |',
    '  | :--- | ---: |',
    '  | Alice | First list table row |',
    '  | Bob | Second list table row |',
    '',
    'A paragraph after the list.',
    '',
    '> - | Nested | Value |',
    '>   | --- | --- |',
    '>   | item | translated cell |',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /Name/)
  assert.match(prose, /First list table row/)
  assert.match(prose, /Second list table row/)
  assert.match(prose, /Nested/)
  assert.match(prose, /translated cell/)
  assert.match(prose, /paragraph after the list/)
  assert.equal(prose.includes('|'), false)
  assert.ok(protectedText.includes('- |'))
  assert.ok(protectedText.includes('> - |'))
  assert.ok(protectedText.includes('| :--- | ---: |'))
  assert.ok(protectedText.includes('>   | --- | --- |'))
})

test('Markdown segmentation does not merge table rows across different list indentation levels', () => {
  const source = [
    '- | Heading | Value |',
    '   | --- | --- |',
    '   | a sentence with | pipes |',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /Heading/)
  assert.match(prose, /a sentence with/)
  assert.match(prose, /\|/)
})

test('Markdown segmentation does not classify isolated pipe prose as a table', () => {
  const source = 'This sentence has a | separator but no alignment row.'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  assert.equal(segments.filter((segment) => segment.translate).map((segment) => segment.text).join(''), source)
})

test('Markdown segmentation keeps tables inside blockquoted fenced code opaque', () => {
  const fence = String.fromCharCode(96).repeat(3)
  const source = [
    '> > ' + fence + 'md',
    '> > | Hidden | Value |',
    '> > | --- | --- |',
    '> > | do not | translate |',
    '> > ' + fence,
    '> >',
    '> > | Visible | Value |',
    '> > | --- | --- |',
    '> > | translate | this cell |',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.equal(prose.includes('Hidden'), false)
  assert.equal(prose.includes('do not'), false)
  assert.match(prose, /Visible/)
  assert.match(prose, /translate/)
  assert.ok(protectedText.includes('> > | Hidden | Value |'))
  assert.ok(protectedText.includes('> > ' + fence))
})

test('Markdown segmentation finds nested-list fences after paragraph continuation', () => {
  const fence = String.fromCharCode(96).repeat(3)
  const source = [
    '- outer item',
    '  - inner item',
    '    A paragraph inside the nested item.',
    '    ' + fence + 'md',
    '    | Hidden | Value |',
    '    | --- | --- |',
    '    | do not | translate |',
    '    ' + fence,
    '    | Visible | Value |',
    '    | --- | --- |',
    '    | translate | this cell |',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.equal(prose.includes('Hidden'), false)
  assert.equal(prose.includes('do not'), false)
  assert.match(prose, /Visible/)
  assert.match(prose, /translate/)
  assert.ok(protectedText.includes('    | Hidden | Value |'))
  assert.ok(protectedText.includes('    ' + fence))
})

test('Markdown segmentation handles many indented fence candidates without quadratic lookback', () => {
  const candidates = Array.from({ length: 4000 }, () => '    ~~~js')
  const source = ['A paragraph continues below.', ...candidates].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
})

test('Markdown segmentation rejects nested fences after a blank-separated list outdent', () => {
  const source = [
    '- an earlier list item',
    '',
    'An outdented paragraph ends that item.',
    '    ~~~js',
    '    this is not inside the earlier list item',
    '    ~~~',
    'Following prose remains visible.',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /this is not inside the earlier list item/)
  assert.match(prose, /Following prose remains visible/)
})

test('Markdown segmentation permits nested-list fence closers at the three-column limit', () => {
  const fence = String.fromCharCode(96).repeat(3)
  const source = [
    '- outer item',
    '  - inner item',
    '       ' + fence + 'md',
    '       const hidden = true;',
    '       ' + fence,
    '    Visible prose remains outside the code block.',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /Visible prose remains/)
  assert.equal(prose.includes('hidden'), false)
  assert.ok(protectedText.includes('       const hidden = true;'))
  assert.ok(protectedText.includes('       ' + fence))
})

test('Markdown segmentation keeps nested-list fenced code opaque before recognizing a following table', () => {
  const fence = String.fromCharCode(96).repeat(3)
  const source = [
    '- outer item',
    '  - inner item',
    '    ' + fence + 'md',
    '    | Hidden | Value |',
    '    | --- | --- |',
    '    | do not | translate |',
    '    ' + fence,
    '    | Visible | Value |',
    '    | --- | --- |',
    '    | translate | this cell |',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.equal(prose.includes('Hidden'), false)
  assert.equal(prose.includes('do not'), false)
  assert.match(prose, /Visible/)
  assert.match(prose, /translate/)
  assert.ok(protectedText.includes('    | Hidden | Value |'))
  assert.ok(protectedText.includes('    ' + fence))
})

test('Markdown segmentation ignores table-like syntax inside fenced code blocks', () => {
  const fence = String.fromCharCode(96).repeat(3)
  const source = [
    fence + 'md',
    '| Name | Value |',
    '| --- | --- |',
    '| do not | translate |',
    fence,
    '',
    '| Name | Value |',
    '| --- | --- |',
    '| translate | this cell |',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.equal(protectedText.includes('| do not | translate |'), true)
  assert.equal(prose.includes('do not'), false)
  assert.match(prose, /translate/)
  assert.match(prose, /this cell/)
  assert.equal(prose.includes('|'), false)
})

test('Markdown segmentation protects every nested blockquote and quoted-list prefix', () => {
  const source = [
    '> > A nested quotation.',
    '> > - [x] A quoted task.',
    '> > 1. A numbered quoted item.',
    'Regular text stays translatable.',
  ].join('\n')
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)

  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.match(prose, /nested quotation/)
  assert.match(prose, /quoted task/)
  assert.match(prose, /numbered quoted item/)
  assert.match(protectedText, /> > /)
  assert.ok(protectedText.includes('- [x] '))
  assert.ok(protectedText.includes('1. '))
  assert.match(prose, /Regular text stays translatable/)
})


test('Markdown segmentation does not mistake a hyphenated blockquote word for a list marker', () => {
  const source = '> -not a list marker; translate the sentence.'
  const segments = markdownSegments(source)
  assert.equal(segments.map((segment) => segment.text).join(''), source)
  const prose = segments.filter((segment) => segment.translate).map((segment) => segment.text).join('')
  const protectedText = segments.filter((segment) => !segment.translate).map((segment) => segment.text).join('')
  assert.equal(protectedText, '> ')
  assert.match(prose, /-not a list marker/)
})
