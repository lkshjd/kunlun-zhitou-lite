"""Run the installed review-search implementation with a reusable encoder."""

import importlib.util
import json
from pathlib import Path
import sys


def load_embedding_module(root):
    spec = importlib.util.spec_from_file_location("kunlun_review_embed", root / "embed.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def rank_pages(request, root, embed, get_encoder):
    pages, queries = request["pages"], request["queries"]
    if not pages or not queries:
        return []
    chunks, page_ids = [], []
    for index, text in enumerate(pages):
        for passage in embed.passages(text):
            if passage:
                chunks.append(passage)
                page_ids.append(index)
    if not chunks:
        return [[] for _ in queries]

    np = embed.np
    encoder = get_encoder()
    pages_index = np.asarray(page_ids)
    documents = embed.get_document_vectors(encoder, chunks, root, request.get("cacheDirectory"))
    query_vectors = encoder.vectors([embed.QUERY_PREFIX + query for query in queries])
    rankings = []
    for query_vector in query_vectors:
        scores = np.full(len(pages), -np.inf, dtype=np.float32)
        np.maximum.at(scores, pages_index, documents @ query_vector)
        ranked = np.argsort(-scores, kind="stable")[:32]
        rankings.append([int(index) for index in ranked if np.isfinite(scores[index])])
    return rankings


def main():
    root = Path(sys.argv[1]).resolve()
    embed = load_embedding_module(root)
    encoder = None
    model_stamp = None

    def get_encoder():
        nonlocal encoder, model_stamp
        info = [(root / name).stat() for name in ("encoder.onnx", "vocab.txt")]
        stamp = tuple((item.st_size, item.st_mtime_ns, item.st_ctime_ns) for item in info)
        if encoder is None or stamp != model_stamp:
            encoder = embed.Encoder(root)
            model_stamp = stamp
        return encoder

    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        try:
            result = rank_pages(json.loads(line), root, embed, get_encoder)
            print(json.dumps({"rankings": result}, separators=(",", ":")), flush=True)
        except Exception:
            print('{"error":true}', flush=True)


if __name__ == "__main__":
    main()
