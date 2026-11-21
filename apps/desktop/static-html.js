// Parse in a document without a browsing context, before attaching anything to the reader.
export async function staticHtmlPreview(document, source, { resolveImage, fetcher, signal, renderMarkdown } = {}) {
  const page = document.implementation.createHTMLDocument('');
  page.documentElement.innerHTML = source;
  // Some exported reports store the readable document as a JSON string passed to marked.parse.
  // Restore that text in its declared slot without running any of the report's JavaScript.
  if (renderMarkdown) {
    for (const script of page.querySelectorAll('script:not([src])')) {
      const code = script.textContent;
      const slots = [...code.matchAll(/document\.getElementById\(\s*(['"])([\w-]+)\1\s*\)\.innerHTML\s*=\s*marked\.parse\(\s*([\w$]+)\s*[,)]/g)];
      if (!slots.length) continue;
      for (const declaration of code.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*("(?:[^"\\]|\\.)*")\s*;/g)) {
        const slot = slots.find(match => match[3] === declaration[1]);
        const target = slot && page.getElementById(slot[2]);
        if (!target || target.textContent.trim()) continue;
        try { target.append(renderMarkdown(JSON.parse(declaration[2]))); } catch { /* Leave other script formats inert. */ }
      }
    }
  }
  for (const node of page.querySelectorAll(
    'script,link,base,iframe,frame,frameset,object,embed,meta,template,source,track,video,audio,animate,set'
  ))
    node.remove();
  for (const form of page.querySelectorAll('form')) form.replaceWith(...form.childNodes);
  for (const node of page.querySelectorAll('*')) {
    for (const attr of [...node.attributes]) {
      if (
        /^on/i.test(attr.name) ||
        ['srcdoc', 'srcset', 'ping', 'action', 'formaction', 'target', 'autofocus', 'background'].includes(
          attr.name
        )
      )
        node.removeAttribute(attr.name);
    }
  }
  for (const anchor of page.querySelectorAll('a,area')) {
    anchor.removeAttribute('href');
    anchor.removeAttribute('xlink:href');
  }
  const byRef = new Map();
  for (const img of page.querySelectorAll('img[src]')) {
    const ref = img.getAttribute('src');
    if (/^data:image\/(?:gif|png|jpeg|webp|svg\+xml)[;,]/i.test(ref)) continue;
    img.removeAttribute('src');
    if (
      resolveImage &&
      !/^(?:[a-z][\w+.-]*:|[/\\#?])/i.test(ref) &&
      /\.(?:jpe?g|png|gif|webp|svg)(?:[?#].*)?$/i.test(ref)
    ) {
      if (!byRef.has(ref)) byRef.set(ref, []);
      byRef.get(ref).push(img);
    }
  }
  const work = byRef.entries();
  async function renderImages() {
    for (const [ref, images] of work) {
      if (signal?.aborted) return;
      try {
        const res = await fetcher(resolveImage(ref), { credentials: 'same-origin', signal });
        if (!res.ok) continue;
        const mime = res.headers.get('Content-Type')?.split(';')[0];
        if (!/^image\/(?:png|jpeg|gif|webp|svg\+xml)$/i.test(mime || '')) continue;
        const blob = new document.defaultView.Blob([await res.arrayBuffer()], { type: mime });
        const data = await new Promise((resolve, reject) => {
          const reader = new document.defaultView.FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        for (const img of images) img.setAttribute('src', data);
      } catch {
        if (signal?.aborted) return;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, byRef.size) }, renderImages));
  const policy = page.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content =
    "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'";
  page.head.prepend(policy);
  return '<!doctype html>' + page.documentElement.outerHTML;
}
