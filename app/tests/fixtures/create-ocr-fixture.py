import sys
from pathlib import Path

sys.path.insert(0, str(Path("resources/review-harness/site-packages").resolve()))
from PIL import Image, ImageDraw, ImageFont

image = Image.new("RGB", (1160, 410), "white")
draw = ImageDraw.Draw(image)
font = ImageFont.truetype(str(Path(sys.argv[1]) / "msyh.ttc"), 52)
for index, row in enumerate(("证书编号：ABC123456", "投标人资质审查及文件核验",
                             "English OCR SAMPLE 2026", "有效期：2026年11月30日")):
    draw.text((42, 28 + index * 92), row, fill="black", font=font)
image.save(sys.argv[2])
