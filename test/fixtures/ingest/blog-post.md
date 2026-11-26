<!-- {"title":"How Transformers Pay Attention","canonicalUrl":"https://example.com/blog/how-transformers-pay-attention","siteName":"Example Blog","byline":"Jane Doe","published":"2026-10-02","lang":"en"} words=321 images=["https://example.com/img/attention-diagram.png","https://example.com/img/logo.svg"] -->

By Jane Doe · October 2, 2026

The transformer replaced recurrence with *attention*, a mechanism that lets every token look at every other token in a sequence at once. That single change made training parallel across a whole sequence, and it is the main reason models grew from millions to billions of parameters in a few years. This post walks through the idea from the ground up, with a small worked example and the numbers from the original paper.

If you only remember one thing, remember that attention is a weighted average. Each token asks a question (its **query**), every token offers an answer key, and the weights come from how well the question matches each key. See [the formula below](#scaled-dot-product-attention) or jump to [the results](#results). There is also a [follow-up post on positional encoding](https://example.com/blog/positional-encoding) and a broken tracking link.

## Scaled dot-product attention

Queries, keys and values are all linear projections of the same input. The score between a query and a key is their dot product, divided by the square root of the key dimension so that large dimensions don't push the softmax into regions with tiny gradients. The output is the softmax-weighted sum of the values. In code it is only a few lines, which is part of why it spread so quickly through the field.

![Diagram of scaled dot-product attention](assets/0000000000000000000000000000000000000000000000000000000000000000.png)

Figure 1: queries, keys and values.

A logo we don't keep: [Example Blog logo (not saved)](https://example.com/img/logo.svg)

## Multi-head attention

Instead of one attention function, the model runs several in parallel, each with its own projections, and concatenates the results. Different heads learn to track different relationships: one may follow syntax, another may follow coreference. The base model uses 8 heads with 64 dimensions each, so the total cost is similar to a single head with full dimension.

## Results

| Model | EN-DE BLEU | Training cost (FLOPs) |
| --- | --- | --- |
| Transformer (base) | 27.3 | 3.3 × 10^18^ |
| Transformer (big) | 28.4 | 2.3 × 10^19^ |

The numbers above come from the WMT 2014 English-to-German task. Watch out for text like \<script\> in prose: it must stay text.
