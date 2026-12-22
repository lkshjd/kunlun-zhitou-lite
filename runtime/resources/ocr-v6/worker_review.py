
"""Local PP-OCRv6 worker. Only reads image bytes from the parent process."""
import base64
import contextlib
import json
import os
import re
from pathlib import Path
from threading import local
import sys

os.environ["PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK"] = "True"
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["OMP_NUM_THREADS"] = "4"
root = Path(__file__).resolve().parent


def output(value):
    sys.stdout.write(json.dumps(value, ensure_ascii=True, separators=(",", ":")) + "\n")
    sys.stdout.flush()




class OVSession:
    def __init__(self, core, filename):
        config = {"PERFORMANCE_HINT": "LATENCY", "INFERENCE_NUM_THREADS": "4", "INFERENCE_PRECISION_HINT": "f32"}
        self.model = core.compile_model(str(filename), "CPU", config)
        self.output = self.model.output(0)
        self.requests = local()
    def get_inputs(self):
        from types import SimpleNamespace
        return [SimpleNamespace(name=self.model.input(0).get_any_name())]
    def get_outputs(self):
        from types import SimpleNamespace
        dims = self.output.get_partial_shape()
        return [SimpleNamespace(shape=[d.get_length() if d.is_static else None for d in dims])]
    def run(self, _, inputs):
        request = getattr(self.requests, "request", None)
        if request is None:
            request = self.requests.request = self.model.create_infer_request()
        return [request.infer(inputs)[self.output]]


