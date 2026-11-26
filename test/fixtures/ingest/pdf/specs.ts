// PDF golden fixtures (F4), built with test/helpers/make-pdf.ts. Each spec's
// expected markdown is `<name>.md` next to this file; `npm run test:golden`
// rewrites them.
import { after, flow, type PdfSpec, type TextRun } from '../../../helpers/make-pdf'

const S = {
  intro:
    'Sources are converted once and committed to the wiki, so that the agent can cite them by page. This paragraph is long enough to wrap across several lines of the left column and to show that lines are joined back into one paragraph.',
  intro2:
    'A second paragraph starts with an indent. It explains that the conver-| sion keeps reading order across columns and drops running headers, so the text reads as one flow from the first column into the second without any break between them at all.',
  method:
    'The method reads every page with pdf.js in a worker thread. Text items are grouped into lines, lines into columns, and columns into paragraphs that the agent can read and quote without the layout getting in the way of the',
  methodRest:
    'meaning. This sentence started at the bottom of the left column and ends at the top of the right one.',
  data: 'The data are twenty documents chosen across the four personas. Each one was converted, read by hand, and marked good or bad.',
  results:
    'Results show that most documents convert well. Tables and equations are the weak spots, and the page markers let the reader check them against the original quickly.',
  page2a: 'This paragraph runs from the end of the first page right onto the second page and only ends',
  page2b: 'here, on page two, after the page break. The marker for page two comes before the whole paragraph.',
  discussion: 'We discuss the limits of the heuristics and when a model-based cleanup would pay off for the owner of the wiki.',
}

function twoColumnPaper(): PdfSpec {
  const header = (n: number): TextRun[] => [
    { text: 'Fixture Journal of Tests, Vol. 3', x: 54, y: 760, size: 8 },
    { text: String(n), x: 300, y: 30, size: 8 },
  ]
  const L = { x: 54, width: 243 }
  const R = { x: 315, width: 243 }
  const p1: TextRun[] = [
    ...header(1),
    { text: 'Reading PDFs Into a Wiki', x: 150, y: 700, size: 18 },
    { text: 'Ada Example and Grace Fixture', x: 210, y: 676, size: 11 },
    { text: 'Abstract', x: 54, y: 640, size: 12, bold: true },
  ]
  let runs = flow(
    'We describe how a personal wiki turns PDF sources into clean markdown with page markers. The abstract spans the full width of the page above the two columns.',
    { x: 54, y: 622, width: 504 },
  )
  p1.push(...runs)
  let y = after(runs, 14)
  p1.push({ text: '1 Introduction', x: L.x, y, size: 12, bold: true })
  runs = flow(S.intro, { ...L, y: y - 18 })
  p1.push(...runs)
  runs = flow(S.intro2, { ...L, y: after(runs), indent: 12 })
  p1.push(...runs)
  y = after(runs, 10)
  p1.push({ text: '2 Method', x: L.x, y, size: 12, bold: true })
  runs = flow(S.method, { ...L, y: y - 18 })
  p1.push(...runs)
  p1.push({ text: '1 Footnotes like this one sit at the bottom of the page.', x: L.x, y: 70, size: 8 })
  // Right column.
  runs = flow(S.methodRest, { ...R, y: 600 })
  p1.push(...runs)
  y = after(runs, 10)
  p1.push({ text: '2.1 Data', x: R.x, y, size: 11, bold: true })
  runs = flow(S.data, { ...R, y: y - 16 })
  p1.push(...runs)
  y = after(runs, 10)
  p1.push({ text: 'Figure 1: Pages per document in the test set.', x: R.x, y, size: 9 })
  y -= 24
  p1.push({ text: '3 Results', x: R.x, y, size: 12, bold: true })
  runs = flow(S.results, { ...R, y: y - 18 })
  p1.push(...runs)
  runs = flow(S.page2a, { ...R, y: after(runs), indent: 12 })
  p1.push(...runs)

  const p2: TextRun[] = [...header(2)]
  runs = flow(S.page2b, { ...L, y: 720 })
  p2.push(...runs)
  y = after(runs, 10)
  p2.push({ text: '4 Discussion', x: L.x, y, size: 12, bold: true })
  runs = flow(S.discussion, { ...L, y: y - 18 })
  p2.push(...runs)
  runs = flow(S.data, { ...R, y: 720 })
  p2.push(...runs)
  return { pages: [p1, p2], info: { Author: 'Ada Example', CreationDate: 'D:20260312090000Z', Producer: 'make-pdf' }, lang: 'en-US' }
}

