<!-- title: Reading PDFs Into a Wiki | author: Ada Example | published: 2026-03-12 | words: 338 -->

[Page 1](#page-1)

Ada Example and Grace Fixture

## Abstract

We describe how a personal wiki turns PDF sources into clean markdown with page markers. The abstract spans the full width of the page above the two columns.

## 1 Introduction

Sources are converted once and committed to the wiki, so that the agent can cite them by page. This paragraph is long enough to wrap across several lines of the left column and to show that lines are joined back into one paragraph.

A second paragraph starts with an indent. It explains that the conversion keeps reading order across columns and drops running headers, so the text reads as one flow from the first column into the second without any break between them at all.

## 2 Method

The method reads every page with pdf.js in a worker thread. Text items are grouped into lines, lines into columns, and columns into paragraphs that the agent can read and quote without the layout getting in the way of the meaning. This sentence started at the bottom of the left column and ends at the top of the right one.

### 2.1 Data

The data are twenty documents chosen across the four personas. Each one was converted, read by hand, and marked good or bad.

*Figure 1: Pages per document in the test set.*

## 3 Results

Results show that most documents convert well. Tables and equations are the weak spots, and the page markers let the reader check them against the original quickly.

[Page 2](#page-2)

This paragraph runs from the end of the first page right onto the second page and only ends here, on page two, after the page break. The marker for page two comes before the whole paragraph.

1 Footnotes like this one sit at the bottom of the page.

## 4 Discussion

We discuss the limits of the heuristics and when a model-based cleanup would pay off for the owner of the wiki.

The data are twenty documents chosen across the four personas. Each one was converted, read by hand, and marked good or bad.