class LocalOCR:
    def __init__(self, model_dir=None, threads=4, side_limit=2048, providers=None):
        import onnxruntime as ort
        import pyclipper
        import yaml

        self.clip = pyclipper
        options = ort.SessionOptions()
        options.intra_op_num_threads = threads
        options.inter_op_num_threads = 1
        options.log_severity_level = 3
        models = Path(model_dir) if model_dir else root / "models"
        self.side_limit = side_limit
        self.backend = "onnx"
        self.det = self.rec = None
        if providers is None and os.environ.get("KUNLUN_OCR_ENGINE") != "onnx":
            try:
                local = os.environ.get("LOCALAPPDATA")
                if not local:
                    raise RuntimeError("Local runtime directory is unavailable.")
                sys.path.insert(0, str(Path(local) / "Kunlun-ocr-openvino-2026.4.1"))
                import openvino as ov
                core = ov.Core()
                self.det = OVSession(core, models / "det" / "inference.onnx")
                self.rec = OVSession(core, models / "rec" / "inference.onnx")
                self.backend = "openvino-cpu"
            except Exception:
                self.det = self.rec = None
        if self.det is None:
            # Share CPU buffers between detection and recognition. Dynamic image
            # shapes do not need separate power-of-two arenas for each session.
            memory = ort.OrtMemoryInfo("Cpu", ort.OrtAllocatorType.ORT_ARENA_ALLOCATOR, 0, ort.OrtMemType.DEFAULT)
            if providers is None:
                ort.create_and_register_allocator(memory, ort.OrtArenaCfg({"arena_extend_strategy": 1}))
                options.add_session_config_entry("session.use_env_allocators", "1")
            options.enable_mem_pattern = False
            selected = providers or ["CPUExecutionProvider"]
            self.det = ort.InferenceSession(str(models / "det" / "inference.onnx"), options, providers=selected)
            self.rec = ort.InferenceSession(str(models / "rec" / "inference.onnx"), options, providers=selected)
            if providers and all("DmlExecutionProvider" in s.get_providers() for s in (self.det, self.rec)):
                self.backend = "directml"
        cfg = yaml.safe_load((models / "rec" / "inference.yml").read_text(encoding="utf-8"))
        self.chars = [""] + cfg["PostProcess"]["character_dict"] + [" "]
        if self.rec.get_outputs()[0].shape[-1] != len(self.chars):
            raise RuntimeError("Model vocabulary does not match its output.")
        self.det_name = self.det.get_inputs()[0].name
        self.rec_name = self.rec.get_inputs()[0].name

    def find_lines(self, image):
        h, w = image.shape[:2]
        scale = min(self.side_limit / max(w, h), max(1.0, 560 / min(w, h)))
        hh, ww = max(32, round(h * scale / 32) * 32), max(32, round(w * scale / 32) * 32)
        resized = cv2.resize(image, (ww, hh), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)
        normalized = (resized.astype(np.float32) / 255 - np.array([.485,.456,.406], np.float32)) / np.array([.229,.224,.225], np.float32)
        probs = self.det.run(None, {self.det_name: np.ascontiguousarray(normalized.transpose(2, 0, 1)[None])})[0][0, 0]
        mask = (probs > .30).astype(np.uint8)
        contours, _ = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        ph, pw = probs.shape
        available = []
        for contour in sorted(contours, key=cv2.contourArea, reverse=True)[:1000]:
            area = float(cv2.contourArea(contour))
            length = float(cv2.arcLength(contour, True))
            if area < 6 or length <= 0:
                continue
            x, y, cw, ch = cv2.boundingRect(contour)
            tile = np.zeros((ch, cw), np.uint8)
            cv2.fillPoly(tile, [contour - np.array([x, y])], 1)
            if cv2.mean(probs[y:y+ch, x:x+cw], tile)[0] < .55:
                continue
            clipper = self.clip.PyclipperOffset()
            clipper.AddPath(contour.reshape(-1, 2).tolist(), self.clip.JT_ROUND, self.clip.ET_CLOSEDPOLYGON)
            expanded = clipper.Execute(1.5 * area / length)
            if not expanded:
                continue
            box = cv2.boxPoints(cv2.minAreaRect(np.asarray(max(expanded, key=len), np.float32)))
            box[:, 0] = np.clip(box[:, 0] * w / pw, 0, w - 1)
            box[:, 1] = np.clip(box[:, 1] * h / ph, 0, h - 1)
            left, right = sorted(box, key=lambda p: p[0])[:2], sorted(box, key=lambda p: p[0])[2:]
            tl, bl = sorted(left, key=lambda p: p[1])
            tr, br = sorted(right, key=lambda p: p[1])
            width = round(max(np.linalg.norm(tr-tl), np.linalg.norm(br-bl)))
            height = round(max(np.linalg.norm(bl-tl), np.linalg.norm(br-tr)))
            if min(width,height) < 4:
                continue
            src = np.array([tl,tr,br,bl],np.float32)
            dst = np.array([[0,0],[width-1,0],[width-1,height-1],[0,height-1]],np.float32)
            crop = cv2.warpPerspective(image, cv2.getPerspectiveTransform(src,dst), (width,height), borderMode=cv2.BORDER_REPLICATE)
            if height > 1.5 * width:
                crop = cv2.rotate(crop, cv2.ROTATE_90_COUNTERCLOCKWISE)
            available.append((float(src[:,1].min()), float(src[:,0].min()), height, crop, src.round().astype(int).tolist()))
        available.sort(key=lambda r: r[0])
        # Nearby baselines sort left to right (e.g. cells in the same table row).
        lines = []
        while available:
            row = [available.pop(0)]
            top, _, line_h, _, _ = row[0]
            while available and available[0][0] - top < max(6, min(18, line_h * .42)):
                row.append(available.pop(0))
            lines.extend((r[3], r[4]) for r in sorted(row, key=lambda r:r[1]))
        return lines

    def read_lines(self, image):
        found = self.find_lines(image)
        if not found:
            return []
        crops, boxes = zip(*found)
        result = [None] * len(crops)
        order = sorted(range(len(crops)), key=lambda i:crops[i].shape[1] / crops[i].shape[0])
        for start in range(0, len(order), 6):
            ids = order[start:start+6]
            widths = [min(2400, max(8, round(48*crops[i].shape[1]/crops[i].shape[0]))) for i in ids]
            model_width = max(320, ((max(widths)+15)//16)*16)
            batch = np.zeros((len(ids),3,48,model_width),dtype=np.float32)
            for j,(i,w) in enumerate(zip(ids,widths)):
                resized=cv2.resize(crops[i],(w,48),interpolation=cv2.INTER_LINEAR)
                batch[j,:,:,:w]=resized.transpose(2,0,1)/127.5-1
            logits=self.rec.run(None,{self.rec_name:batch})[0]
            indices=logits.argmax(axis=-1)
            top=np.take_along_axis(logits, indices[...,None], axis=-1)[...,0]
            if top.min() < 0 or top.max() > 1.001 or not np.allclose(logits.sum(axis=-1),1,atol=.05):
                top=1/np.exp(logits-top[...,None]).sum(axis=-1)
            for i, seq, conf in zip(ids, indices, top):
                good=seq!=0
                good[1:] &= seq[1:] != seq[:-1]
                text="".join(self.chars[k] for k in seq[good]).strip()
                if text and good.any():
                    result[i]=[text,float(conf[good].mean()),boxes[i]]
        return [line for line in result if line]




def orientation_score(lines):
    text = re.sub(r"\s+", "", "".join(line[0] for line in lines))
    critical = len(re.findall(r"证书编号|注册编号|有效期|统一社会信用代码|合同金额|投标报价|发证日期", text))
    chinese = len(re.findall(r"[\u3400-\u9fff]", text))
    confident = sum(1 for _, score, _ in lines if score >= .85)
    return critical * 12 + min(chinese, 70) + min(confident, 25), critical, chinese


def locate_on_original(box, rotation, width, height):
    if rotation == 90:
        return [[y, height - 1 - x] for x, y in box]
    if rotation == 180:
        return [[width - 1 - x, height - 1 - y] for x, y in box]
    if rotation == 270:
        return [[width - 1 - y, x] for x, y in box]
    return box


def read_with_orientation(engine, image):
    best = engine.read_lines(image)
    best_score, fields, chinese = orientation_score(best)
    angle = 0
    if not fields and chinese < 18:
        rotations = [(180, cv2.ROTATE_180), (90, cv2.ROTATE_90_CLOCKWISE), (270, cv2.ROTATE_90_COUNTERCLOCKWISE)]
        if image.shape[0] > image.shape[1]:
            rotations = rotations[1:] + rotations[:1]
        for rotation, mode in rotations:
            lines = engine.read_lines(cv2.rotate(image, mode))
            score, count, han = orientation_score(lines)
            if score > best_score + 6:
                best, best_score, angle = lines, score, rotation
                if count >= 2 and han >= 18:
                    break
    height, width = image.shape[:2]
    return angle, [[text, score, locate_on_original(box, angle, width, height)] for text, score, box in best]

def main():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Lock
    with contextlib.redirect_stdout(sys.stderr):
        global cv2, np
        import cv2
        import numpy as np
        cv2.setNumThreads(1)
        engine = LocalOCR()
    workers = 2 if os.environ.get("KUNLUN_OCR_REVIEW_JOBS") == "2" else 1
    published = Lock()
    output({"ready": True, "workers": workers, "backend": engine.backend, "version": "ppocr-v6-review-2"})

    def process(line):
        ident = None
        try:
            item = json.loads(line)
            ident = item["id"]
            encoded = item["image"]
            if not isinstance(encoded, str) or len(encoded) > 32 * 1024 * 1024:
                raise ValueError("Image body is too large.")
            raw = base64.b64decode(encoded, validate=True)
            image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
            if image is None or image.size > 60_000_000:
                raise ValueError("Unsupported image or image too large.")
            angle, lines = read_with_orientation(engine, image)
            result = {"id": ident, "lines": lines, "orientation": angle}
        except Exception as exc:
            print(type(exc).__name__ + ': ' + str(exc), file=sys.stderr)
            result = {"id": ident, "error": type(exc).__name__}
        with published:
            output(result)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        for line in sys.stdin:
            pool.submit(process, line)



if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(type(exc).__name__ + ": " + str(exc), file=sys.stderr)
        raise SystemExit(1)