function reportWithOutline(): PdfSpec {
  const p1: TextRun[] = [{ text: 'Quarterly Market Brief', x: 72, y: 720, size: 20 }]
  let runs = flow('This report summarises the market for personal knowledge tools in the third quarter. It is set in one column.', {
    x: 72,
    y: 690,
    width: 468,
    size: 11,
  })
  p1.push(...runs)
  let y = after(runs, 12)
  p1.push({ text: 'Overview of the', x: 72, y, size: 14, bold: true }, { text: 'market', x: 72, y: y - 17, size: 14, bold: true })
  const overviewY = y
  runs = flow('Three things changed this quarter. Each is listed below.', { x: 72, y: y - 40, width: 468, size: 11 })
  p1.push(...runs)
  y = after(runs, 4)
  for (const item of ['Prices fell for hosted tools.', 'Two new open-source vaults launched and', 'Mobile apps became the norm.']) {
    p1.push({ text: '•', x: 80, y, size: 11 }, { text: item, x: 92, y, size: 11 })
    y -= 13.2
    if (item.endsWith('and')) {
      p1.push({ text: 'gained users fast.', x: 92, y, size: 11 })
      y -= 13.2
    }
  }
  y -= 10
  p1.push({ text: 'Pricing', x: 72, y, size: 12, bold: true })
  const pricingY = y
  runs = flow('Steps to compare prices:', { x: 72, y: y - 20, width: 468, size: 11 })
  p1.push(...runs)
  y = after(runs, 4)
  for (const [i, item] of ['List the plans of each vendor.', 'Normalise to a monthly price.', 'Compare per user.'].entries()) {
    p1.push({ text: `${i + 1}. ${item}`, x: 80, y, size: 11 })
    y -= 13.2
  }
  const p2: TextRun[] = []
  runs = flow(
    'Competitors are grouped by how they store notes: as files, in a database, or in the cloud. File-based tools win on openness and longevity, database tools on speed and structure, and cloud tools on sharing. Most buyers we spoke to care about export first and price second, which favours the file-based group over the next year.',
    {
    x: 72,
      y: 690,
      width: 468,
      size: 11,
    },
  )
  p2.push({ text: 'Competitors', x: 72, y: 720, size: 14, bold: true }, ...runs)
  return {
    pages: [p1, p2],
    info: { Title: 'Microsoft Word - brief_q3_final.docx', Author: 'Market Team' },
    outline: [
      { title: 'Overview of the market', page: 1, y: overviewY + 14, children: [{ title: 'Pricing', page: 1, y: pricingY + 12 }] },
      { title: 'Competitors', page: 2, y: 734 },
      { title: 'Appendix', page: 2, y: 300 },
    ],
  }
}

function slides(): PdfSpec {
  const slide = (title: string, bullets: string[]): TextRun[] => [
    { text: title, x: 60, y: 520, size: 28, bold: true },
    ...bullets.flatMap((b, i) => [
      { text: '•', x: 70, y: 460 - i * 36, size: 18 },
      { text: b, x: 92, y: 460 - i * 36, size: 18 },
    ]),
    { text: 'Company Confidential', x: 60, y: 30, size: 9 },
  ]
  return {
    width: 792,
    height: 612,
    pages: [
      slide('Why a wiki', ['Sources pile up faster than we read them', 'Chat over files forgets', 'A wiki compounds']),
      slide('How it works', ['Add a source', 'The agent writes pages', 'You review the diff']),
      slide('What comes next', ['PDF upload', 'Pasted text', 'The agent run']),
    ],
    info: { Title: 'Slide 1' },
  }
}

export const PDF_FIXTURES: Record<string, { filename: string; spec: () => PdfSpec }> = {
  'two-column-paper': { filename: 'reading-pdfs.pdf', spec: twoColumnPaper },
  'report-outline': { filename: 'brief_q3_final.pdf', spec: reportWithOutline },
  slides: { filename: 'why-a-wiki_deck.pdf', spec: slides },
}
