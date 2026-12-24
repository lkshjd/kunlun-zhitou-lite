export async function diagram(source: string) {
  const { default: mermaid } = await import('mermaid');
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false, suppressErrorRendering: true });
  const { svg } = await mermaid.render('word-' + crypto.randomUUID(), source);
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  const [, , width, height] = (root.getAttribute('viewBox') ?? '').split(/[ ,]+/).map(Number);
  if (!(width > 0 && height > 0)) throw new Error('无法确定图表尺寸。');
  const scale = Math.min(2, 3200 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  root.setAttribute('width', String(canvas.width));
  root.setAttribute('height', String(canvas.height));
  root.removeAttribute('style');
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(root));
  await image.decode();
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法绘制图表。');
  context.drawImage(image, 0, 0);
  return canvas.toDataURL('image/png');
}
