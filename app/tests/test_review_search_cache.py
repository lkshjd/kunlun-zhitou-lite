import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock

import numpy as np


source = Path(__file__).resolve().parents[1] / "resources" / "review-search" / "embed.py"
spec = importlib.util.spec_from_file_location("review_search_embed", source)
embed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(embed)


class ReviewSearchCacheTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(directory)
        self.cache = self.root / "cache"
        (self.root / "vocab.txt").write_text("test vocabulary", encoding="utf-8")
        (self.root / "encoder.onnx").write_bytes(b"test encoder")
        self.vectors = np.array([[1, 2], [3, 4]], dtype=np.float32)
        self.encoder = Mock(dimension=2)
        self.encoder.vectors.return_value = self.vectors
        self.chunks = ["人员资格", "项目业绩"]

    def lookup(self, encoder=None, chunks=None):
        return embed.get_document_vectors(
            self.encoder if encoder is None else encoder,
            self.chunks if chunks is None else chunks,
            self.root,
            self.cache,
        )

    def test_reopened_cache_skips_encoding(self):
        np.testing.assert_array_equal(self.lookup(), self.vectors)
        new_encoder = Mock(dimension=2)
        np.testing.assert_array_equal(self.lookup(new_encoder), self.vectors)
        self.encoder.vectors.assert_called_once_with(self.chunks)
        new_encoder.vectors.assert_not_called()

    def test_changed_source_order_or_model_reencodes(self):
        self.lookup()
        self.lookup(chunks=self.chunks[::-1])
        (self.root / "encoder.onnx").write_bytes(b"updated encoder")
        self.lookup()
        self.assertEqual(self.encoder.vectors.call_count, 3)

    def test_truncated_cache_is_rebuilt(self):
        self.lookup()
        entry, = self.cache.glob("*.npy")
        entry.write_bytes(b"partial output")
        np.testing.assert_array_equal(self.lookup(), self.vectors)
        self.assertEqual(self.encoder.vectors.call_count, 2)
        self.lookup()
        self.assertEqual(self.encoder.vectors.call_count, 2)

    def test_unwritable_cache_keeps_search_available(self):
        self.cache.write_bytes(b"file at directory path")
        np.testing.assert_array_equal(self.lookup(), self.vectors)
        self.encoder.vectors.assert_called_once_with(self.chunks)


if __name__ == "__main__":
    unittest.main()
