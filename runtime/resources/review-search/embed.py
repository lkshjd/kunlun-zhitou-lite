"""Rank review pages with the bundled Chinese sentence encoder."""

import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unicodedata

import numpy as np
import onnxruntime as ort


QUERY_PREFIX = "为这个句子生成表示以用于检索相关文章："
LIMIT = 384
CACHE_LIMIT = 128 * 1024 * 1024


def chinese(char):
    code = ord(char)
    return (0x3400 <= code <= 0x4DBF or 0x4E00 <= code <= 0x9FFF
            or 0x20000 <= code <= 0x2CEAF or 0xF900 <= code <= 0xFAFF
            or 0x2F800 <= code <= 0x2FA1F)


def words(text):
    buffer = []
    for char in text:
        kind = unicodedata.category(char)
        if char.isspace() or kind in ("Cc", "Cf"):
            if char.isspace() and buffer:
                yield "".join(buffer)
                buffer.clear()
        elif chinese(char) or kind.startswith("P") or 33 <= ord(char) <= 47 or 58 <= ord(char) <= 64 or 91 <= ord(char) <= 96 or 123 <= ord(char) <= 126:
            if buffer:
                yield "".join(buffer)
                buffer.clear()
            yield char
        else:
            buffer.append(char)
    if buffer:
        yield "".join(buffer)


