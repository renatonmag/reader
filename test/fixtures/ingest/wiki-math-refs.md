<!-- {"title":"Attention (machine learning)","canonicalUrl":"https://example.com/wiki-math-refs","siteName":"Wikipedia","lang":"en"} words=232 images=[] -->

In machine learning, **attention** is a method that determines the importance of each component in a sequence relative to the other components in that sequence.\[1\] In natural language processing, importance is represented by weights assigned to each word in a sentence, and the weights are computed from learned projections of the token embeddings. More generally, attention encodes vectors called token embeddings across a fixed-width sequence that can range from tens to millions of tokens in size.

## Dot-product attention

A key aspect can be written as $\sum _{i}\langle q_{i},k_{i}\rangle v_{i}$ where the angled brackets denote a dot product. This shows that it involves a multiplicative operation, which had been studied under several names in the neural network literature long before transformers.\[2\]

$$
{\text{Attention}}(Q,K,V)={\text{softmax}}\left({\frac {QK^{T}}{\sqrt {d_{k}}}}\right)V
$$

Current Wikipedia markup keeps the source in a data attribute: $V\in\mathbb{R}^{n\times d_V}$ for values, and blocks look like

$$
\operatorname{softmax}(x)_i
$$

Here the softmax is applied to every row independently, and the scaling factor keeps the dot products from growing too large when the key dimension is high. Water is H~2~O and the cost grows as n^2^ in the sequence length, which is why long-context variants change the attention pattern.

## References

1.  Niu, Zhaoyang; Zhong, Guoqiang; Yu, Hui (2021). "A review on the attention mechanism of deep learning". *Neurocomputing*. 452: 48–62.
2.  Soydaner, Derya (2022). "Attention mechanism in neural networks: where it comes and where it goes". *Neural Computing and Applications*. 34 (16): 13371–13385.
