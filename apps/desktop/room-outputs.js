const documentExtension =
  /\.(?:html?|md|markdown|txt|log|json|csv|tsv|pdf|png|jpe?g|gif|webp|svg|xlsx?|docx?|pptx?)$/i;

function localDocument(href) {
  if (!href || href.startsWith('/') || href.includes('\\') || /^[a-z][\w+.-]*:/i.test(href)) return false;
  try {
    const path = decodeURIComponent(href.split(/[?#]/, 1)[0]).replace(/^(?:\.\/)+/, '');
    return (
      documentExtension.test(path) &&
      path.split('/').every((part) => part && !part.startsWith('.') && !part.includes(':'))
    );
  } catch {
    return false;
  }
}

export function roomOutputPath({ roomId, sourceKind, sourceId, ref }) {
  return `/api/rooms/${encodeURIComponent(roomId)}/outputs/${sourceKind}/${encodeURIComponent(sourceId)}?ref=${encodeURIComponent(ref)}`;
}

export function bindRoomOutputLinks(fragment, { roomId, sourceKind, sourceId, open, onError }) {
  for (const anchor of fragment.querySelectorAll('a[href]')) {
    const ref = anchor.getAttribute('href');
    if (!localDocument(ref)) continue;
    const source = { roomId, sourceId, sourceKind, ref };
    const button = anchor.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'room-output-link';
    button.append(...anchor.childNodes);
    button.title = ref;
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await open(source);
      } catch (error) {
        onError(error.message || '파일을 열 수 없어요.');
      } finally {
        button.disabled = false;
      }
    });
    anchor.replaceWith(button);
  }
  return fragment;
}

export function createRoomOutputOpener({ request, viewer, desktop }) {
  return async (source) => {
    if (desktop?.openRoomReport && /\.html?$/i.test(source.ref.split(/[?#]/, 1)[0])) {
      const result = await desktop.openRoomReport(source);
      if (result?.ok === false) throw new Error(result.message || 'HTML 보고서를 열 수 없어요.');
      return;
    }
    const path = roomOutputPath(source);
    const file = await request(path + '&meta=1');
    await viewer.open(source.roomId, file, {
      path,
      resolveImage: (ref) => path + '&asset=' + encodeURIComponent(ref)
    });
  };
}
