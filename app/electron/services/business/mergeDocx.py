"""Merge independent Word volumes in memory using python-docx and docxcompose."""
from copy import deepcopy
from io import BytesIO

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.style import WD_STYLE_TYPE
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml.ns import qn
from docxcompose.composer import Composer
from docxcompose.utils import xpath


class _VolumeComposer(Composer):
    # Volumes split from one document use the same list instances (including
    # chapter numbers). Only reuse IDs if both original dictionaries match.
    def __init__(self, master, *, preserve_paragraph_defaults=False):
        super().__init__(master, preserve_styles=True)
        self.restart_numbering = False
        self.master_styles = master.styles.element.xml
        self.master_lists = self._lists(master)
        self.preserve_paragraph_defaults = preserve_paragraph_defaults

    def retain_formatting_from_default_styles(self, doc):
        # Mixed documents pin defaults as paragraph styles before appending.
        if not self.preserve_paragraph_defaults:
            super().retain_formatting_from_default_styles(doc)

    @staticmethod
    def _lists(doc):
        try:
            return doc.part.part_related_by(RT.NUMBERING).blob
        except KeyError:
            return None

    def add_numberings(self, doc, element):
        if not self.shared_lists:
            super().add_numberings(doc, element)

    def add_styles(self, doc, element):
        # In 2.2 preserve_styles rewrites every style reference in a block at
        # once. A table can contain many paragraph, run and table styles.
        refs = xpath(element, './/w:tblStyle|.//w:pStyle|.//w:rStyle')
        if self.preserve_styles and len({ref.val for ref in refs}) > 1:
            for ref in refs:
                super().add_styles(doc, ref.getparent())
        else:
            super().add_styles(doc, element)

    def _copy_story(self, doc, source, target):
        target.is_linked_to_previous = False
        story = target.part.element
        story.clear()
        story.extend(deepcopy(child) for child in source.part.element)
        self.add_styles(doc, story)
        self.add_numberings(doc, story)
        # Header/footer relationship IDs are scoped to their own parts, not
        # document.xml. Let the destination package allocate and dedupe media.
        mapped = {}
        for node in story.iter():
            for attr in (qn('r:id'), qn('r:embed'), qn('r:link')):
                rid = node.get(attr)
                if not rid:
                    continue
                if rid not in mapped:
                    rel = source.part.rels[rid]
                    if rel.reltype == RT.IMAGE and not rel.is_external:
                        mapped[rid], _ = target.part.get_or_add_image(BytesIO(rel.target_part.blob))
                    else:
                        mapped[rid] = self.add_relationship(source.part, target.part, rel).rId
                node.set(attr, mapped[rid])

    def append_volume(self, doc):
        self.preserve_styles = doc.styles.element.xml != self.master_styles
        self.shared_lists = not self.preserve_styles and self._lists(doc) == self.master_lists
        start = len(self.doc.sections)
        self.doc.add_section(WD_SECTION.NEW_PAGE)
        self.append(doc, remove_property_fields=False)

        # Composer intentionally drops the incoming terminal section and all
        # header/footer references. Restore its page geometry and independent
        # stories through python-docx rather than inheriting the master template.
        terminal = doc.sections[-1]._sectPr.clone()
        self.remove_header_and_footer_references(doc, terminal)
        body = self.doc.element.body
        body.replace(body.sectPr, terminal)
        sections = self.doc.sections[start:]
        start_type = doc.sections[0].start_type
        sections[0].start_type = start_type if start_type in (WD_SECTION.ODD_PAGE, WD_SECTION.EVEN_PAGE) else WD_SECTION.NEW_PAGE
        if doc.settings.odd_and_even_pages_header_footer:
            self.doc.settings.odd_and_even_pages_header_footer = True
        for index, (source, target) in enumerate(zip(doc.sections, sections, strict=True)):
            for name in ('header', 'footer', 'first_page_header', 'first_page_footer',
                         'even_page_header', 'even_page_footer'):
                original = getattr(source, name)
                destination = getattr(target, name)
                if not original.is_linked_to_previous:
                    self._copy_story(doc, original, destination)
                elif index == 0 and any(not getattr(s, name).is_linked_to_previous for s in self.doc.sections[:start]):
                    destination.is_linked_to_previous = False


def _pin_paragraph_style(doc, style):
    # Unstyled paragraphs would otherwise inherit the first segment's Normal style.
    stories = [doc.part.element, *(rel.target_part.element for rel in doc.part.rels.values()
                                   if not rel.is_external and rel.reltype in (RT.HEADER, RT.FOOTER))]
    for story in stories:
        for paragraph in story.xpath('.//w:p'):
            properties = paragraph.get_or_add_pPr()
            if properties.pStyle is None or doc.styles.element.get_by_id(properties.pStyle.val) is None:
                properties.get_or_add_pStyle().val = style.style_id


def _volume(buffer):
    doc = Document(BytesIO(buffer) if isinstance(buffer, bytes) else buffer)
    # A split template can finish with a section-break paragraph followed by
    # an empty terminal section. Keep its geometry without printing a blank page.
    if len(doc.sections) > 1 and not any(doc.sections[-1].iter_inner_content()):
        doc.sections[-1].start_type = WD_SECTION.CONTINUOUS
    return doc


def compose_volumes(volumes, *, preserve_paragraph_defaults=False):
    volumes = iter(volumes)
    first = next(volumes, None)
    if first is None:
        raise ValueError('请至少选择一份 DOCX 分册。')
    master = _volume(first)
    default = master.styles.default(WD_STYLE_TYPE.PARAGRAPH)
    composer = _VolumeComposer(master, preserve_paragraph_defaults=preserve_paragraph_defaults)
    for volume in volumes:
        doc = _volume(volume)
        if preserve_paragraph_defaults:
            style = doc.styles.default(WD_STYLE_TYPE.PARAGRAPH)
            if style is not None and (default is None or style.element.xml != default.element.xml):
                _pin_paragraph_style(doc, style)
        composer.append_volume(doc)
    if preserve_paragraph_defaults:
        # A copied and renamed paragraph style must not become the package default.
        for style in master.styles:
            if style.type == WD_STYLE_TYPE.PARAGRAPH and (default is None or style.style_id != default.style_id):
                style.element.attrib.pop(qn('w:default'), None)
    composer.renumber_docpr_ids()
    composer.renumber_nvpicpr_ids()
    return composer


def merge_docx(buffers: list[bytes]) -> bytes:
    if len(buffers) == 1:
        return buffers[0]
    composer = compose_volumes(buffers)
    output = BytesIO()
    composer.save(output)
    return output.getvalue()