class Encoder:
    def __init__(self, root):
        vocab = (root / "vocab.txt").read_text(encoding="utf-8").splitlines()
        self.ids = {word: index for index, word in enumerate(vocab)}
        options = ort.SessionOptions()
        options.intra_op_num_threads = min(5, max(1, (os.cpu_count() or 4) // 2))
        options.inter_op_num_threads = 1
        options.log_severity_level = 3
        self.session = ort.InferenceSession(str(root / "encoder.onnx"), sess_options=options,
                                            providers=["CPUExecutionProvider"])
        self.dimension = self.session.get_outputs()[0].shape[1]

    def encode(self, text):
        ids = [self.ids["[CLS]"]]
        unknown = self.ids["[UNK]"]
        for word in words(text.lower()):
            word = "".join(c for c in unicodedata.normalize("NFD", word) if unicodedata.category(c) != "Mn")
            if not word:
                continue
            if word in self.ids:
                ids.append(self.ids[word])
            else:
                pieces = []
                start = 0
                while start < len(word) <= 100:
                    for end in range(len(word), start, -1):
                        token = ("" if start == 0 else "##") + word[start:end]
                        if token in self.ids:
                            pieces.append(self.ids[token])
                            start = end
                            break
                    else:
                        break
                ids.extend(pieces if start == len(word) else [unknown])
            if len(ids) >= LIMIT - 1:
                break
        return ids[:LIMIT - 1] + [self.ids["[SEP]"]]

    def vectors(self, texts):
        tokens = [self.encode(text) for text in texts]
        order = sorted(range(len(tokens)), key=lambda i: len(tokens[i]))
        output = None
        for start in range(0, len(order), 24):
            batch = order[start:start + 24]
            width = max(len(tokens[i]) for i in batch)
            ids = np.zeros((len(batch), width), dtype=np.int64)
            attention = np.zeros_like(ids)
            for row, i in enumerate(batch):
                size = len(tokens[i])
                ids[row, :size] = tokens[i]
                attention[row, :size] = 1
            vectors, = self.session.run(None, dict(ids=ids, attention=attention, types=np.zeros_like(ids)))
            if output is None:
                output = np.empty((len(tokens), vectors.shape[1]), dtype=vectors.dtype)
            output[batch] = vectors
        return output


def passages(text):
    text = " ".join(text.split())
    return [text[start:start + 440] for start in range(0, max(1, len(text) - 65), 370)]


def document_cache_key(root, chunks):
    digest = hashlib.sha256()
    digest.update(f"{ort.__version__}:{unicodedata.unidata_version}".encode("ascii"))
    for component in (Path(__file__), root / "vocab.txt", root / "encoder.onnx"):
        with component.open("rb") as stream:
            digest.update(hashlib.file_digest(stream, "sha256").digest())
    # The dynamically quantized encoder depends on the exact batch of passages.
    for chunk in chunks:
        encoded = chunk.encode("utf-8", errors="surrogatepass")
        digest.update(len(encoded).to_bytes(4, "little"))
        digest.update(encoded)
    return digest.hexdigest()


def read_document_vectors(cache_file, shape):
    try:
        # Load only a numeric NPY matrix with the expected shape. An interrupted
        # or damaged cache can always be replaced by inference.
        expected_bytes = shape[0] * shape[1] * np.dtype("float32").itemsize
        if not expected_bytes <= cache_file.stat().st_size <= expected_bytes + 1024:
            return None
        with cache_file.open("rb") as stream:
            vectors = np.lib.format.read_array(stream, allow_pickle=False)
        if vectors.shape == shape and vectors.dtype == np.float32 and np.isfinite(vectors).all():
            try:
                os.utime(cache_file, None)
            except OSError:
                pass
            return vectors
    except (OSError, ValueError, EOFError):
        pass
    return None


def trim_document_cache(cache_directory):
    files = []
    now = time.time()
    for entry in cache_directory.iterdir():
        try:
            if entry.suffix == ".npy":
                stat = entry.stat()
                files.append((stat.st_mtime_ns, stat.st_size, entry))
            elif entry.suffix == ".partial" and now - entry.stat().st_mtime > 900:
                entry.unlink()
        except OSError:
            continue
    total = sum(size for _, size, _ in files)
    for _, size, entry in sorted(files):
        if total <= CACHE_LIMIT:
            break
        try:
            entry.unlink(missing_ok=True)
            total -= size
        except OSError:
            pass


def get_document_vectors(encoder, chunks, root, cache_directory):
    if not cache_directory:
        return encoder.vectors(chunks)
    directory = Path(cache_directory)
    try:
        cache_file = directory / (document_cache_key(root, chunks) + ".npy")
    except OSError:
        return encoder.vectors(chunks)
    cached = read_document_vectors(cache_file, (len(chunks), encoder.dimension))
    if cached is not None:
        return cached

    vectors = encoder.vectors(chunks)
    temporary = None
    try:
        directory.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=directory, suffix=".partial", delete=False) as stream:
            temporary = Path(stream.name)
            np.save(stream, vectors, allow_pickle=False)
        os.replace(temporary, cache_file)
        temporary = None
        trim_document_cache(directory)
    except OSError:
        # Disk availability must not make search fail.
        pass
    finally:
        if temporary is not None:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
    return vectors


def main():
    request = json.load(sys.stdin)
    pages = request["pages"]
    queries = request["queries"]
    if not pages or not queries:
        print("[]")
        return
    chunks = []
    page_ids = []
    for index, text in enumerate(pages):
        for passage in passages(text):
            if passage:
                chunks.append(passage)
                page_ids.append(index)
    if not chunks:
        print(json.dumps([[] for _ in queries]))
        return
    root = Path(__file__).resolve().parent
    encoder = Encoder(root)
    pages_index = np.asarray(page_ids)
    documents = get_document_vectors(encoder, chunks, root, request.get("cacheDirectory"))
    query_vectors = encoder.vectors([QUERY_PREFIX + query for query in queries])
    rankings = []
    for query_vector in query_vectors:
        scores = np.full(len(pages), -np.inf, dtype=np.float32)
        np.maximum.at(scores, pages_index, documents @ query_vector)
        ranked = np.argsort(-scores, kind="stable")[:32]
        rankings.append([int(index) for index in ranked if np.isfinite(scores[index])])
    print(json.dumps(rankings, separators=(",", ":")))


if __name__ == "__main__":
    sys.stdin.reconfigure(encoding="utf-8")
    main()
