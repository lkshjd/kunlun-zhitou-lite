"""Generate a long DOCX with a merged table and images in relationship-independent order."""
from io import BytesIO
from pathlib import Path
import os
import sys
from zipfile import ZipFile
sys.path.insert(0, os.environ['KUNLUN_PDF_PACKAGES'])
from PIL import Image

root = Path(sys.argv[1])
w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
a = 'http://schemas.openxmlformats.org/drawingml/2006/main'
image = lambda rid: f'<w:r><w:drawing><a:blip r:embed="{rid}"/></w:drawing></w:r>'
body = f'''
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>技术规范</w:t></w:r></w:p>
<w:p><w:r><w:t>正文前</w:t></w:r>{image("second")}</w:p>
<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>合并列</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>左|值</w:t></w:r></w:p><w:p><w:r><w:t>下一段</w:t></w:r></w:p></w:tc>
<w:tc><w:p><w:r><w:t>右侧</w:t></w:r>{image("first")}</w:p></w:tc></w:tr></w:tbl>
<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>证书附件</w:t></w:r></w:p>
''' + ''.join(f'<w:p><w:r><w:br w:type="page"/><w:t>第 {i} 张原稿的可检索正文</w:t></w:r></w:p>'
              for i in range(1, 1501))
rels = '''<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="first" Target="media/red.png"/>
<Relationship Id="second" Target="media/blue.png"/>
</Relationships>'''
with ZipFile(root / 'sample.docx', 'w') as archive:
    archive.writestr('word/document.xml', f'<w:document xmlns:w="{w}" xmlns:r="{r}" xmlns:a="{a}"><w:body>{body}</w:body></w:document>')
    archive.writestr('word/_rels/document.xml.rels', rels)
    for color in ('red', 'blue'):
        data = BytesIO()
        Image.new('RGB', (96, 72), color).save(data, 'PNG')
        archive.writestr(f'word/media/{color}.png', data.getvalue())
